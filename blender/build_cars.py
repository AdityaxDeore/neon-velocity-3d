"""
Neon Velocity v2 — Blender car factory.
Six distinct high-poly sports cars built as smooth lofted surfaces
(cross-section stations -> Catmull-Rom sampled grid -> subdivision),
boolean wheel arches, detailed wheels/interiors/aero/lighting.
Inspired silhouettes only; no logos or trademarks.
Exports one GLB per car to public/models/, saves blender/cars.blend,
writes blender/cars_report.json with triangle counts.
Run: blender -b --python blender/build_cars.py [-- --only gt3rs] [-- --render]
"""
import bpy, bmesh, math, os, sys, json
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "models")
os.makedirs(OUT, exist_ok=True)
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ONLY = argv[argv.index("--only") + 1] if "--only" in argv else None
RENDER = "--render" in argv

# ---------------------------------------------------------------- materials
def mat(name, color, rough=0.5, metal=0.0, clearcoat=0.0, alpha=1.0, emission=None, estr=0.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = clearcoat
        bsdf.inputs["Coat Roughness"].default_value = 0.06
    bsdf.inputs["Alpha"].default_value = alpha
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1)
        bsdf.inputs["Emission Strength"].default_value = estr
    if alpha < 1:
        m.surface_render_method = 'DITHERED' if hasattr(m, 'surface_render_method') else m.blend_method
    return m

M = {}
def build_materials():
    M['Paint']    = mat('Paint', (0.55, 0.02, 0.03), 0.32, 0.55, 1.0)
    M['Carbon']   = mat('Carbon', (0.015, 0.015, 0.018), 0.42, 0.35, 0.7)
    M['Glass']    = mat('Glass', (0.04, 0.07, 0.10), 0.06, 0.9, 1.0, alpha=0.42)
    M['DarkTrim'] = mat('DarkTrim', (0.02, 0.02, 0.025), 0.62, 0.2)
    M['Grille']   = mat('Grille', (0.008, 0.008, 0.01), 0.85, 0.1)
    M['Chrome']   = mat('Chrome', (0.85, 0.87, 0.9), 0.12, 1.0)
    M['MetalDark']= mat('MetalDark', (0.16, 0.17, 0.19), 0.35, 1.0)
    M['Tire']     = mat('Tire', (0.012, 0.012, 0.014), 0.92, 0.0)
    M['Rim']      = mat('Rim', (0.55, 0.57, 0.6), 0.28, 1.0)
    M['RimDark']  = mat('RimDark', (0.05, 0.05, 0.06), 0.35, 0.9)
    M['Brake']    = mat('Brake', (0.42, 0.43, 0.45), 0.38, 1.0)
    M['Caliper']  = mat('Caliper', (0.8, 0.55, 0.0), 0.4, 0.3, 0.6)
    M['LightFront']=mat('LightFront', (0.75, 0.85, 1.0), 0.15, 0.4, 1.0, emission=(0.75, 0.88, 1.0), estr=2.2)
    M['LightRear'] =mat('LightRear', (0.45, 0.0, 0.02), 0.2, 0.3, 1.0, emission=(1.0, 0.03, 0.06), estr=2.6)
    M['LensClear'] =mat('LensClear', (0.6, 0.7, 0.8), 0.05, 0.9, 1.0, alpha=0.35)
    M['Interior'] = mat('Interior', (0.03, 0.03, 0.035), 0.8, 0.0)
    M['Seat']     = mat('Seat', (0.05, 0.05, 0.07), 0.75, 0.0)
    M['SeatAccent']=mat('SeatAccent', (0.5, 0.02, 0.03), 0.7, 0.0)
    M['Screen']   = mat('Screen', (0.02, 0.1, 0.16), 0.25, 0.2, 0.5, emission=(0.1, 0.45, 0.8), estr=1.4)
    M['Stripe']   = mat('Stripe', (0.9, 0.9, 0.92), 0.35, 0.4, 1.0)
    M['Exhaust']  = mat('Exhaust', (0.3, 0.28, 0.26), 0.3, 1.0)

# ---------------------------------------------------------------- helpers
def clean_scene():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete()
    for coll in list(bpy.data.collections):
        if coll.name != 'Collection':
            bpy.data.collections.remove(coll)

def link(obj, coll, material=None, smooth=True):
    coll.objects.link(obj)
    if material:
        obj.data.materials.append(material)
    if smooth and hasattr(obj.data, 'polygons'):
        for p in obj.data.polygons:
            p.use_smooth = True
    return obj

def mesh_obj(name, verts, faces, coll, material=None, face_mats=None, mats=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    obj = bpy.data.objects.new(name, me)
    coll.objects.link(obj)
    if mats:
        for m in mats:
            me.materials.append(m)
        if face_mats:
            for poly, mi in zip(me.polygons, face_mats):
                poly.material_index = mi
    elif material:
        me.materials.append(material)
    for p in me.polygons:
        p.use_smooth = True
    return obj

def catmull(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    return tuple(0.5 * ((2 * p1[i]) + (-p0[i] + p2[i]) * t +
                        (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 +
                        (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * t3) for i in range(len(p1)))

def sample_keys(keys, n):
    """keys: list of tuples, first element = s (0..1). Returns n sampled tuples."""
    out = []
    s_lo, s_hi = keys[0][0], keys[-1][0]
    for i in range(n):
        s = s_lo + (s_hi - s_lo) * i / (n - 1)
        # find segment
        j = 0
        while j < len(keys) - 2 and keys[j + 1][0] < s:
            j += 1
        s0, s1 = keys[j][0], keys[j + 1][0]
        t = 0 if s1 == s0 else (s - s0) / (s1 - s0)
        t = max(0.0, min(1.0, t))
        p0 = keys[max(0, j - 1)][1:]; p1 = keys[j][1:]; p2 = keys[j + 1][1:]
        p3 = keys[min(len(keys) - 1, j + 2)][1:]
        out.append((s,) + catmull(p0, p1, p2, p3, t))
    return out

def loft(name, stations, coll, mats, face_mat_fn=None, cap=True):
    """stations: list of (x, [(y,z),...] full loop CCW). Builds grid mesh."""
    verts, faces, face_mats = [], [], []
    nprof = len(stations[0][1])
    for x, prof in stations:
        for (y, z) in prof:
            verts.append((x, y, z))
    for i in range(len(stations) - 1):
        for j in range(nprof):
            j2 = (j + 1) % nprof
            a, b = i * nprof + j, i * nprof + j2
            c, d = (i + 1) * nprof + j2, (i + 1) * nprof + j
            faces.append((a, b, c, d))
            face_mats.append(face_mat_fn(i, j) if face_mat_fn else 0)
    if cap:
        for end, flip in ((0, True), (len(stations) - 1, False)):
            x, prof = stations[end]
            cy = sum(p[0] for p in prof) / nprof
            cz = sum(p[1] for p in prof) / nprof
            ci = len(verts); verts.append((x, cy, cz))
            for j in range(nprof):
                j2 = (j + 1) % nprof
                a, b = end * nprof + j, end * nprof + j2
                faces.append((ci, b, a) if flip else (ci, a, b))
                face_mats.append(face_mat_fn(end, j) if face_mat_fn else 0)
    return mesh_obj(name, verts, faces, coll, mats=mats, face_mats=face_mats)

def half_to_loop(half):
    """half: [(y,z)] from bottom-center to top-center, y>=0. Returns full loop."""
    loop = list(half)
    for (y, z) in reversed(half[1:-1]):
        loop.append((-y, z))
    return loop

def sample_profile(half, n=15):
    """Catmull-Rom sample half profile control points -> n points, ends exact."""
    pts = []
    keys = [(i / (len(half) - 1),) + tuple(p) for i, p in enumerate(half)]
    for row in sample_keys(keys, n):
        pts.append((max(0.0, row[1]), row[2]))
    pts[0] = half[0]; pts[-1] = half[-1]
    pts[0] = (0.0, pts[0][1]); pts[-1] = (0.0, pts[-1][1])
    return pts

def subdiv_apply(obj, levels=2):
    bpy.context.view_layer.objects.active = obj
    mod = obj.modifiers.new('subdiv', 'SUBSURF')
    mod.levels = levels
    mod.render_levels = levels
    bpy.ops.object.modifier_apply(modifier=mod.name)

def boolean_cut(obj, cutter):
    bpy.context.view_layer.objects.active = obj
    mod = obj.modifiers.new('arch', 'BOOLEAN')
    mod.operation = 'DIFFERENCE'
    mod.solver = 'EXACT'
    mod.object = cutter
    bpy.ops.object.modifier_apply(modifier=mod.name)

def prim(kind, name, coll, material, loc=(0, 0, 0), scale=(1, 1, 1), rot=(0, 0, 0), **kw):
    ops = {'cube': bpy.ops.mesh.primitive_cube_add, 'sphere': bpy.ops.mesh.primitive_uv_sphere_add,
           'cylinder': bpy.ops.mesh.primitive_cylinder_add, 'cone': bpy.ops.mesh.primitive_cone_add,
           'torus': bpy.ops.mesh.primitive_torus_add, 'plane': bpy.ops.mesh.primitive_plane_add}
    ops[kind](location=loc, rotation=rot, **kw)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    # move to collection
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    coll.objects.link(obj)
    if material:
        obj.data.materials.append(material)
    for p in obj.data.polygons:
        p.use_smooth = kind not in ('cube', 'plane')
    return obj

def bevel(obj, width=0.02, segments=3):
    bpy.context.view_layer.objects.active = obj
    mod = obj.modifiers.new('bev', 'BEVEL')
    mod.width = width; mod.segments = segments
    mod.limit_method = 'ANGLE'
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj

def tube(name, coll, material, points, radius=0.03, bevel_res=3):
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = radius
    cu.bevel_resolution = bevel_res
    sp = cu.splines.new('POLY')
    sp.points.add(len(points) - 1)
    for p, co in zip(sp.points, points):
        p.co = (*co, 1)
    obj = bpy.data.objects.new(name, cu)
    coll.objects.link(obj)
    if material:
        cu.materials.append(material)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    obj.select_set(False)
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj

def tri_count(objs):
    total = 0
    dg = bpy.context.evaluated_depsgraph_get()
    for o in objs:
        if o.type != 'MESH':
            continue
        me = o.evaluated_get(dg).to_mesh()
        me.calc_loop_triangles()
        total += len(me.loop_triangles)
    return total

# ---------------------------------------------------------------- car specs
# Inspired silhouettes (no trademarks). s: 0=rear .. 1=front along length.
CARS = [
 dict(id='gt3rs', name='Apex GT3 RS', L=4.57, W=1.90, belt=0.86, roof=1.29, nose=0.62, hood=0.80, deck=0.92,
      cabin=(0.32, 0.68), cabinW=0.70, roofPeak=0.46, wheelbase=2.45, tireR=0.355, tireW=0.32,
      paint=(0.62, 0.65, 0.68), accent=(0.02, 0.25, 0.75), wing='swan', lights='round', rear='bar',
      intakes='fender', exhaust='center2', spokes=7, rim='RimDark', cage=True, louvers=True, roofPaint=True),
 dict(id='modena', name='Veloce 360', L=4.48, W=1.92, belt=0.80, roof=1.21, nose=0.55, hood=0.72, deck=0.86,
      cabin=(0.34, 0.70), cabinW=0.71, roofPeak=0.50, wheelbase=2.60, tireR=0.345, tireW=0.30,
      paint=(0.72, 0.03, 0.02), accent=(0.72, 0.03, 0.02), wing='none', lights='teardrop', rear='quad',
      intakes='side', exhaust='quad', spokes=5, rim='Rim', cage=False, louvers=False, roofPaint=True),
 dict(id='spyder918', name='Hybrid 918', L=4.64, W=1.94, belt=0.80, roof=1.17, nose=0.52, hood=0.70, deck=0.88,
      cabin=(0.32, 0.68), cabinW=0.68, roofPeak=0.48, wheelbase=2.73, tireR=0.355, tireW=0.33,
      paint=(0.75, 0.77, 0.80), accent=(0.05, 0.6, 0.25), wing='low', lights='quadled', rear='bar',
      intakes='side', exhaust='top2', spokes=10, rim='Rim', cage=False, louvers=False, roofPaint=False),
 dict(id='speedster', name='Heritage Speedster', L=4.52, W=1.88, belt=0.84, roof=1.02, nose=0.60, hood=0.78, deck=0.88,
      cabin=(0.32, 0.70), cabinW=0.70, roofPeak=0.52, wheelbase=2.45, tireR=0.35, tireW=0.30,
      paint=(0.05, 0.22, 0.55), accent=(0.9, 0.9, 0.92), wing='duck', lights='round', rear='bar',
      intakes='none', exhaust='dual', spokes=5, rim='RimDark', cage=False, louvers=False, roofPaint=False, openTop=True, stripe=True),
 dict(id='sf90', name='Stradale SF', L=4.71, W=1.97, belt=0.82, roof=1.19, nose=0.54, hood=0.72, deck=0.90,
      cabin=(0.30, 0.68), cabinW=0.70, roofPeak=0.47, wheelbase=2.65, tireR=0.355, tireW=0.33,
      paint=(0.80, 0.06, 0.02), accent=(0.05, 0.05, 0.06), wing='lip', lights='slim', rear='cshape',
      intakes='side', exhaust='dualhigh', spokes=5, rim='RimDark', cage=False, louvers=False, roofPaint=True),
 dict(id='fxxk', name='Corsa FXX', L=4.72, W=2.00, belt=0.84, roof=1.21, nose=0.52, hood=0.70, deck=0.92,
      cabin=(0.30, 0.66), cabinW=0.69, roofPeak=0.46, wheelbase=2.65, tireR=0.36, tireW=0.35,
      paint=(0.78, 0.04, 0.02), accent=(0.9, 0.9, 0.92), wing='gt', lights='slim', rear='bar',
      intakes='fender', exhaust='center2', spokes=7, rim='RimDark', cage=True, louvers=True, roofPaint=True, fin=True),
]

def body_stations(spec, n=52):
    L, W = spec['L'], spec['W'] / 2
    belt, nose, hood, deck = spec['belt'], spec['nose'], spec['hood'], spec['deck']
    # s, halfW factor, bottom, shoulder, topCenter
    keys = [
        (0.000, 0.80, 0.30, deck - 0.10, deck - 0.08),
        (0.030, 0.95, 0.19, deck - 0.02, deck - 0.01),
        (0.100, 1.00, 0.13, belt + 0.045, deck),
        (0.220, 0.995, 0.115, belt + 0.02, deck - 0.025),
        (0.360, 0.925, 0.11, belt - 0.005, belt),
        (0.520, 0.905, 0.11, belt - 0.015, belt - 0.005),
        (0.640, 0.955, 0.11, hood + 0.055, hood + 0.02),
        (0.780, 0.98, 0.115, hood + 0.005, hood - 0.045),
        (0.890, 0.945, 0.14, nose + 0.07, nose + 0.035),
        (0.965, 0.86, 0.20, nose + 0.02, nose),
        (1.000, 0.70, 0.30, nose - 0.04, nose - 0.05),
    ]
    stations = []
    for (s, wf, bot, sh, top) in sample_keys(keys, n):
        w = W * wf
        half = [
            (0.0, bot),
            (0.52 * w, bot),
            (0.86 * w, bot + 0.035),
            (0.97 * w, bot + (sh - bot) * 0.30),
            (1.0 * w, bot + (sh - bot) * 0.58),
            (0.985 * w, sh - 0.075),
            (0.925 * w, sh - 0.012),
            (0.80 * w, sh + 0.010),
            (0.55 * w, top - 0.006),
            (0.30 * w, top + 0.004),
            (0.0, top + 0.008),
        ]
        prof = half_to_loop(sample_profile(half, 17))
        stations.append(((s - 0.5) * L, prof))
    return stations

def cabin_stations(spec, n=40):
    L = spec['L']
    s0, s1 = spec['cabin']
    belt, roof = spec['belt'], spec['roof']
    cw = spec['cabinW']
    if spec.get('openTop'):
        # windshield wedge only: high rear edge sloping to cowl at s1
        keys = [  # s, widthF, roofZ
            (s1 - 0.16, 0.88, roof),
            (s1 - 0.10, 0.95, roof - 0.035),
            (s1 - 0.04, 0.93, belt + 0.17),
            (s1, 0.84, belt + 0.04),
        ]
    else:
        peak = spec['roofPeak']
        keys = [
            (s0, 0.78, belt + 0.02),
            (s0 + 0.05, 0.92, belt + (roof - belt) * 0.58),
            (s0 + 0.11, 0.98, roof - 0.035),
            (peak, 1.0, roof),
            (s1 - 0.13, 0.97, roof - 0.055),
            (s1 - 0.055, 0.92, belt + (roof - belt) * 0.50),
            (s1, 0.82, belt + 0.04),
        ]
    stations = []
    for (s, wf, rz) in sample_keys(keys, n):
        w = cw * wf
        mid = belt + (rz - belt) * 0.55
        half = [
            (0.0, belt - 0.06),
            (0.72 * w, belt - 0.06),
            (0.98 * w, belt + 0.01),
            (0.99 * w, belt + (rz - belt) * 0.26),
            (0.90 * w, mid),
            (0.72 * w, rz - (rz - belt) * 0.18),
            (0.44 * w, rz - 0.010),
            (0.0, rz),
        ]
        prof = half_to_loop(sample_profile(half, 15))
        stations.append(((s - 0.5) * L, prof))
    return stations, s0, s1

# ---------------------------------------------------------------- wheels
def build_wheel(spec, coll, name, hub, front):
    """Wheel built around hub, axle along Y. Returns empty pivot."""
    R, TW = spec['tireR'], spec['tireW'] * (0.88 if front else 1.0)
    rimR = R * 0.62
    empty = bpy.data.objects.new(name, None)
    empty.location = hub
    coll.objects.link(empty)
    parts = []
    # tire: lathe profile around Y
    prof = [(-0.50, 0.86), (-0.50, 0.97), (-0.42, 1.0), (-0.20, 1.005), (0.0, 1.01),
            (0.20, 1.005), (0.42, 1.0), (0.50, 0.97), (0.50, 0.86),
            (0.44, 0.80), (0.30, 0.76), (-0.30, 0.76), (-0.44, 0.80)]
    SEG = 72
    verts, faces = [], []
    for i in range(SEG):
        a = i / SEG * math.tau
        for (yy, rr) in prof:
            verts.append((hub[0] + math.cos(a) * R * rr, hub[1] + yy * TW, hub[2] + math.sin(a) * R * rr))
    np_ = len(prof)
    for i in range(SEG):
        i2 = (i + 1) % SEG
        for j in range(np_ - 1):
            faces.append((i * np_ + j, i2 * np_ + j, i2 * np_ + j + 1, i * np_ + j + 1))
    parts.append(mesh_obj(name + '_tire', verts, faces, coll, material=M['Tire']))
    # tread blocks (chevron rows)
    tread_v, tread_f = [], []
    NB = 40
    for i in range(NB):
        a = i / NB * math.tau
        for row, (yy, tilt) in enumerate([(-0.30, 0.5), (0.0, 0.0), (0.30, -0.5)]):
            cx = hub[0] + math.cos(a) * R * 1.008
            cz = hub[2] + math.sin(a) * R * 1.008
            cy = hub[1] + yy * TW
            # local axes: radial r, tangent t, lateral y; tilt around radial
            r = Vector((math.cos(a), 0, math.sin(a)))
            t = Vector((-math.sin(a), 0, math.cos(a)))
            lat = Vector((0, 1, 0))
            t2 = t * math.cos(tilt) + lat * math.sin(tilt)
            l2 = lat * math.cos(tilt) - t * math.sin(tilt)
            base = len(tread_v)
            for dr, dt_, dl in [(-1,-1,-1),(-1,1,-1),(-1,1,1),(-1,-1,1),(1,-1,-1),(1,1,-1),(1,1,1),(1,-1,1)]:
                p = Vector((cx, cy, cz)) + r * (dr * 0.006) + t2 * (dt_ * 0.030) + l2 * (dl * TW * 0.13)
                tread_v.append(tuple(p))
            tread_f += [(base+0,base+1,base+2,base+3),(base+4,base+7,base+6,base+5),
                        (base+0,base+4,base+5,base+1),(base+1,base+5,base+6,base+2),
                        (base+2,base+6,base+7,base+3),(base+3,base+7,base+4,base+0)]
    parts.append(mesh_obj(name + '_tread', tread_v, tread_f, coll, material=M['Tire']))
    side = 1 if hub[1] > 0 else -1
    face_y = hub[1] + side * TW * 0.46
    # rim lip + barrel
    parts.append(prim('torus', name + '_lip', coll, M[spec['rim']], loc=(hub[0], face_y, hub[2]),
                      rot=(math.pi / 2, 0, 0), major_radius=rimR, minor_radius=0.022, major_segments=64, minor_segments=12))
    parts.append(prim('cylinder', name + '_barrel', coll, M['DarkTrim'], loc=(hub[0], hub[1] + side * TW * 0.18, hub[2]),
                      rot=(math.pi / 2, 0, 0), radius=rimR * 0.99, depth=TW * 0.55, vertices=48))
    # brake disc + caliper (behind spokes)
    parts.append(prim('cylinder', name + '_disc', coll, M['Brake'], loc=(hub[0], hub[1] + side * TW * 0.30, hub[2]),
                      rot=(math.pi / 2, 0, 0), radius=rimR * 0.80, depth=0.028, vertices=64))
    cal = prim('cube', name + '_caliper', coll, M['Caliper'],
               loc=(hub[0] + rimR * 0.52, hub[1] + side * TW * 0.34, hub[2] + rimR * 0.30), scale=(0.055, 0.035, 0.11))
    parts.append(bevel(cal, 0.015))
    # spokes
    NS = spec['spokes']
    for i in range(NS):
        a = i / NS * math.tau
        # split-spoke look for 5/10: offset pairs
        for off in ([-0.09, 0.09] if NS in (5, 10) else [0.0]):
            aa = a + off
            mid_r = rimR * 0.55
            sp = prim('cube', name + f'_spoke{i}', coll, M[spec['rim']],
                      loc=(hub[0] + math.cos(aa) * mid_r, face_y - side * 0.012, hub[2] + math.sin(aa) * mid_r),
                      scale=(rimR * 0.48, 0.020, 0.030 if NS in (5, 10) else 0.042),
                      rot=(0, -aa, 0))
            parts.append(bevel(sp, 0.010))
    parts.append(prim('cylinder', name + '_hub', coll, M[spec['rim']], loc=(hub[0], face_y, hub[2]),
                      rot=(math.pi / 2, 0, 0), radius=0.055, depth=0.05, vertices=32))
    parts.append(prim('cylinder', name + '_cap', coll, M['Carbon'], loc=(hub[0], face_y + side * 0.028, hub[2]),
                      rot=(math.pi / 2, 0, 0), radius=0.032, depth=0.012, vertices=32))
    # parent all to pivot keeping world transform
    bpy.context.view_layer.update()
    inv = empty.matrix_world.inverted()
    for p in parts:
        p.parent = empty
        p.matrix_parent_inverse = inv
    return empty

# ---------------------------------------------------------------- details
def wing_airfoil(spec, coll, name, x, z, span, chord, thick=0.035, material=None, tilt=-0.16):
    # lofted airfoil along Y with taper
    prof = [(0.5, 0.0), (0.30, 0.55), (0.0, 0.72), (-0.35, 0.45), (-0.5, 0.05),
            (-0.35, -0.30), (0.0, -0.38), (0.30, -0.28)]
    stations = []
    for yy, cf in [(-0.5, 0.82), (-0.32, 0.97), (0.0, 1.0), (0.32, 0.97), (0.5, 0.82)]:
        loop = []
        for (px, pz) in prof:
            lx = px * chord * cf
            lz = pz * thick * 2.2
            rx = lx * math.cos(tilt) - lz * math.sin(tilt)
            rz = lx * math.sin(tilt) + lz * math.cos(tilt)
            loop.append((yy * span, rz))  # (y,z) relative, x handled below via offset list
            loop[-1] = (yy * span, rz, x + rx)
        stations.append(loop)
    verts, faces = [], []
    for loop in stations:
        for (yy, rz, xx) in loop:
            verts.append((xx, yy, z + rz))
    n = len(prof)
    for i in range(len(stations) - 1):
        for j in range(n):
            j2 = (j + 1) % n
            faces.append((i * n + j, i * n + j2, (i + 1) * n + j2, (i + 1) * n + j))
    for end, flip in ((0, True), (len(stations) - 1, False)):
        base = end * n
        cx = sum(v[0] for v in verts[base:base + n]) / n
        cy = sum(v[1] for v in verts[base:base + n]) / n
        cz = sum(v[2] for v in verts[base:base + n]) / n
        ci = len(verts); verts.append((cx, cy, cz))
        for j in range(n):
            j2 = (j + 1) % n
            faces.append((ci, base + j2, base + j) if flip else (ci, base + j, base + j2))
    return mesh_obj(name, verts, faces, coll, material=material or M['Carbon'])

def add_details(spec, coll):
    L, W = spec['L'], spec['W'] / 2
    fx, rx = L / 2, -L / 2
    belt, nose, deck = spec['belt'], spec['nose'], spec['deck']
    # front splitter + intake grille + slats
    sp = prim('cube', 'splitter', coll, M['Carbon'], loc=(fx - 0.20, 0, 0.09), scale=(0.14, W * 0.74, 0.022))
    bevel(sp, 0.03)
    gr = prim('cube', 'grille', coll, M['Grille'], loc=(fx - 0.075, 0, nose - 0.16), scale=(0.05, W * 0.50, 0.095), rot=(0, 0.18, 0))
    bevel(gr, 0.04)
    for i in range(4):
        prim('cube', f'grille_slat{i}', coll, M['Carbon'], loc=(fx - 0.005, 0, nose - 0.25 + i * 0.055),
             scale=(0.015, W * 0.58, 0.012), rot=(0, 0.18, 0))
    for side in (1, -1):
        intake = prim('cube', 'front_intake', coll, M['Grille'], loc=(fx - 0.18, side * W * 0.68, 0.30),
                      scale=(0.08, W * 0.17, 0.10), rot=(0, 0.22, side * -0.10))
        bevel(intake, 0.045)
        # side skirt
        sk = prim('cube', 'skirt', coll, M['Carbon'], loc=(-0.05, side * (W * 0.905), 0.125), scale=(spec['wheelbase'] * 0.40, 0.035, 0.055))
        bevel(sk, 0.03)
        # mirror: stalk + housing + glass
        tube('mirror_stalk', coll, M['Carbon'],
             [(L * 0.175, side * W * 0.88, belt + 0.03), (L * 0.185, side * W * 0.99, belt + 0.10)], 0.015)
        mh = prim('sphere', 'mirror', coll, M['Paint'], loc=(L * 0.185, side * W * 1.02, belt + 0.115),
                  scale=(0.10, 0.052, 0.062), segments=32, ring_count=16)
        prim('sphere', 'mirror_glass', coll, M['Chrome'], loc=(L * 0.172, side * W * 1.025, belt + 0.115),
             scale=(0.082, 0.046, 0.052), segments=24, ring_count=12)
        # character crease along shoulder + door shut line
        tube('crease', coll, M['DarkTrim'],
             [(L * 0.34, side * W * 0.975, belt - 0.16), (L * 0.10, side * W * 0.925, belt - 0.13),
              (-L * 0.14, side * W * 0.965, belt - 0.10), (-L * 0.34, side * W * 0.99, belt - 0.06)], 0.009)
        tube('door_line', coll, M['DarkTrim'],
             [(L * 0.16, side * W * 0.93, belt - 0.03), (L * 0.15, side * W * 0.955, 0.42),
              (L * 0.14, side * W * 0.93, 0.20)], 0.007)
        # door handle + side indicator
        prim('cube', 'handle', coll, M['DarkTrim'], loc=(-L * 0.06, side * W * 0.965, belt - 0.09), scale=(0.085, 0.014, 0.016))
        # side intake (behind door) for mid-engine cars
        if spec['intakes'] == 'side':
            si = prim('cube', 'side_intake', coll, M['Grille'], loc=(-L * 0.20, side * W * 0.925, belt - 0.20),
                      scale=(0.30, 0.035, 0.145), rot=(0, 0, 0))
            bevel(si, 0.065)
            prim('cube', 'intake_slat', coll, M['Carbon'], loc=(-L * 0.20, side * W * 0.955, belt - 0.20),
                 scale=(0.27, 0.012, 0.016))
        if spec['intakes'] == 'fender':
            si = prim('cube', 'fender_intake', coll, M['Grille'], loc=(-L * 0.26, side * W * 0.945, belt - 0.10),
                      scale=(0.24, 0.03, 0.12))
            bevel(si, 0.05)
        if spec.get('louvers'):
            for i in range(4):
                prim('cube', f'louver{i}', coll, M['Carbon'],
                     loc=(spec['wheelbase'] / 2 + 0.02 - i * 0.075, side * W * 0.80, spec['hood'] + 0.045 - i * 0.004),
                     scale=(0.028, 0.13, 0.008), rot=(0, 0.35, 0))
    # headlights
    for side in (1, -1):
        hx, hy, hz = fx - 0.40, side * W * 0.63, nose + 0.02
        if spec['lights'] == 'round':
            prim('sphere', 'headlight_housing', coll, M['DarkTrim'], loc=(hx, hy, hz),
                 scale=(0.13, 0.145, 0.125), segments=40, ring_count=20)
            prim('sphere', 'headlight_lens', coll, M['LensClear'], loc=(hx + 0.045, hy, hz + 0.01),
                 scale=(0.15, 0.135, 0.12), segments=40, ring_count=20)
            for dx, dy in [(0.10, 0.045), (0.10, -0.045), (0.085, 0.0)]:
                prim('sphere', 'led', coll, M['LightFront'], loc=(hx + dx, hy + side * dy, hz + 0.015),
                     scale=(0.045, 0.038, 0.038), segments=20, ring_count=12)
            ring = prim('torus', 'drl_ring', coll, M['LightFront'], loc=(hx + 0.115, hy, hz + 0.01),
                        rot=(0, math.pi / 2, 0), major_radius=0.095, minor_radius=0.011, major_segments=48, minor_segments=10)
        elif spec['lights'] == 'teardrop':
            prim('sphere', 'headlight_housing', coll, M['DarkTrim'], loc=(hx + 0.02, hy, hz),
                 scale=(0.30, 0.115, 0.085), rot=(0, 0.10, side * 0.22), segments=40, ring_count=20)
            prim('sphere', 'headlight_lens', coll, M['LensClear'], loc=(hx + 0.055, hy, hz + 0.008),
                 scale=(0.28, 0.105, 0.075), rot=(0, 0.10, side * 0.22), segments=40, ring_count=20)
            prim('sphere', 'led', coll, M['LightFront'], loc=(hx + 0.16, hy - side * 0.02, hz + 0.01),
                 scale=(0.07, 0.055, 0.05), segments=24, ring_count=14)
            prim('cube', 'drl', coll, M['LightFront'], loc=(hx + 0.10, hy + side * 0.055, hz + 0.045),
                 scale=(0.16, 0.014, 0.012), rot=(0, 0, side * 0.22))
        elif spec['lights'] == 'quadled':
            prim('sphere', 'headlight_housing', coll, M['DarkTrim'], loc=(hx, hy, hz),
                 scale=(0.24, 0.14, 0.10), rot=(0, 0.08, side * 0.15), segments=40, ring_count=20)
            prim('sphere', 'headlight_lens', coll, M['LensClear'], loc=(hx + 0.04, hy, hz + 0.008),
                 scale=(0.22, 0.13, 0.09), rot=(0, 0.08, side * 0.15), segments=40, ring_count=20)
            for dy, dz in [(0.05, 0.03), (-0.05, 0.03), (0.05, -0.035), (-0.05, -0.035)]:
                prim('sphere', 'led', coll, M['LightFront'], loc=(hx + 0.13, hy + side * dy, hz + dz),
                     scale=(0.042, 0.036, 0.032), segments=20, ring_count=12)
        else:  # slim
            prim('cube', 'headlight_housing', coll, M['DarkTrim'], loc=(hx + 0.05, hy, hz + 0.01),
                 scale=(0.20, 0.20, 0.045), rot=(0, 0.06, side * 0.30))
            drl = prim('cube', 'drl', coll, M['LightFront'], loc=(hx + 0.13, hy + side * 0.02, hz + 0.035),
                       scale=(0.17, 0.17, 0.014), rot=(0, 0, side * 0.30))
            bevel(drl, 0.012)
            prim('sphere', 'led', coll, M['LightFront'], loc=(hx + 0.12, hy - side * 0.09, hz),
                 scale=(0.055, 0.05, 0.04), segments=24, ring_count=14)
    # rear fascia: diffuser, fins, lights, exhausts
    df = prim('cube', 'diffuser', coll, M['Carbon'], loc=(rx + 0.18, 0, 0.21), scale=(0.20, W * 0.80, 0.11), rot=(0, -0.28, 0))
    bevel(df, 0.04)
    for i in range(7):
        prim('cube', f'diffuser_fin{i}', coll, M['Carbon'], loc=(rx + 0.10, (i - 3) * W * 0.22, 0.17),
             scale=(0.24, 0.012, 0.11), rot=(0, -0.28, 0))
    if spec['rear'] == 'quad':
        for side in (1, -1):
            for dy in (0.42, 0.68):
                prim('cylinder', 'taillight', coll, M['LightRear'], loc=(rx + 0.035, side * W * dy, deck - 0.13),
                     rot=(0, math.pi / 2, 0), radius=0.075, depth=0.05, vertices=36)
                prim('torus', 'taillight_ring', coll, M['DarkTrim'], loc=(rx + 0.02, side * W * dy, deck - 0.13),
                     rot=(0, math.pi / 2, 0), major_radius=0.082, minor_radius=0.012, major_segments=40, minor_segments=10)
    elif spec['rear'] == 'cshape':
        for side in (1, -1):
            prim('torus', 'taillight_c', coll, M['LightRear'], loc=(rx + 0.03, side * W * 0.58, deck - 0.14),
                 rot=(0, math.pi / 2, 0), major_radius=0.105, minor_radius=0.026, major_segments=48, minor_segments=12)
        prim('cube', 'rear_bar', coll, M['LightRear'], loc=(rx + 0.02, 0, deck - 0.14), scale=(0.025, W * 0.42, 0.028))
    else:
        bar = prim('cube', 'rear_bar', coll, M['LightRear'], loc=(rx + 0.025, 0, deck - 0.12), scale=(0.03, W * 0.80, 0.038))
        bevel(bar, 0.02)
        prim('cube', 'rear_panel', coll, M['DarkTrim'], loc=(rx + 0.045, 0, deck - 0.26), scale=(0.04, W * 0.66, 0.09))
    # engine cover vents on deck
    for i in range(5):
        prim('cube', f'deck_vent{i}', coll, M['Grille'], loc=(-L * 0.30, (i - 2) * 0.13, deck + 0.004),
             scale=(0.24, 0.035, 0.007), rot=(0, 0.06, 0))
    ex = spec['exhaust']
    def exhaust(x, y, z, r=0.045):
        prim('cylinder', 'exhaust', coll, M['Exhaust'], loc=(x, y, z), rot=(0, math.pi / 2, 0), radius=r, depth=0.16, vertices=32)
        prim('cylinder', 'exhaust_hole', coll, M['Grille'], loc=(x - 0.075, y, z), rot=(0, math.pi / 2, 0), radius=r * 0.78, depth=0.02, vertices=32)
    if ex == 'center2':
        exhaust(rx + 0.04, 0.11, 0.31); exhaust(rx + 0.04, -0.11, 0.31)
    elif ex == 'quad':
        for side in (1, -1):
            exhaust(rx + 0.02, side * W * 0.55, 0.30, 0.042); exhaust(rx + 0.02, side * W * 0.72, 0.30, 0.042)
    elif ex == 'dual':
        for side in (1, -1):
            exhaust(rx + 0.02, side * W * 0.58, 0.32, 0.05)
    elif ex == 'dualhigh':
        for side in (1, -1):
            exhaust(rx + 0.03, side * W * 0.42, deck - 0.34, 0.052)
    elif ex == 'top2':
        for side in (1, -1):
            prim('cylinder', 'top_exhaust', coll, M['Exhaust'], loc=(-L * 0.30, side * 0.14, deck + 0.045),
                 rot=(0, 1.05, 0), radius=0.05, depth=0.20, vertices=32)
    # wings / aero
    wing = spec['wing']
    if wing == 'swan':
        wing_airfoil(spec, coll, 'wing', rx + 0.28, deck + 0.47, W * 1.72, 0.38, 0.026)
        for side in (1, -1):
            tube('wing_mount', coll, M['Carbon'],
                 [(rx + 0.62, side * 0.30, deck - 0.02), (rx + 0.50, side * 0.30, deck + 0.30),
                  (rx + 0.34, side * 0.30, deck + 0.50)], 0.032)
            ep = prim('cube', 'endplate', coll, M['Carbon'], loc=(rx + 0.28, side * W * 0.87, deck + 0.455),
                      scale=(0.17, 0.010, 0.088), rot=(0, -0.16, 0))
            bevel(ep, 0.03)
    elif wing == 'gt':
        wing_airfoil(spec, coll, 'wing', rx + 0.22, deck + 0.44, W * 1.86, 0.46, 0.034)
        wing_airfoil(spec, coll, 'wing2', rx + 0.30, deck + 0.30, W * 1.80, 0.34, 0.026)
        for side in (1, -1):
            tube('wing_mount', coll, M['Carbon'],
                 [(rx + 0.55, side * 0.34, deck - 0.04), (rx + 0.34, side * 0.34, deck + 0.26),
                  (rx + 0.26, side * 0.34, deck + 0.42)], 0.034)
            ep = prim('cube', 'endplate', coll, M['Carbon'], loc=(rx + 0.24, side * W * 0.94, deck + 0.40),
                      scale=(0.24, 0.011, 0.15), rot=(0, -0.16, 0))
            bevel(ep, 0.03)
    elif wing == 'low':
        wing_airfoil(spec, coll, 'wing', rx + 0.30, deck + 0.16, W * 1.55, 0.34, 0.026, tilt=-0.10)
        for side in (1, -1):
            prim('cube', 'wing_mount', coll, M['Carbon'], loc=(rx + 0.38, side * 0.32, deck + 0.06), scale=(0.05, 0.03, 0.09))
    elif wing == 'duck':
        dk = prim('cube', 'ducktail', coll, M['Paint'], loc=(rx + 0.16, 0, deck + 0.045), scale=(0.20, W * 0.72, 0.035), rot=(0, -0.30, 0))
        bevel(dk, 0.03)
    elif wing == 'lip':
        lp = prim('cube', 'spoiler_lip', coll, M['Carbon'], loc=(rx + 0.14, 0, deck + 0.03), scale=(0.16, W * 0.78, 0.028), rot=(0, -0.22, 0))
        bevel(lp, 0.025)
    if spec.get('fin'):
        fin = prim('cube', 'shark_fin', coll, M['Carbon'], loc=(-L * 0.24, 0, (spec['roof'] + deck) / 2 + 0.06),
                   scale=(0.55, 0.012, (spec['roof'] - deck) / 2 + 0.05), rot=(0, 0.42, 0))
        bevel(fin, 0.02)
    if spec.get('stripe'):
        for yy in (0.14, -0.14):
            prim('cube', 'stripe_hood', coll, M['Stripe'], loc=(L * 0.30, yy, spec['hood'] + 0.035),
                 scale=(L * 0.20, 0.085, 0.006), rot=(0, 0.045, 0))
            prim('cube', 'stripe_deck', coll, M['Stripe'], loc=(-L * 0.32, yy, deck + 0.03),
                 scale=(L * 0.16, 0.085, 0.006), rot=(0, -0.03, 0))
    if spec.get('openTop'):
        for side in (1, -1):
            hump = prim('sphere', 'speedster_hump', coll, M['Paint'], loc=(-L * 0.16, side * 0.34, deck + 0.02),
                        scale=(0.52, 0.17, 0.13), segments=40, ring_count=20)

def add_interior(spec, coll):
    L, belt = spec['L'], spec['belt']
    s0, s1 = spec['cabin']
    cx0, cx1 = (s0 - 0.5) * L, (s1 - 0.5) * L
    # tub floor + rear bulkhead
    prim('cube', 'cockpit_floor', coll, M['Interior'], loc=((cx0 + cx1) / 2, 0, 0.34),
         scale=((cx1 - cx0) / 2, spec['cabinW'] * 0.92, 0.05))
    prim('cube', 'bulkhead', coll, M['Interior'], loc=(cx0 + 0.06, 0, belt - 0.16), scale=(0.05, spec['cabinW'] * 0.9, 0.26))
    # dashboard + screen + vents
    dash = prim('cube', 'dashboard', coll, M['Interior'], loc=(cx1 - 0.24, 0, belt - 0.17),
                scale=(0.20, spec['cabinW'] * 0.94, 0.11), rot=(0, 0.25, 0))
    bevel(dash, 0.06)
    prim('cube', 'dash_screen', coll, M['Screen'], loc=(cx1 - 0.36, 0.05, belt - 0.02), scale=(0.015, 0.19, 0.10), rot=(0, 0.35, 0))
    prim('cube', 'cluster', coll, M['Screen'], loc=(cx1 - 0.38, 0.34, belt - 0.03), scale=(0.015, 0.15, 0.075), rot=(0, 0.35, 0))
    for i, yy in enumerate((-0.5, -0.18, 0.55)):
        prim('cube', f'vent{i}', coll, M['DarkTrim'], loc=(cx1 - 0.37, yy, belt - 0.06), scale=(0.012, 0.07, 0.028))
    # console
    con = prim('cube', 'console', coll, M['Carbon'], loc=((cx0 + cx1) / 2 + 0.12, 0, 0.52), scale=(0.55, 0.11, 0.10), rot=(0, 0.10, 0))
    bevel(con, 0.04)
    prim('cylinder', 'shifter', coll, M['Chrome'], loc=(cx1 - 0.72, 0, 0.66), rot=(0, 0.3, 0), radius=0.018, depth=0.13, vertices=20)
    prim('sphere', 'shift_knob', coll, M['Carbon'], loc=(cx1 - 0.74, 0, 0.73), scale=(0.035, 0.035, 0.035), segments=24, ring_count=14)
    # steering wheel (driver left, +Y)
    sx, sy, sz = cx1 - 0.52, 0.34, belt - 0.07
    tube('steer_column', coll, M['Interior'], [(cx1 - 0.30, sy, belt - 0.16), (sx + 0.04, sy, sz)], 0.028)
    prim('torus', 'steering_wheel', coll, M['Interior'], loc=(sx, sy, sz), rot=(0, math.pi / 2 - 0.42, 0),
         major_radius=0.175, minor_radius=0.021, major_segments=56, minor_segments=14)
    prim('cylinder', 'steer_hub', coll, M['Carbon'], loc=(sx, sy, sz), rot=(0, math.pi / 2 - 0.42, 0),
         radius=0.055, depth=0.05, vertices=28)
    for a in (math.pi / 2, math.pi / 2 + 2.2, math.pi / 2 - 2.2):
        prim('cube', 'steer_spoke', coll, M['Carbon'],
             loc=(sx + math.sin(0.42) * math.cos(a) * 0.09, sy + math.sin(a) * 0.09, sz + math.cos(0.42) * math.cos(a) * 0.09),
             scale=(0.016, 0.085, 0.020), rot=(a, 0, 0))
    # seats with bolsters + harness slots
    for side in (1, -1):
        sy2 = side * 0.34
        seat_x = cx0 + 0.52
        base = prim('cube', 'seat_base', coll, M['Seat'], loc=(seat_x + 0.10, sy2, 0.44), scale=(0.27, 0.25, 0.075), rot=(0, -0.06, 0))
        bevel(base, 0.05)
        back = prim('cube', 'seat_back', coll, M['Seat'], loc=(seat_x - 0.16, sy2, 0.74), scale=(0.085, 0.26, 0.36), rot=(0, 0.30, 0))
        bevel(back, 0.06)
        for bs in (1, -1):
            bol = prim('sphere', 'seat_bolster', coll, M['Seat'], loc=(seat_x - 0.10, sy2 + bs * 0.24, 0.72),
                       scale=(0.10, 0.07, 0.30), rot=(0, 0.30, 0), segments=28, ring_count=16)
            bol2 = prim('sphere', 'seat_bolster_low', coll, M['Seat'], loc=(seat_x + 0.12, sy2 + bs * 0.24, 0.48),
                        scale=(0.26, 0.065, 0.09), segments=28, ring_count=16)
        prim('cube', 'seat_insert', coll, M['SeatAccent'], loc=(seat_x - 0.075, sy2, 0.76), scale=(0.02, 0.13, 0.28), rot=(0, 0.30, 0))
        prim('cube', 'headrest', coll, M['Seat'], loc=(seat_x - 0.28, sy2, 1.06), scale=(0.07, 0.14, 0.09), rot=(0, 0.30, 0))
    if spec.get('cage'):
        cw = spec['cabinW'] * 0.86
        for side in (1, -1):
            tube('cage_main', coll, M['MetalDark'],
                 [(cx0 + 0.18, side * cw, 0.42), (cx0 + 0.14, side * cw, spec['roof'] - 0.10),
                  (cx1 - 0.30, side * cw * 0.92, spec['roof'] - 0.12), (cx1 - 0.16, side * cw * 0.95, belt - 0.05)], 0.021)
        tube('cage_top', coll, M['MetalDark'],
             [(cx0 + 0.14, -cw, spec['roof'] - 0.10), (cx0 + 0.14, cw, spec['roof'] - 0.10)], 0.021)
        tube('cage_dash', coll, M['MetalDark'],
             [(cx1 - 0.30, -cw * 0.92, spec['roof'] - 0.12), (cx1 - 0.30, cw * 0.92, spec['roof'] - 0.12)], 0.021)

def build_car(spec, offset_x=0.0):
    coll = bpy.data.collections.new(spec['id'])
    bpy.context.scene.collection.children.link(coll)
    # paint material per car (runtime overrides by name 'Paint')
    paint = mat('Paint_' + spec['id'], spec['paint'], 0.32, 0.55, 1.0)
    accent = mat('Accent_' + spec['id'], spec['accent'], 0.4, 0.4, 0.8)
    saved = M['Paint']
    M['Paint'] = paint
    # lower body loft
    body = loft('body', body_stations(spec), coll, [paint])
    subdiv_apply(body, 2)
    # greenhouse with painted roof/pillars via face materials
    stations, s0, s1 = cabin_stations(spec)
    nst = len(stations)
    nprof = len(stations[0][1])  # full loop points; half sampled 15 -> loop 28
    half_n = 15
    def cabin_mat(i, j):
        # j indexes loop; top-center segments near j=half_n-1 and wrap
        top_dist = min(abs(j - (half_n - 2)), abs(j - (half_n - 1)), abs(j - half_n))
        end_band = i < 3 or i > nst - 4
        if spec.get('openTop'):
            return 1  # all glass windshield
        if spec['roofPaint'] and top_dist <= 3 and not end_band:
            return 0  # painted roof
        if end_band and top_dist > 3:
            return 0  # A/C pillars
        return 1
    cabin = loft('cabin', stations, coll, [paint, M['Glass']], face_mat_fn=cabin_mat)
    subdiv_apply(cabin, 2)
    # wheel arch boolean cuts
    wb = spec['wheelbase'] / 2
    hubs = [(wb, spec['W'] / 2 - spec['tireW'] * 0.44, spec['tireR']),
            (wb, -(spec['W'] / 2 - spec['tireW'] * 0.44), spec['tireR']),
            (-wb, spec['W'] / 2 - spec['tireW'] * 0.5, spec['tireR']),
            (-wb, -(spec['W'] / 2 - spec['tireW'] * 0.5), spec['tireR'])]
    for (hx, hy, hz) in hubs:
        cutter = prim('cylinder', 'arch_cutter', coll, None, loc=(hx, 0, hz), rot=(math.pi / 2, 0, 0),
                      radius=spec['tireR'] + 0.055, depth=spec['W'] + 0.5, vertices=64)
        boolean_cut(body, cutter)
        bpy.data.objects.remove(cutter, do_unlink=True)
        # arch lip (half torus) both sides
        for side in (1, -1):
            lip = prim('torus', 'arch_lip', coll, M['Carbon'], loc=(hx, side * (spec['W'] / 2 - 0.022), hz),
                       rot=(math.pi / 2, 0, 0), major_radius=spec['tireR'] + 0.048, minor_radius=0.013,
                       major_segments=56, minor_segments=10)
            # keep upper half only
            bm = bmesh.new(); bm.from_mesh(lip.data)
            verts_del = [v for v in bm.verts if (lip.matrix_world @ v.co).z < hz - 0.02]
            bmesh.ops.delete(bm, geom=verts_del, context='VERTS')
            bm.to_mesh(lip.data); bm.free()
    # dark inner arch tubs so you can't see through the car
    for (hx, hy, hz) in hubs:
        prim('cylinder', 'arch_tub', coll, M['DarkTrim'], loc=(hx, hy * 0.55, hz), rot=(math.pi / 2, 0, 0),
             radius=spec['tireR'] + 0.045, depth=spec['tireW'] * 0.9, vertices=48)
    add_details(spec, coll)
    add_interior(spec, coll)
    wheels = []
    names = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR']
    for name, hub in zip(names, hubs):
        wheels.append(build_wheel(spec, coll, name, hub, front=name in ('Wheel_FL', 'Wheel_FR')))
    M['Paint'] = saved
    # root empty for offset in lineup / export identity
    root = bpy.data.objects.new(spec['id'] + '_root', None)
    coll.objects.link(root)
    bpy.context.view_layer.update()
    for obj in list(coll.objects):
        if obj is root or obj.parent is not None:
            continue
        obj.parent = root
    root.location.x = offset_x
    return coll, root

def export_car(coll, spec):
    bpy.ops.object.select_all(action='DESELECT')
    objs = list(coll.objects)
    # export at origin: temporarily zero root offset
    root = bpy.data.objects[spec['id'] + '_root']
    ox = root.location.x
    root.location.x = 0
    for o in objs:
        o.select_set(True)
    path = os.path.join(OUT, f"car_{spec['id']}.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True,
                              export_apply=True, export_yup=True,
                              export_draco_mesh_compression_enable=True,
                              export_draco_mesh_compression_level=6,
                              export_draco_position_quantization=14,
                              export_draco_normal_quantization=10)
    root.location.x = ox
    return path

def main():
    clean_scene()
    build_materials()
    specs = [s for s in CARS if not ONLY or s['id'] == ONLY]
    report = {}
    for i, spec in enumerate(specs):
        print(f"=== building {spec['id']} ===", flush=True)
        coll, root = build_car(spec, offset_x=i * 6.0)
        tris = tri_count(list(coll.objects))
        path = export_car(coll, spec)
        size = os.path.getsize(path)
        report[spec['id']] = dict(name=spec['name'], tris=tris, glb_bytes=size)
        print(f"=== {spec['id']}: {tris:,} tris, {size/1e6:.2f} MB ===", flush=True)
    with open(os.path.join(ROOT, 'blender', 'cars_report.json'), 'w') as f:
        json.dump(report, f, indent=2)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ROOT, 'blender', 'cars.blend'), compress=True)
    if RENDER:
        scene = bpy.context.scene
        scene.render.engine = 'CYCLES'
        scene.cycles.samples = 20
        scene.cycles.device = 'CPU'
        scene.render.resolution_x = 1920
        scene.render.resolution_y = 720
        world = bpy.data.worlds.new('W'); scene.world = world
        world.use_nodes = True
        bg = world.node_tree.nodes['Background']
        bg.inputs[0].default_value = (0.55, 0.68, 0.85, 1)
        bg.inputs[1].default_value = 0.9
        sun_data = bpy.data.lights.new('sun', 'SUN'); sun_data.energy = 4.5; sun_data.angle = 0.06
        sun = bpy.data.objects.new('sun', sun_data); scene.collection.objects.link(sun)
        sun.rotation_euler = (math.radians(52), math.radians(18), math.radians(-35))
        ground = prim('plane', 'ground', scene.collection, mat('Ground', (0.16, 0.17, 0.19), 0.55), scale=(60, 30, 1))
        cam_data = bpy.data.cameras.new('cam'); cam_data.lens = 34
        cam = bpy.data.objects.new('cam', cam_data); scene.collection.objects.link(cam)
        cx = (len(specs) - 1) * 3.0
        cam.location = (cx + 11.0, -27.0, 5.2)
        direction = Vector((cx, 0, 0.55)) - cam.location
        cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
        scene.camera = cam
        scene.render.filepath = os.path.join(ROOT, 'docs', 'blender-cars-lineup.png')
        bpy.ops.render.render(write_still=True)
        print("render done", flush=True)

main()
