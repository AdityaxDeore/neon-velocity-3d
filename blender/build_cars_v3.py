"""Neon Velocity v3 — parametrized car builder (PLAN_V3.md proportion specs).

Run one car per process (factory reset each time):
  blender -b --python blender/build_cars_v3.py -- --car modena      # gt3rs|modena|spyder918|speedster|sf90|fxxk
  blender -b --python blender/build_cars_v3.py -- --car modena --dry   # build + tri count only, no export/render
  blender -b --python blender/build_cars_v3.py -- --lineup             # import all GLBs, render docs/renders/lineup.png
Out:  public/models/car_<name>.glb (Draco), docs/renders/<name>_{34,rear}.png, blender/cars_v3_report.json (merged)

Axes (Blender): +X forward, +Y left, +Z up, ground z=0. Axle midpoint at x=0.
Each car is a SPECS entry: dimensions, body/cabin station profiles (pchip), glass zones, body cuts
(recessed intakes), wheel style, interior offsets and a details function for its silhouette cues.
Runtime contract (src/cars.ts): material names (Paint, Glass, Carbon, ...) and wheel nodes
Wheel_FL/FR/RL/RR with hub origins and identity rotation.
"""
import bpy, bmesh, math, os, bisect, json, sys

# Blender 4.0 distro build ships without Draco; reuse the lib from the local 4.2 download if present
_DRACO = os.path.expanduser('~/workspace/.blender-dl/blender-4.2.9-linux-x64/4.2/python/lib/python3.11/site-packages')
if 'BLENDER_EXTERN_DRACO_LIBRARY_PATH' not in os.environ and os.path.exists(os.path.join(_DRACO, 'libextern_draco.so')):
    os.environ['BLENDER_EXTERN_DRACO_LIBRARY_PATH'] = os.path.join(_DRACO, 'libextern_draco.so')
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OUT_REN = os.path.join(ROOT, 'docs', 'renders')
REPORT = os.path.join(ROOT, 'blender', 'cars_v3_report.json')
os.makedirs(OUT_REN, exist_ok=True)
ORDER = ['gt3rs', 'modena', 'spyder918', 'speedster', 'sf90', 'fxxk']

# ---------------------------------------------------------------- utils
def pchip(keys):
    keys = sorted(keys)
    xs = [k[0] for k in keys]; ys = [k[1] for k in keys]; n = len(xs)
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]
    d = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]
    m = [0.0] * n; m[0] = d[0]; m[-1] = d[-1]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] <= 0:
            m[i] = 0.0
        else:
            w1 = 2 * h[i] + h[i - 1]; w2 = h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    def f(x):
        if x <= xs[0]: return ys[0]
        if x >= xs[-1]: return ys[-1]
        i = bisect.bisect_right(xs, x) - 1
        t = (x - xs[i]) / h[i]; t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1])
    return f

def P(*keys): return pchip(list(keys))
def sgn(v): return 1.0 if v >= 0 else -1.0
def sstep(a, b, v):
    t = min(1.0, max(0.0, (v - a) / (b - a))); return t * t * (3 - 2 * t)
def bump(x, c, wf, wr):
    t = (x - c) / (wf if x > c else wr)
    return math.cos(t * math.pi / 2) ** 2 if abs(t) < 1 else 0.0
def srgb(hexv):
    return tuple(((hexv >> s & 255) / 255.0) ** 2.2 for s in (16, 8, 0))

# ---------------------------------------------------------------- scene + materials
scene = None
COLL = None
C = None   # active spec (dict)

MAT_ORDER = ['Paint', 'Glass', 'Carbon', 'DarkTrim', 'Grille', 'Tire', 'Rim', 'RimDark', 'Brake',
             'Caliper', 'Chrome', 'Exhaust', 'LightFront', 'LightRear', 'LensClear', 'Interior',
             'Seat', 'SeatAccent', 'MetalDark', 'Accent']
MI = {n: i for i, n in enumerate(MAT_ORDER)}
MATS = {}

def principled(name, color, rough=0.5, metal=0.0, coat=0.0, emit=None, emit_s=0.0, trans=0.0, alpha=1.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    b.inputs['Coat Weight'].default_value = coat
    b.inputs['Coat Roughness'].default_value = 0.03
    b.inputs['Transmission Weight'].default_value = trans
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha; m.blend_method = 'BLEND'
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = emit_s
    MATS[name] = m
    return m, b

def build_materials():
    m, b = principled('Paint', C['paint'], 0.28, 0.6, 1.0)                      # metallic clearcoat
    nt = m.node_tree                                                          # metallic flake
    noise = nt.nodes.new('ShaderNodeTexNoise'); noise.inputs['Scale'].default_value = 1500
    ramp = nt.nodes.new('ShaderNodeMapRange'); ramp.inputs['To Min'].default_value = 0.22; ramp.inputs['To Max'].default_value = 0.34
    nt.links.new(noise.outputs['Fac'], ramp.inputs['Value']); nt.links.new(ramp.outputs['Result'], b.inputs['Roughness'])
    principled('Glass', (0.012, 0.014, 0.018), 0.03, 0.0, trans=0.55, alpha=0.9)   # dark smoked
    m, b = principled('Carbon', (0.02, 0.02, 0.022), 0.3, 0.2, 0.8)          # weave via checker
    nt = m.node_tree
    tc = nt.nodes.new('ShaderNodeTexCoord'); ck = nt.nodes.new('ShaderNodeTexChecker')
    ck.inputs['Scale'].default_value = 160
    ck.inputs['Color1'].default_value = (0.012, 0.012, 0.014, 1); ck.inputs['Color2'].default_value = (0.04, 0.04, 0.045, 1)
    nt.links.new(tc.outputs['Object'], ck.inputs['Vector']); nt.links.new(ck.outputs['Color'], b.inputs['Base Color'])
    principled('DarkTrim', (0.01, 0.01, 0.011), 0.6)
    principled('Grille', (0.006, 0.006, 0.007), 0.75)
    principled('Tire', (0.018, 0.018, 0.019), 0.85)
    principled('Rim', C['rim'], 0.25, 1.0)
    principled('RimDark', (0.02, 0.02, 0.022), 0.5, 0.8)
    principled('Brake', (0.35, 0.34, 0.33), 0.45, 1.0)
    principled('Caliper', C['caliper'], 0.35, 0.0, 0.8)
    principled('Chrome', (0.9, 0.9, 0.92), 0.05, 1.0)
    principled('Exhaust', (0.55, 0.45, 0.38), 0.3, 1.0)
    principled('LightFront', (0.9, 0.95, 1.0), 0.1, emit=(0.85, 0.92, 1.0), emit_s=6.0)
    principled('LightRear', (0.6, 0.0, 0.0), 0.2, emit=(1.0, 0.02, 0.01), emit_s=4.0)
    principled('LensClear', (0.9, 0.9, 0.9), 0.0, trans=1.0, alpha=0.25)
    principled('Interior', (0.025, 0.025, 0.027), 0.7)
    principled('Seat', C.get('seat', (0.03, 0.03, 0.032)), 0.8)
    principled('SeatAccent', C.get('seat_accent', (0.7, 0.4, 0.02)), 0.6)
    principled('MetalDark', (0.08, 0.08, 0.085), 0.4, 1.0)
    principled('Accent', C['caliper'], 0.35, 0.0, 0.8)

def make_obj(name, bm, smooth=True, auto=35.0):
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for mn in MAT_ORDER: me.materials.append(MATS[mn])
    for p in me.polygons: p.use_smooth = smooth
    me.use_auto_smooth = True; me.auto_smooth_angle = math.radians(auto)
    ob = bpy.data.objects.new(name, me); COLL.objects.link(ob)
    return ob

def set_mat(bm, mat):
    for f in bm.faces: f.material_index = MI[mat]

def bm_box(size, mat):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts); set_mat(bm, mat); return bm

def bm_cyl(r, depth, mat, segs=32, r2=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=r, radius2=r if r2 is None else r2, depth=depth)
    set_mat(bm, mat); return bm

def bm_sphere(r, mat, u=24, v=12):
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=r)
    set_mat(bm, mat); return bm

def xform(bm, loc=(0, 0, 0), rot=None, scale=None, quat=None):
    M = Matrix.Translation(Vector(loc))
    if quat is not None: M = M @ quat.to_matrix().to_4x4()
    if rot is not None:
        M = M @ (Matrix.Rotation(rot[2], 4, 'Z') @ Matrix.Rotation(rot[1], 4, 'Y') @ Matrix.Rotation(rot[0], 4, 'X'))
    if scale is not None:
        M = M @ Matrix.Diagonal((*scale, 1))
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts)
    return bm

def part(name, bm, smooth=True, **kw):
    return make_obj(name, xform(bm, **kw), smooth)

def loft(rings, cap=True):
    bm = bmesh.new(); N = len(rings[0])
    vs = [[bm.verts.new(p) for p in r] for r in rings]
    for i in range(len(rings) - 1):
        for j in range(N):
            bm.faces.new((vs[i][j], vs[i][(j + 1) % N], vs[i + 1][(j + 1) % N], vs[i + 1][j]))
    if cap:
        bm.faces.new(vs[0][::-1]); bm.faces.new(vs[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm

def sweep(points, up, w, t, mat, cap=True):
    """Rectangular section (w along `up`, t along side; t may be per-point list) along a 3D polyline."""
    up = Vector(up).normalized(); rings = []
    ts = t if isinstance(t, (list, tuple)) else [t] * len(points)
    for i, p in enumerate(points):
        t = ts[i]
        p = Vector(p)
        a = Vector(points[max(i - 1, 0)]); b = Vector(points[min(i + 1, len(points) - 1)])
        tan = (b - a).normalized(); side = tan.cross(up).normalized(); u2 = side.cross(tan).normalized()
        rings.append([p + u2 * (w / 2) * sy + side * (t / 2) * sx for sx, sy in ((1, 1), (-1, 1), (-1, -1), (1, -1))])
    bm = loft(rings, cap); set_mat(bm, mat); return bm

def lathe(profile, segs, mat_fn=None):
    """Revolve closed (r, a) profile around Y axis (a = axial along +Y)."""
    bm = bmesh.new(); n = len(profile); rings = []
    for k in range(segs):
        ang = 2 * math.pi * k / segs
        rings.append([bm.verts.new((r * math.cos(ang), a, r * math.sin(ang))) for r, a in profile])
    for k in range(segs):
        r0, r1 = rings[k], rings[(k + 1) % segs]
        for j in range(n):
            f = bm.faces.new((r0[j], r0[(j + 1) % n], r1[(j + 1) % n], r1[j]))
            f.material_index = MI[mat_fn(j) if mat_fn else 'Tire']
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm

def bake(ob):
    """Apply all modifiers via evaluated copy."""
    dg = bpy.context.evaluated_depsgraph_get(); ev = ob.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=dg)
    old = ob.data; ob.modifiers.clear(); ob.data = me; bpy.data.meshes.remove(old)
    me.use_auto_smooth = True; me.auto_smooth_angle = math.radians(35)

def subdivide(ob, lvl):
    m = ob.modifiers.new('sub', 'SUBSURF'); m.levels = lvl; m.render_levels = lvl
    bake(ob)

def boolean_cut(ob, cutter):
    m = ob.modifiers.new('cut', 'BOOLEAN'); m.object = cutter; m.solver = 'EXACT'
    try: m.material_mode = 'INDEX'
    except Exception: pass
    bake(ob); bpy.data.objects.remove(cutter, do_unlink=True)

def tframe(n, yaw=0.0, fwd=(1, 0, 0)):
    """Quaternion: local Z = surface normal, local X = `fwd` projected into the tangent plane (+ yaw about n)."""
    n = Vector(n).normalized(); f = Vector(fwd)
    t = f - n * f.dot(n)
    if t.length < 1e-4: t = Vector((0, 0, 1)) - n * n.z
    t.normalize()
    if yaw: t = Matrix.Rotation(yaw, 3, n) @ t
    b = n.cross(t)
    return Matrix((t, b, n)).transposed().to_quaternion()

# ---------------------------------------------------------------- body (station loft)
def body_ring(x, N):
    HW, ZB, ZT, ZS, RISE, EU, CLO = C['HW'], C['ZB'], C['ZT'], C['ZS'], C['RISE'], C['EU'], C['CLO']
    hw, zb, zt, zs, rf = HW(x), ZB(x), ZT(x), ZS(x), RISE(x)
    pts = []
    for j in range(N):
        th = 2 * math.pi * j / N; c, s = math.cos(th), math.sin(th)
        if s >= 0:   # upper: rounded, tumblehome, fender crown
            e = EU(x); lo = CLO(x)
            yy = sgn(c) * abs(c) ** (2 / e); zz = abs(s) ** (2 / e)
            y = hw * (1 - 0.05 * zz * zz) * yy; z = zs + (zt - zs) * zz
            z += rf * sstep(lo, min(0.86, lo + 0.26), abs(y) / hw) * zz ** 0.5
        else:        # lower: boxier, rocker tuck
            yy = sgn(c) * abs(c) ** (2 / 3.6); zz = abs(s) ** (2 / 3.6)
            y = hw * (1 - 0.075 * zz ** 1.5) * yy; z = zs - (zs - zb) * zz
        pts.append(Vector((x, y, z)))
    return pts

def build_body():
    n = 44; x0, x1 = C['X0'], C['X1']
    xs = []
    for i in range(n):
        t = i / (n - 1); u = 0.55 * t + 0.45 * (0.5 - 0.5 * math.cos(math.pi * t))
        xs.append(x0 + (x1 - x0) * u)
    bm = loft([body_ring(x, 48) for x in xs]); set_mat(bm, 'Paint')
    ob = make_obj('body', bm); subdivide(ob, 2)
    # wheel arches: per-side cylinder cutters (DarkTrim faces become the wheel well)
    for ax in (C['AX'], -C['AX']):
        hw = C['HW'](ax)
        for side in (1, -1):
            cb = bm_cyl(C['TIRE_R'] + 0.035, 0.46, 'DarkTrim', segs=72)
            boolean_cut(ob, part('cutter', cb, rot=(math.pi / 2, 0, 0), loc=(ax, side * (hw - 0.19), C['TIRE_R'])))
    # recessed openings (intakes, scoops, cockpit): box cutters oriented on the body surface
    cuts = C.get('cuts', [])
    if cuts:
        S0 = Surf([ob])
        for cut in cuts:
            mode, a, b, size, mat = cut[:5]; yaw = cut[5] if len(cut) > 5 else 0.0
            if mode == 'cockpit':      # elliptical open cockpit: a=(x, y_half), b=(x_half, z_floor)
                cz = b[1] + 0.6
                c = part('cutter', bm_cyl(1.0, 1.2, mat, segs=64), loc=(a[0], 0, cz), scale=(b[0], a[1], 1))
                boolean_cut(ob, c); continue
            loc, nrm = getattr(S0, mode)(a, b) if mode != 'side' else S0.side(a, b, size[3])
            if not loc: print('[v3] cut miss', cut); continue
            fwd = (0, 1, 0) if mode in ('front', 'back') else (1, 0, 0)
            q = tframe(nrm, yaw=(yaw * size[3] if mode == 'side' else yaw), fwd=fwd)
            c = part('cutter', bm_box((size[0], size[1], size[2] * 2), mat), loc=tuple(loc), quat=q)
            boolean_cut(ob, c)
    return ob

# ---------------------------------------------------------------- greenhouse
def cabin_ring(x, N=32):
    RT, CHB, CRATIO, CZB = C['RT'], C['CHB'], C['CRATIO'], C['CZB']
    rt, hb = RT(x), CHB(x); ht = hb * CRATIO(x); zm = (rt + CZB) / 2; zh = (rt - CZB) / 2
    pts = []
    for j in range(N):
        th = 2 * math.pi * j / N; c, s = math.cos(th), math.sin(th)
        z = zm + zh * sgn(s) * abs(s) ** (2 / 3.0)
        h = min(1.0, max(0.0, (z - CZB) / (rt - CZB)))
        w = hb + (ht - hb) * h ** 1.6
        pts.append(Vector((x, w * sgn(c) * abs(c) ** (2 / 3.0), z)))
    return pts

def glass_mat(x, h, rel, nr):
    g = C['glass']
    if abs(nr.x) > 0.97 and abs(nr.y) < 0.2 and abs(nr.z) < 0.2 and (x > g['c0'] - 0.01 or x < g['c1'] + 0.01):
        return 'Paint'                                        # end caps
    if abs(nr.y) > 0.55:                                      # sides: DLO with optional quarter pillar
        if g['h'][0] < h < g['h'][1] and g['dlo'][0] < x < g['dlo'][1] and not (g['qp'][0] < x < g['qp'][1]):
            return 'Glass'
    elif nr.z > 0:
        if x > g['ws'] and rel < g['ws_rel'] and h > 0.3:
            return 'Glass'                                    # windshield, A-pillars stay paint
        if g['rear'] and g['rear'][0] < x < g['rear'][1] and rel < g['rear_rel']:
            return 'Glass'                                    # rear window / engine glass
    return 'Paint'

def build_cabin():
    xs = C.get('cabin_xs') or [C['glass']['c0'] + (C['glass']['c1'] - C['glass']['c0']) * i / 23 for i in range(24)]
    RT, CHB, CZB = C['RT'], C['CHB'], C['CZB']
    bm = loft([cabin_ring(x) for x in xs])
    for f in bm.faces:
        c = f.calc_center_median(); x = c.x
        h = (c.z - CZB) / max(1e-3, RT(x) - CZB); rel = abs(c.y) / CHB(x)
        f.material_index = MI[glass_mat(x, h, rel, f.normal)]
    ob = make_obj('cabin', bm); subdivide(ob, 2)
    return ob

# ---------------------------------------------------------------- surface queries
class Surf:
    def __init__(self, obs):
        bm = bmesh.new()
        for ob in obs:
            tmp = bmesh.new(); tmp.from_mesh(ob.data); tmp.transform(ob.matrix_world)
            me = bpy.data.meshes.new('tmp'); tmp.to_mesh(me); tmp.free(); bm.from_mesh(me); bpy.data.meshes.remove(me)
        self.t = BVHTree.FromBMesh(bm); bm.free()
    def hit(self, origin, d):
        loc, nrm, _, _ = self.t.ray_cast(Vector(origin), Vector(d).normalized(), 10.0)
        return loc, nrm
    def down(self, x, y): return self.hit((x, y, 3.0), (0, 0, -1))
    def front(self, y, z): return self.hit((4.0, y, z), (-1, 0, 0))
    def back(self, y, z): return self.hit((-4.0, y, z), (1, 0, 0))
    def side(self, x, z, s): return self.hit((x, s * 3.0, z), (0, -s, 0))

def on_surface(name, size, mat, loc, nrm, inset=0.0, smooth=False):
    q = nrm.to_track_quat('Z', 'Y')
    bm = bm_box(size, mat)
    return part(name, bm, smooth, loc=tuple(loc - nrm * inset), quat=q)

# ---------------------------------------------------------------- GT3 RS details (unchanged from v3 prototype)
def build_details_gt3(S):
    HW, AX = C['HW'], C['AX']
    # hood vents (RS front lid), framed
    for s in (1, -1):
        loc, n = S.down(1.62, s * 0.29)
        on_surface('hood_vent', (0.30, 0.22, 0.03), 'Grille', loc, n, inset=0.008)
        for k in range(4):
            on_surface('hood_vent_slat', (0.27, 0.012, 0.012), 'DarkTrim', loc + n * 0.004 + Vector((0.0, 0, 0)) + Vector((0, (k - 1.5) * 0.045, 0)), n)
    # front intakes + splitter
    for y, w in ((0.0, 0.62), (0.60, 0.26), (-0.60, 0.26)):
        loc, n = S.front(y, 0.30)
        if loc: on_surface('intake', (w, 0.13, 0.05), 'Grille', loc, n, inset=0.012)
    sp = bm_cyl(1.0, 0.025, 'Carbon', segs=48)
    part('splitter', sp, smooth=False, loc=(2.02, 0, 0.115), scale=(0.27, 0.80, 1.0))
    # headlights: upright ovals on fender fronts with projector + DRL ring
    for s in (1, -1):
        loc, n = S.down(1.90, s * 0.60)
        if not loc: continue
        q = n.to_track_quat('Z', 'Y')
        part('headlight_bezel', bm_sphere(1.0, 'DarkTrim'), loc=tuple(loc - n * 0.03), quat=q, scale=(0.152, 0.128, 0.045))
        part('headlight_lens', bm_sphere(1.0, 'LensClear'), loc=tuple(loc - n * 0.02), quat=q, scale=(0.135, 0.115, 0.05))
        part('headlight_bowl', bm_sphere(1.0, 'Chrome'), loc=tuple(loc - n * 0.035), quat=q, scale=(0.128, 0.108, 0.04))
        part('headlight_proj', bm_cyl(0.042, 0.03, 'Chrome', 24), loc=tuple(loc + n * 0.002), quat=q)
        part('headlight_led', bm_cyl(0.03, 0.032, 'LightFront', 24), loc=tuple(loc + n * 0.003), quat=q)
        for k in range(4):
            a = math.pi / 4 + k * math.pi / 2
            off = q @ Vector((math.cos(a) * 0.088, math.sin(a) * 0.072, 0))
            part('drl', bm_sphere(0.012, 'LightFront', 10, 6), loc=tuple(loc + off), scale=(1.4, 1.4, 0.6), quat=q)
    # full-width taillight bar following rear surface + end clusters
    pts = []
    for i in range(25):
        y = -0.80 + 1.60 * i / 24
        loc, n = S.back(y, 0.835)
        if loc: pts.append(loc - Vector((0.004, 0, 0)))
    if len(pts) > 3:
        make_obj('taillight', sweep(pts, (0, 0, 1), 0.032, 0.03, 'LightRear'), smooth=False)
    for s in (1, -1):
        loc, n = S.back(s * 0.72, 0.80)
        if loc: on_surface('tail_cluster', (0.16, 0.07, 0.03), 'LightRear', loc, n, inset=0.01)
    # rear: grille, diffuser fins, centre exhausts
    loc, n = S.back(0.0, 0.40)
    if loc: on_surface('rear_grille', (0.95, 0.10, 0.04), 'Grille', loc, n, inset=0.01)
    part('diffuser', bm_box((0.40, 1.30, 0.025), 'Carbon'), smooth=False, loc=(-2.12, 0, 0.19), rot=(0, -0.22, 0))
    for k in range(6):
        part('diff_fin', bm_box((0.36, 0.012, 0.08), 'Carbon'), smooth=False, loc=(-2.13, -0.55 + k * 0.22, 0.22), rot=(0, -0.22, 0))
    for s in (1, -1):
        part('exhaust', bm_cyl(0.052, 0.22, 'Exhaust', 32), loc=(-2.30, s * 0.085, 0.30), rot=(0, math.pi / 2, 0))
        part('exhaust_in', bm_cyl(0.042, 0.225, 'DarkTrim', 32), loc=(-2.30, s * 0.085, 0.30), rot=(0, math.pi / 2, 0))
    # engine lid grille under the wing
    loc, n = S.down(-2.12, 0.0)
    if loc: on_surface('lid_grille', (0.14, 0.62, 0.02), 'Grille', loc, n, inset=0.006)
    # rocker skirts + RS rear-fender intakes
    for s in (1, -1):
        part('skirt', bm_box((1.62, 0.05, 0.075), 'Carbon'), smooth=False, loc=(0.0, s * 0.865, 0.16))
        loc, n = S.side(-0.70, 0.60, s)
        if loc: on_surface('fender_intake', (0.22, 0.085, 0.04), 'Grille', loc, n, inset=0.012)
    # door shut lines (panel gaps)
    for s in (1, -1):
        for xd in (0.72, -0.48):
            pts = []
            for k in range(14):
                z = 0.22 + (0.83 - 0.22) * k / 13
                loc, n = S.side(xd - 0.03 * k / 13, z, s)
                if loc: pts.append(loc + n * 0.0015)
            if len(pts) > 3: make_obj('door_gap', sweep(pts, (1, 0, 0), 0.006, 0.004, 'DarkTrim'), smooth=False)
    # mirrors on stalks
    for s in (1, -1):
        loc, n = S.side(0.56, 0.80, s)
        if not loc: continue
        tip = loc + Vector((0.02, s * 0.12, 0.06))
        make_obj('mirror_stalk', sweep([loc - Vector((0, s * 0.01, 0)), loc + Vector((0.0, s * 0.07, 0.04)), tip], (1, 0, 0), 0.03, 0.012, 'Carbon'), smooth=False)
        part('mirror_cap', bm_sphere(1.0, 'Paint'), loc=tuple(tip + Vector((0, s * 0.04, 0.02))), scale=(0.06, 0.11, 0.055))
        part('mirror_glass', bm_cyl(1.0, 0.004, 'Chrome', 24), loc=tuple(tip + Vector((-0.045, s * 0.04, 0.02))),
             rot=(0, math.pi / 2, 0), scale=(0.045, 0.095, 1))
    # ducktail gurney
    loc, n = S.down(-2.25, 0.0)
    if loc: part('ducktail_lip', bm_box((0.04, 1.30, 0.025), 'Carbon'), smooth=False, loc=tuple(loc + Vector((0, 0, 0.008))))

def build_wing_gt3(S):
    # NACA-4412-like section, chord 0.38, -9 deg, top at ~1.40 (above 1.32 roofline)
    c, xc, zc, aoa = 0.38, -2.02, 1.40, math.radians(9)
    sec2 = []
    for i in range(16):
        t = 1 - i / 15; xx = (1 - math.cos(math.pi * t)) / 2
        yt = 5 * 0.13 * (0.2969 * math.sqrt(xx) - 0.126 * xx - 0.3516 * xx ** 2 + 0.2843 * xx ** 3 - 0.1036 * xx ** 4)
        yc = 0.04 / 0.16 * (0.8 * xx - xx * xx) if xx < 0.4 else 0.04 / 0.36 * (0.2 + 0.8 * xx - xx * xx)
        sec2.append((xx, yc + yt))
    for i in range(1, 15):
        xx = (1 - math.cos(math.pi * i / 15)) / 2
        yt = 5 * 0.13 * (0.2969 * math.sqrt(xx) - 0.126 * xx - 0.3516 * xx ** 2 + 0.2843 * xx ** 3 - 0.1036 * xx ** 4)
        yc = 0.04 / 0.16 * (0.8 * xx - xx * xx) if xx < 0.4 else 0.04 / 0.36 * (0.2 + 0.8 * xx - xx * xx)
        sec2.append((xx, yc - yt))
    rings = []
    for y in (-0.86, -0.43, 0.0, 0.43, 0.86):
        ring = []
        for xx, z in sec2:
            lx, lz = -(xx - 0.25) * c, z * c        # leading edge forward (+X)
            rx = lx * math.cos(aoa) - lz * math.sin(aoa); rz = lx * math.sin(aoa) + lz * math.cos(aoa)
            ring.append(Vector((xc + rx, y, zc + rz)))
        rings.append(ring)
    bm = loft(rings); set_mat(bm, 'Carbon'); make_obj('wing', bm)
    for s in (1, -1):
        part('endplate', bm_box((0.46, 0.012, 0.24), 'Carbon'), smooth=False, loc=(xc - 0.03, s * 0.866, zc - 0.03), rot=(0, 0.06, 0))
    # swan-neck uprights: rise from fastback, arc over and grip the wing's top surface
    for s in (1, -1):
        y = s * 0.32; zb = S.down(-1.84, y)[0].z
        path = [(-1.84, y, zb - 0.02), (-1.85, y, zb + 0.12), (-1.87, y, 1.24), (-1.90, y, 1.40), (-1.95, y, 1.485),
                (-2.01, y, 1.50), (-2.06, y, 1.475), (-2.08, y, 1.445)]
        tt = [0.20, 0.17, 0.12, 0.095, 0.08, 0.075, 0.07, 0.07]
        make_obj('swan_neck', sweep(path, (0, 1, 0), 0.022, tt, 'Carbon'), smooth=False)
        loc, n = S.down(-1.84, y)
        on_surface('wing_foot', (0.26, 0.07, 0.012), 'MetalDark', loc, n)
        part('wing_clamp', bm_box((0.11, 0.05, 0.012), 'MetalDark'), smooth=False, loc=(-2.055, y, 1.44), rot=(0, math.radians(9), 0))

def details_gt3(S):
    build_details_gt3(S); build_wing_gt3(S)

# ---------------------------------------------------------------- shared detail helpers (new cars)
def aerofoil(name, xc, zc, chord, ys, aoa_deg, thick=0.13, camber=0.04, mat='Carbon'):
    aoa = math.radians(aoa_deg); sec = []
    for i in range(16):
        t = 1 - i / 15; xx = (1 - math.cos(math.pi * t)) / 2
        yt = 5 * thick * (0.2969 * math.sqrt(xx) - 0.126 * xx - 0.3516 * xx ** 2 + 0.2843 * xx ** 3 - 0.1036 * xx ** 4)
        yc = camber / 0.16 * (0.8 * xx - xx * xx) if xx < 0.4 else camber / 0.36 * (0.2 + 0.8 * xx - xx * xx)
        sec.append((xx, yc + yt))
    for i in range(1, 15):
        xx = (1 - math.cos(math.pi * i / 15)) / 2
        yt = 5 * thick * (0.2969 * math.sqrt(xx) - 0.126 * xx - 0.3516 * xx ** 2 + 0.2843 * xx ** 3 - 0.1036 * xx ** 4)
        yc = camber / 0.16 * (0.8 * xx - xx * xx) if xx < 0.4 else camber / 0.36 * (0.2 + 0.8 * xx - xx * xx)
        sec.append((xx, yc - yt))
    rings = []
    for y in ys:
        ring = []
        for xx, z in sec:
            lx, lz = -(xx - 0.25) * chord, z * chord
            rx = lx * math.cos(aoa) - lz * math.sin(aoa); rz = lx * math.sin(aoa) + lz * math.cos(aoa)
            ring.append(Vector((xc + rx, y, zc + rz)))
        rings.append(ring)
    bm = loft(rings); set_mat(bm, mat); return make_obj(name, bm)

def strip_on(S, name, mode, pts2, off, w, t, mat, up=(0, 0, 1)):
    pts = []
    for a, b in pts2:
        loc, n = getattr(S, mode)(a, b)
        if loc: pts.append(loc + n * off)
    if len(pts) > 2: make_obj(name, sweep(pts, up, w, t, mat), smooth=False)

def headlight_cluster(S, x, y, sx, sy, yaw=0.0, dots=4, projs=((0.0, 0.0),)):
    loc, n = S.down(x, y)
    if not loc: return
    q = tframe(n, yaw)
    part('headlight_bezel', bm_sphere(1.0, 'DarkTrim'), loc=tuple(loc - n * 0.03), quat=q, scale=(sx * 1.12, sy * 1.12, 0.045))
    part('headlight_bowl', bm_sphere(1.0, 'Chrome'), loc=tuple(loc - n * 0.035), quat=q, scale=(sx * 0.95, sy * 0.95, 0.04))
    for px, py in projs:
        o = q @ Vector((px, py, 0))
        part('headlight_proj', bm_cyl(0.038, 0.03, 'Chrome', 24), loc=tuple(loc + o + n * 0.002), quat=q)
        part('headlight_led', bm_cyl(0.027, 0.032, 'LightFront', 24), loc=tuple(loc + o + n * 0.003), quat=q)
    for k in range(dots):
        a = math.pi / 4 + k * 2 * math.pi / dots
        off = q @ Vector((math.cos(a) * sx * 0.66, math.sin(a) * sy * 0.6, 0))
        part('drl', bm_sphere(0.012, 'LightFront', 10, 6), loc=tuple(loc + off), scale=(1.4, 1.4, 0.6), quat=q)
    part('headlight_lens', bm_sphere(1.0, 'LensClear'), loc=tuple(loc - n * 0.02), quat=q, scale=(sx, sy, 0.05))

def round_lamp(S, y, z, r):
    loc, n = S.back(y, z)
    if not loc: return
    q = tframe(n, fwd=(0, 0, 1))
    part('lamp_bezel', bm_cyl(r * 1.22, 0.04, 'DarkTrim', 40), loc=tuple(loc - n * 0.017), quat=q)
    part('lamp_ring', bm_cyl(r * 1.08, 0.04, 'Chrome', 40), loc=tuple(loc - n * 0.013), quat=q)
    part('lamp', bm_cyl(r, 0.04, 'LightRear', 40), loc=tuple(loc - n * 0.011), quat=q)
    part('lamp_core', bm_cyl(r * 0.38, 0.04, 'DarkTrim', 24), loc=tuple(loc - n * 0.009), quat=q)

def exhaust_tip(S, y, z, r, stick=-0.05, tilt=0.0):
    loc, n = S.back(y, z)
    x = (loc.x if loc else C['XR']) - 0.11 + stick
    part('exhaust', bm_cyl(r, 0.22, 'Exhaust', 32), loc=(x, y, z), rot=(0, math.pi / 2 + tilt, 0))
    part('exhaust_in', bm_cyl(r * 0.8, 0.225, 'DarkTrim', 32), loc=(x, y, z), rot=(0, math.pi / 2 + tilt, 0))

def louvre(S, x, y, sx, sy, slats=4, along='y'):
    loc, n = S.down(x, y)
    if not loc: return
    on_surface('louvre', (sx, sy, 0.03), 'Grille', loc, n, inset=0.01)
    for k in range(slats):
        f = (k - (slats - 1) / 2) / slats
        o = Vector((0, f * sy, 0)) if along == 'y' else Vector((f * sx, 0, 0))
        dims = (sx * 0.92, 0.012, 0.014) if along == 'y' else (0.012, sy * 0.92, 0.014)
        on_surface('louvre_slat', dims, 'Paint', loc + n * 0.006 + o, n)

def diffuser(x, z, length, width, fins, fin_h, ang=0.22):
    part('diffuser', bm_box((length, width, 0.025), 'Carbon'), smooth=False, loc=(x, 0, z), rot=(0, -ang, 0))
    for k in range(fins):
        y = -width / 2 + 0.06 + k * (width - 0.12) / max(1, fins - 1)
        part('diff_fin', bm_box((length * 0.92, 0.012, fin_h), 'Carbon'), smooth=False, loc=(x - 0.01, y, z + fin_h / 2 - 0.005), rot=(0, -ang, 0))

def splitter(x, z, sx, sy):
    part('splitter', bm_cyl(1.0, 0.025, 'Carbon', segs=48), smooth=False, loc=(x, 0, z), scale=(sx, sy, 1.0))

def common_details(S, doors, door_z, mirror, skirt=1.6):
    HW, ZB = C['HW'], C['ZB']
    for s in (1, -1):
        part('skirt', bm_box((skirt, 0.05, 0.075), 'Carbon'), smooth=False, loc=(0.0, s * (HW(0.0) - 0.022), ZB(0.0) + 0.03))
        for xd in doors:
            pts = []
            for k in range(14):
                z = ZB(xd) + 0.09 + (door_z - ZB(xd) - 0.09) * k / 13
                loc, n = S.side(xd - 0.03 * k / 13, z, s)
                if loc: pts.append(loc + n * 0.0015)
            if len(pts) > 3: make_obj('door_gap', sweep(pts, (1, 0, 0), 0.006, 0.004, 'DarkTrim'), smooth=False)
        loc, n = S.side(mirror[0], mirror[1], s)
        if not loc: continue
        tip = loc + Vector((0.02, s * 0.12, 0.06))
        make_obj('mirror_stalk', sweep([loc - Vector((0, s * 0.01, 0)), loc + Vector((0.0, s * 0.07, 0.04)), tip], (1, 0, 0), 0.03, 0.012, 'Carbon'), smooth=False)
        part('mirror_cap', bm_sphere(1.0, 'Paint'), loc=tuple(tip + Vector((0, s * 0.04, 0.02))), scale=(0.06, 0.11, 0.05))
        part('mirror_glass', bm_cyl(1.0, 0.004, 'Chrome', 24), loc=tuple(tip + Vector((-0.045, s * 0.04, 0.02))),
             rot=(0, math.pi / 2, 0), scale=(0.042, 0.09, 1))

# ---------------------------------------------------------------- per-car details
def details_modena(S):
    """360-like: covered teardrop headlights, side scoops (cut), quad round taillights, mesh tail, small ducktail."""
    common_details(S, doors=(0.78, -0.50), door_z=0.78, mirror=(0.58, 0.77))
    for s in (1, -1):
        headlight_cluster(S, 1.80, s * 0.58, 0.20, 0.085, yaw=-s * 0.30, dots=0, projs=((0.07, 0), (-0.06, 0)))
    for s in (1, -1):
        for y in (0.50, 0.73):
            round_lamp(S, s * y, 0.74, 0.062)
        exhaust_tip(S, s * 0.13, 0.38, 0.05)
    splitter(1.98, 0.11, 0.30, 0.82)
    diffuser(-2.05, 0.18, 0.36, 1.20, 5, 0.07)
    loc, n = S.down(-2.20, 0.0)
    if loc: part('ducktail_lip', bm_box((0.06, 1.24, 0.02), 'Paint'), smooth=False, loc=tuple(loc + Vector((0, 0, 0.004))), rot=(0, 0.25, 0))
    for k in range(5):   # louvres across the engine glass
        loc, n = S.down(-1.10 - k * 0.15, 0.0)
        if loc: on_surface('engine_slat', (0.03, 0.80, 0.012), 'Paint', loc, n)

def details_spyder918(S):
    """918-like: teardrop canopy, muscular rear fenders, top exhausts, active rear wing."""
    common_details(S, doors=(0.86, -0.48), door_z=0.74, mirror=(0.66, 0.74))
    for s in (1, -1):
        headlight_cluster(S, 1.98, s * 0.63, 0.18, 0.10, yaw=-s * 0.15, dots=4, projs=((0.0, 0.0),))
    for s in (1, -1):   # slim slit taillights high on the tail
        strip_on(S, 'taillight', 'back', [(s * (0.30 + 0.58 * i / 12), 0.80 - 0.04 * (i / 12) ** 2) for i in range(13)],
                 -0.004, 0.022, 0.03, 'LightRear')
    for s in (1, -1):   # top-exit exhausts behind the canopy
        loc, n = S.down(-1.42, s * 0.40)
        if not loc: continue
        part('top_pipe_heat', bm_cyl(0.09, 0.02, 'MetalDark', 32), loc=tuple(loc + n * 0.004), quat=tframe(n))
        q = tframe(Vector((-0.30, 0, 1)))
        part('top_pipe', bm_cyl(0.055, 0.20, 'Exhaust', 32), loc=tuple(loc + Vector((-0.02, 0, 0.06))), quat=q)
        part('top_pipe_in', bm_cyl(0.044, 0.205, 'DarkTrim', 32), loc=tuple(loc + Vector((-0.02, 0, 0.06))), quat=q)
    # active wing: flat element on twin struts above the tail
    aerofoil('wing', -2.05, 1.00, 0.30, (-0.80, -0.4, 0.0, 0.4, 0.80), 6, thick=0.10, camber=0.02)
    for s in (1, -1):
        loc, n = S.down(-2.04, s * 0.42)
        if loc:
            hgt = 0.99 - loc.z
            part('wing_strut', bm_box((0.10, 0.025, hgt + 0.02), 'MetalDark'), smooth=False, loc=(-2.04, s * 0.42, loc.z + hgt / 2))
        part('endplate', bm_box((0.32, 0.010, 0.10), 'Carbon'), smooth=False, loc=(-2.06, s * 0.805, 1.00))
    splitter(2.10, 0.10, 0.30, 0.86)
    diffuser(-2.04, 0.17, 0.44, 1.36, 7, 0.10)
    loc, n = S.back(0.0, 0.42)
    if loc: on_surface('rear_grille', (1.00, 0.10, 0.04), 'Grille', loc, n, inset=0.01)

def details_speedster(S):
    """Speedster-like: open top, low raked windshield, twin humps, round upright headlights, light bar."""
    common_details(S, doors=(0.70, -0.50), door_z=0.80, mirror=(0.46, 0.84))
    for s in (1, -1):
        headlight_cluster(S, 1.90, s * 0.60, 0.135, 0.125, dots=4)
    pts = [(-0.78 + 1.56 * i / 24, 0.80) for i in range(25)]
    strip_on(S, 'taillight_back', 'back', pts, -0.010, 0.060, 0.03, 'DarkTrim')
    strip_on(S, 'taillight', 'back', pts, -0.004, 0.030, 0.03, 'LightRear')
    for s in (1, -1):
        exhaust_tip(S, s * 0.10, 0.37, 0.05)
    louvre(S, -1.98, 0.0, 0.26, 0.66, slats=6, along='x')
    splitter(2.03, 0.12, 0.20, 0.74)
    diffuser(-2.12, 0.19, 0.30, 1.10, 4, 0.05)

def details_sf90(S):
    """SF90-like: cab forward, slim LED front, C taillights, sculpted engine cover, shut-off gurney."""
    common_details(S, doors=(0.90, -0.52), door_z=0.76, mirror=(0.70, 0.76))
    for s in (1, -1):   # slim LED headlights: dark recess + thin emissive blade along the fender front
        pts = [(2.13 - 0.26 * i / 10, s * (0.40 + 0.42 * i / 10)) for i in range(11)]
        strip_on(S, 'headlight_recess', 'down', pts, 0.002, 0.012, 0.065, 'DarkTrim')
        strip_on(S, 'headlight_led', 'down', pts, 0.008, 0.010, 0.018, 'LightFront')
        loc, n = S.down(2.02, s * 0.66)
        if loc: part('headlight_proj', bm_cyl(0.028, 0.02, 'Chrome', 20), loc=tuple(loc + n * 0.004), quat=tframe(n))
    for s in (1, -1):   # C taillights: arc opening toward the car centre, plus inner lamp
        cy, cz, r = s * 0.66, 0.79, 0.085
        pts = [(cy + s * r * math.cos(a), cz + r * math.sin(a))
               for a in [math.radians(-125 + 250 * i / 20) for i in range(21)]]
        strip_on(S, 'taillight_c', 'back', pts, -0.006, 0.03, 0.026, 'LightRear', up=(1, 0, 0))
        round_lamp(S, cy - s * 0.005, cz, 0.026)
    for s in (1, -1):
        exhaust_tip(S, s * 0.10, 0.56, 0.048)
        louvre(S, -1.45, s * 0.36, 0.42, 0.16, slats=4, along='y')
    loc, n = S.down(-2.18, 0.0)
    if loc: part('gurney', bm_box((0.05, 1.40, 0.025), 'Carbon'), smooth=False, loc=tuple(loc + Vector((0, 0, 0.012))))
    splitter(2.12, 0.10, 0.32, 0.90)
    diffuser(-2.10, 0.17, 0.46, 1.40, 7, 0.11)

def details_fxxk(S):
    """FXX K-like: extreme width, slim lights, canards, shark fin, twin-element wing, big diffuser."""
    common_details(S, doors=(0.82, -0.46), door_z=0.72, mirror=(0.62, 0.72), skirt=1.7)
    for s in (1, -1):
        pts = [(2.20 - 0.18 * i / 8, s * (0.50 + 0.32 * i / 8)) for i in range(9)]
        strip_on(S, 'headlight_recess', 'down', pts, 0.002, 0.012, 0.05, 'DarkTrim')
        strip_on(S, 'headlight_led', 'down', pts, 0.008, 0.010, 0.014, 'LightFront')
        for x, z, l in ((2.18, 0.30, 0.22), (2.10, 0.40, 0.18)):     # canards / dive planes
            part('canard', bm_box((l * 0.8, 0.10, 0.012), 'Carbon'), smooth=False, loc=(x, s * (C['HW'](x) - 0.01), z), rot=(0, -0.18, 0))
        louvre(S, C['AX'], s * 0.82, 0.30, 0.20, slats=5, along='x')       # fender-top louvres
        louvre(S, -C['AX'], s * 0.84, 0.32, 0.22, slats=5, along='x')
        strip_on(S, 'taillight', 'back', [(s * (0.52 + 0.34 * i / 8), 0.66) for i in range(9)], -0.004, 0.034, 0.03, 'LightRear')
        exhaust_tip(S, s * 0.22, 0.40, 0.06)
    loc, n = S.back(0.0, 0.62)
    if loc: on_surface('rain_light', (0.12, 0.05, 0.03), 'LightRear', loc, n, inset=0.008)
    splitter(2.14, 0.09, 0.36, 1.00)
    # shark fin from roof to the wing
    top = P((-0.50, 1.10), (-1.20, 1.15), (-1.80, 1.24), (-2.05, 1.29))
    rings = []
    for i in range(16):
        x = -0.50 - 1.55 * i / 15
        hit, _ = S.down(x, 0.0); zb = hit.z - 0.02 if hit else 0.85
        zt = max(zb + 0.02, top(x))
        rings.append([Vector((x, 0.006, zb)), Vector((x, 0.006, zt)), Vector((x, -0.006, zt)), Vector((x, -0.006, zb))])
    bm = loft(rings); set_mat(bm, 'Carbon'); make_obj('shark_fin', bm, smooth=False)
    # twin-element wing on tall endplates
    span = (-0.98, -0.5, 0.0, 0.5, 0.98)
    aerofoil('wing', -2.08, 1.30, 0.46, span, 9, thick=0.12, camber=0.05)
    aerofoil('wing_flap', -2.30, 1.37, 0.22, span, 28, thick=0.10, camber=0.04)
    for s in (1, -1):
        part('endplate', bm_box((0.62, 0.014, 0.32), 'Carbon'), smooth=False, loc=(-2.12, s * 0.99, 1.31))
        loc, n = S.down(-2.02, s * 0.55)          # pylons from the rear deck
        if loc:
            hgt = 1.27 - loc.z
            part('wing_pylon', bm_box((0.16, 0.022, hgt + 0.03), 'Carbon'), smooth=False, loc=(-2.02, s * 0.55, loc.z + hgt / 2), rot=(0, 0.12, 0))
    diffuser(-2.12, 0.18, 0.62, 1.60, 8, 0.16, ang=0.26)

# ---------------------------------------------------------------- speedster extras: windshield + humps
def build_open_top(S):
    # low raked windshield: curved glass panel + frame
    def wpt(u, v):
        xb = 0.66 - 0.16 * u * u; y = u * 0.66 * (1 - 0.10 * v)
        hit, _ = S.down(xb, u * 0.66); zb = (hit.z if hit else 0.88) - 0.02
        xt = 0.42 - 0.12 * u * u; zt = 1.13 - 0.06 * u * u
        return Vector((xb + (xt - xb) * v, y, zb + (zt - zb) * v))
    us = [-1 + 2 * i / 20 for i in range(21)]
    off = Vector((0.006, 0, 0.003))
    rings = [[wpt(u, 0), wpt(u, 1), wpt(u, 1) + off, wpt(u, 0) + off] for u in us]
    bm = loft(rings); set_mat(bm, 'Glass'); make_obj('windshield', bm)
    make_obj('ws_frame_top', sweep([wpt(u, 1) for u in us], (0, 0, 1), 0.03, 0.035, 'Chrome'), smooth=False)
    for u in (-1, 1):
        make_obj('ws_frame_side', sweep([wpt(u, v / 6) for v in range(7)], (0, 1, 0), 0.028, 0.035, 'Chrome'), smooth=False)
    # twin humps behind the seats
    hh = P((-0.52, 0.05), (-0.58, 0.15), (-0.70, 0.205), (-0.92, 0.20), (-1.30, 0.13), (-1.70, 0.04), (-1.86, 0.0))
    bw = P((-0.52, 0.12), (-0.62, 0.20), (-0.85, 0.22), (-1.30, 0.18), (-1.86, 0.08))
    for s in (1, -1):
        rings = []
        for i in range(18):
            x = -0.52 - 1.34 * i / 17; z0 = C['ZT'](x) - 0.03; cy = s * 0.32
            ring = [Vector((x, cy + bw(x) * math.cos(math.pi * j / 15), z0 + max(0.004, hh(x)) * math.sin(math.pi * j / 15) ** 0.8))
                    for j in range(16)]
            ring += [Vector((x, cy - bw(x), z0 - 0.06)), Vector((x, cy + bw(x), z0 - 0.06))]
            rings.append(ring)
        bm = loft(rings); set_mat(bm, 'Paint'); ob = make_obj('hump', bm); subdivide(ob, 1)

# ---------------------------------------------------------------- interior
def seat_shell(hw_fn, bd_fn, length, n):
    """Bucket shell: U section (opens +X, width Y) lofted along +Z with bolsters."""
    rings = []
    for i in range(n):
        t = i / (n - 1); hw, bd, z = hw_fn(t), bd_fn(t), length * t
        out = [(bd, -hw), (0.0, -hw), (-0.05, -hw * 0.7), (-0.06, 0.0), (-0.05, hw * 0.7), (0.0, hw), (bd, hw)]
        inn = [(bd, hw - 0.035), (0.01, hw - 0.04), (-0.02, hw * 0.6), (-0.03, 0.0), (-0.02, -hw * 0.6), (0.01, -hw + 0.04), (bd, -hw + 0.035)]
        rings.append([Vector((px, py, z)) for px, py in out + inn])
    bm = loft(rings); set_mat(bm, 'Seat'); return bm

def build_interior():
    it = C['interior']; dx, dz = it['dx'], it['dz']
    part('tub', bm_box((1.85, 1.36, 0.30), 'Interior'), smooth=False, loc=(-0.10 + dx, 0, 0.42 + dz))
    part('dash', bm_box((0.34, 1.32, 0.16), 'Interior'), smooth=False, loc=(0.56 + dx, 0, 0.84 + dz), rot=(0, -0.25, 0))
    for s in (1, -1):
        y0 = s * 0.33
        back = seat_shell(lambda t: 0.20 - 0.05 * t - 0.03 * bump(t, 0.82, 0.18, 0.12), lambda t: 0.10 * (1 - 0.55 * t), 0.56, 8)
        xform(back, loc=(-0.50 + dx, y0, 0.66 + dz), rot=(0, -0.30, 0))          # shell opens forward (+X), rises along Z
        ob = make_obj('seat_back', back); subdivide(ob, 1)
        base = seat_shell(lambda t: 0.19 - 0.02 * t, lambda t: 0.07 + 0.02 * t, 0.42, 6)
        xform(base, loc=(-0.50 + dx, y0, 0.60 + dz), rot=(0, -math.pi / 2 + 0.10, 0))   # lay down: opens up, runs forward
        ob = make_obj('seat_base', base); subdivide(ob, 1)
        part('seat_stripe', bm_box((0.02, 0.05, 0.40), 'SeatAccent'), smooth=False, loc=(-0.47 + dx, y0, 0.92 + dz), rot=(0, -0.30, 0))
    sw = lathe([(0.17 + 0.016 * math.cos(a), 0.016 * math.sin(a)) for a in [2 * math.pi * k / 8 for k in range(8)]], 32, lambda j: 'Interior')
    part('steering', sw, loc=(0.30 + dx, 0.36, 0.93 + dz), rot=(0, 0, math.pi / 2), )
    if it.get('cage'):   # roll cage (track): main hoop + diagonal
        cx = -0.80 + dx; ch = it.get('cage_h', 1.17) + dz
        for s in (1, -1):
            make_obj('cage', sweep([(cx + 0.02, s * 0.60, 0.55 + dz), (cx, s * 0.55, ch - 0.07), (cx, s * 0.42, ch)], (1, 0, 0), 0.04, 0.04, 'MetalDark'), smooth=False)
        make_obj('cage_top', sweep([(cx, 0.43, ch), (cx, -0.43, ch)], (1, 0, 0), 0.04, 0.04, 'MetalDark'), smooth=False)
        make_obj('cage_diag', sweep([(cx, 0.52, ch - 0.05), (cx, -0.58, 0.58 + dz)], (1, 0, 0), 0.04, 0.04, 'MetalDark'), smooth=False)

# ---------------------------------------------------------------- wheels
def build_wheel(name, hub, axle):
    k = C['TIRE_R'] / 0.35
    w = C['TIRE_W'][axle]; hw = w / 2; rr = 0.258 * k
    # tire: sidewall bulge + 3 tread grooves (slicks: none)
    prof = [(rr, -hw + 0.012), (0.30 * k, -hw), (0.335 * k, -hw + 0.008), (0.349 * k, -hw + 0.03)]
    if not C.get('slick'):
        for g in (-1, 0, 1):
            a = g * w * 0.22
            prof += [(0.35 * k, a - 0.014), (0.342 * k, a - 0.008), (0.342 * k, a + 0.008), (0.35 * k, a + 0.014)]
    else:
        prof += [(0.35 * k, -hw * 0.6), (0.35 * k, 0.0), (0.35 * k, hw * 0.6)]
    prof += [(0.349 * k, hw - 0.03), (0.335 * k, hw - 0.008), (0.30 * k, hw), (rr, hw - 0.012)]
    prof = prof[::-1]
    bm = lathe(prof, 72, lambda j: 'Tire')
    # rim barrel (dark inside) + polished lip
    barrel = lathe([(rr - 0.005, hw - 0.012), (rr - 0.02, hw - 0.012), (rr - 0.02, -hw + 0.02), (rr - 0.005, -hw + 0.02)][::-1], 64, lambda j: 'RimDark')
    lip = lathe([(rr + 0.004 + 0.008 * math.cos(a), hw - 0.016 + 0.008 * math.sin(a)) for a in [2 * math.pi * k2 / 8 for k2 in range(8)]], 64, lambda j: 'Rim')
    parts = [barrel, lip]
    # spokes: (count, length, axial, tangential, radius, angle offset, dish)
    for cnt, ln, ta, tw, rc, aoff, dish in C['spokes']:
        for i in range(cnt):
            ang = 2 * math.pi * i / cnt + aoff
            sp = bm_box((ln * k, ta, tw * k), 'Rim')
            M = Matrix.Rotation(-ang, 4, 'Y') @ Matrix.Translation((rc * k, hw - 0.045, 0)) @ Matrix.Rotation(dish, 4, 'Z')
            bmesh.ops.transform(sp, matrix=M, verts=sp.verts); parts.append(sp)
    hubb = bm_cyl(0.07 * k, 0.05, 'Rim', 32); xform(hubb, loc=(0, hw - 0.05, 0), rot=(math.pi / 2, 0, 0)); parts.append(hubb)
    nut = bm_cyl(0.034 * k, 0.03, 'Accent', 6); xform(nut, loc=(0, hw - 0.02, 0), rot=(math.pi / 2, 0, 0)); parts.append(nut)
    disc = bm_cyl(0.19 * k, 0.032, 'Brake', 48); xform(disc, loc=(0, -0.01, 0), rot=(math.pi / 2, 0, 0)); parts.append(disc)
    hat = bm_cyl(0.09 * k, 0.06, 'MetalDark', 32); xform(hat, loc=(0, 0.02, 0), rot=(math.pi / 2, 0, 0)); parts.append(hat)
    for p in parts:
        me = bpy.data.meshes.new('t'); p.to_mesh(me); p.free(); bm.from_mesh(me); bpy.data.meshes.remove(me)
    if hub[1] < 0:  # right side: mirror geometry so outer face is -Y (keep node rotation identity)
        bmesh.ops.scale(bm, vec=(1, -1, 1), verts=bm.verts); bmesh.ops.reverse_faces(bm, faces=bm.faces)
    ob = make_obj(name, bm); ob.location = hub
    # static caliper (not part of spinning wheel node)
    cal = bm_box((0.07, 0.075, 0.17 * k), 'Caliper')
    part('caliper', cal, loc=(hub[0] - 0.12 * k, hub[1] - (0.01 if hub[1] > 0 else -0.01), hub[2] + 0.115 * k),
         rot=(0, math.radians(-40), 0))
    return ob

# ---------------------------------------------------------------- car specs
GLASS_GT3 = dict(c0=0.86, c1=-2.06, h=(0.36, 0.9), dlo=(-1.02, 0.64), qp=(-0.64, -0.56), ws=0.16, ws_rel=0.70,
                 rear=(-1.72, -0.92), rear_rel=0.62)
EU_STD = P((-2.4, 3.7), (-1.5, 3.4), (-0.6, 2.6), (2.3, 2.6))          # upper squareness: flat rear deck
CLO_STD = P((-2.4, 0.58), (-1.6, 0.56), (-0.5, 0.25), (2.3, 0.25))     # haunch crease start (sharper at rear)
NOQP = (9.0, 9.0)

SPECS = {
    'gt3rs': dict(   # L4.57 W1.90 H1.32 WB2.46 — rear-engine fastback, swan-neck wing
        L=4.57, W=1.90, H=1.32, WB=2.46, XF=2.235, XR=-2.335, X0=-2.36, X1=2.26, TIRE_R=0.35, TIRE_W={'F': 0.265, 'R': 0.315},
        HW=P((-2.36, 0.80), (-2.335, 0.85), (-2.25, 0.897), (-2.0, 0.925), (-1.6, 0.945), (-1.23, 0.95), (-0.75, 0.92), (-0.3, 0.887),
             (0.3, 0.887), (0.8, 0.90), (1.23, 0.915), (1.7, 0.89), (2.0, 0.845), (2.15, 0.77), (2.235, 0.62), (2.26, 0.50)),
        ZB=P((-2.36, 0.31), (-2.2, 0.24), (-1.9, 0.16), (-1.5, 0.135), (1.7, 0.13), (2.1, 0.15), (2.26, 0.22)),
        ZS=P((-2.36, 0.50), (-2.0, 0.585), (-1.23, 0.625), (-0.3, 0.585), (0.5, 0.565), (1.23, 0.55), (2.0, 0.46), (2.26, 0.34)),
        ZT=P((-2.36, 0.80), (-2.32, 0.905), (-2.22, 0.965), (-2.05, 0.94), (-1.5, 0.95), (-0.5, 0.95), (0.6, 0.905), (1.0, 0.85),
             (1.4, 0.78), (1.8, 0.69), (2.1, 0.585), (2.26, 0.44)),
        RISE=lambda x: 0.10 * bump(x, 1.23, 1.1, 0.75) + 0.07 * bump(x, -1.23, 0.9, 0.85), EU=EU_STD, CLO=CLO_STD,
        RT=P((0.86, 0.82), (0.6, 1.02), (0.3, 1.20), (0.0, 1.29), (-0.25, 1.32), (-0.55, 1.305), (-0.9, 1.225), (-1.3, 1.105),
             (-1.7, 0.995), (-2.06, 0.905)),
        CHB=P((0.86, 0.56), (0.5, 0.69), (0.0, 0.725), (-0.6, 0.715), (-1.2, 0.665), (-1.7, 0.565), (-2.06, 0.44)),
        CRATIO=P((0.86, 0.80), (0.3, 0.73), (-0.6, 0.72), (-1.2, 0.80), (-2.06, 0.88)), CZB=0.70,
        cabin_xs=[0.86, 0.80, 0.70, 0.58, 0.46, 0.34, 0.22, 0.10, -0.03, -0.17, -0.31, -0.45, -0.56, -0.64,
                  -0.76, -0.90, -1.05, -1.20, -1.35, -1.50, -1.65, -1.80, -1.94, -2.06],
        glass=GLASS_GT3, paint=(0.02, 0.16, 0.62), rim=(0.06, 0.06, 0.065), caliper=(0.85, 0.55, 0.02),
        spokes=[(10, 0.20, 0.03, 0.036, 0.145, 0.0, -0.12)], interior=dict(dx=0.0, dz=0.0, cage=True),
        details=details_gt3,
        shots={'34': ((5.6, 4.1, 1.55), (0.05, 0, 0.55), 45), 'rear': ((-5.7, 3.4, 1.75), (-0.1, 0, 0.6), 45),
               'side': ((0.0, 9.4, 0.72), (0.0, 0, 0.62), 50)},
    ),
    'modena': dict(  # L4.48 W1.92 H1.24 WB2.60 — mid-engine wedge, cabin forward, side scoops, quad round lamps
        L=4.48, W=1.92, H=1.24, WB=2.60, XF=2.25, XR=-2.23, X0=-2.255, X1=2.275, TIRE_R=0.335, TIRE_W={'F': 0.245, 'R': 0.295},
        HW=P((-2.255, 0.78), (-2.23, 0.84), (-2.1, 0.91), (-1.8, 0.945), (-1.30, 0.96), (-0.85, 0.93), (-0.4, 0.89), (0.3, 0.89),
             (0.8, 0.905), (1.30, 0.92), (1.75, 0.88), (2.05, 0.80), (2.2, 0.68), (2.275, 0.50)),
        ZB=P((-2.255, 0.32), (-2.1, 0.24), (-1.8, 0.15), (-1.4, 0.125), (1.7, 0.12), (2.1, 0.14), (2.275, 0.20)),
        ZS=P((-2.255, 0.52), (-1.9, 0.60), (-1.3, 0.62), (-0.4, 0.57), (0.5, 0.55), (1.3, 0.53), (2.0, 0.44), (2.275, 0.32)),
        ZT=P((-2.255, 0.80), (-2.22, 0.91), (-2.12, 0.955), (-1.8, 0.97), (-1.1, 0.97), (-0.4, 0.95), (0.4, 0.86), (0.9, 0.80),
             (1.3, 0.74), (1.7, 0.64), (2.0, 0.53), (2.275, 0.38)),
        RISE=lambda x: 0.09 * bump(x, 1.30, 1.0, 0.75) + 0.09 * bump(x, -1.30, 0.85, 0.85), EU=EU_STD, CLO=CLO_STD,
        RT=P((0.95, 0.80), (0.7, 0.98), (0.4, 1.13), (0.1, 1.215), (-0.2, 1.24), (-0.5, 1.225), (-0.75, 1.17), (-1.0, 1.08),
             (-1.4, 1.015), (-1.95, 0.97)),
        CHB=P((0.95, 0.56), (0.5, 0.70), (0.0, 0.73), (-0.6, 0.72), (-1.2, 0.70), (-1.7, 0.64), (-1.95, 0.55)),
        CRATIO=P((0.95, 0.78), (0.3, 0.72), (-0.6, 0.70), (-1.0, 0.80), (-1.95, 0.92)), CZB=0.68,
        glass=dict(c0=0.95, c1=-1.95, h=(0.36, 0.9), dlo=(-0.80, 0.62), qp=NOQP, ws=0.14, ws_rel=0.70,
                   rear=(-1.78, -0.98), rear_rel=0.60),
        cuts=[('side', -0.84, 0.55, (0.46, 0.20, 0.07, 1), 'Grille', -0.12), ('side', -0.84, 0.55, (0.46, 0.20, 0.07, -1), 'Grille', -0.12),
              ('front', 0.50, 0.30, (0.36, 0.15, 0.06), 'Grille'), ('front', -0.50, 0.30, (0.36, 0.15, 0.06), 'Grille'),
              ('front', 0.0, 0.27, (0.34, 0.07, 0.04), 'Grille'), ('back', 0.0, 0.52, (1.10, 0.14, 0.04), 'Grille')],
        paint=srgb(0xc40f14), rim=(0.55, 0.55, 0.57), caliper=(0.85, 0.55, 0.02),
        spokes=[(5, 0.20, 0.03, 0.03, 0.145, 0.10, -0.10), (5, 0.20, 0.03, 0.03, 0.145, -0.10, -0.10)],
        interior=dict(dx=0.12, dz=-0.05), details=details_modena,
    ),
    'spyder918': dict(  # L4.64 W1.94 H1.17 WB2.73 — teardrop canopy, muscular rear fenders, top exhausts
        L=4.64, W=1.94, H=1.17, WB=2.73, XF=2.365, XR=-2.275, X0=-2.30, X1=2.39, TIRE_R=0.35, TIRE_W={'F': 0.265, 'R': 0.325},
        HW=P((-2.30, 0.78), (-2.275, 0.86), (-2.15, 0.93), (-1.8, 0.965), (-1.365, 0.97), (-0.9, 0.925), (-0.4, 0.875), (0.3, 0.875),
             (0.85, 0.91), (1.365, 0.93), (1.85, 0.90), (2.15, 0.82), (2.32, 0.66), (2.39, 0.48)),
        ZB=P((-2.30, 0.30), (-2.15, 0.22), (-1.85, 0.14), (-1.5, 0.115), (1.8, 0.11), (2.2, 0.13), (2.39, 0.19)),
        ZS=P((-2.30, 0.50), (-1.9, 0.58), (-1.365, 0.60), (-0.4, 0.55), (0.5, 0.53), (1.365, 0.50), (2.0, 0.42), (2.39, 0.30)),
        ZT=P((-2.30, 0.76), (-2.26, 0.86), (-2.15, 0.90), (-1.8, 0.90), (-1.2, 0.88), (-0.5, 0.86), (0.4, 0.80), (0.9, 0.74),
             (1.365, 0.68), (1.8, 0.60), (2.1, 0.50), (2.39, 0.36)),
        RISE=lambda x: 0.12 * bump(x, 1.365, 1.0, 0.75) + 0.14 * bump(x, -1.365, 0.95, 0.9), EU=EU_STD, CLO=CLO_STD,
        RT=P((1.05, 0.76), (0.8, 0.92), (0.5, 1.06), (0.2, 1.15), (-0.15, 1.17), (-0.45, 1.155), (-0.8, 1.08), (-1.2, 0.99),
             (-1.6, 0.93), (-1.95, 0.90)),
        CHB=P((1.05, 0.56), (0.6, 0.66), (0.0, 0.68), (-0.5, 0.64), (-0.9, 0.52), (-1.3, 0.36), (-1.65, 0.22), (-1.95, 0.12)),
        CRATIO=P((1.05, 0.78), (0.3, 0.70), (-0.5, 0.66), (-1.2, 0.60), (-1.95, 0.60)), CZB=0.66,
        glass=dict(c0=1.05, c1=-1.95, h=(0.36, 0.9), dlo=(-0.62, 0.66), qp=NOQP, ws=0.16, ws_rel=0.70,
                   rear=(-1.15, -0.62), rear_rel=0.50),
        cuts=[('front', 0.0, 0.26, (0.70, 0.09, 0.05), 'Grille'), ('front', 0.62, 0.28, (0.26, 0.14, 0.06), 'Grille'),
              ('front', -0.62, 0.28, (0.26, 0.14, 0.06), 'Grille'), ('down', 1.72, 0.24, (0.22, 0.10, 0.03), 'Grille'),
              ('down', 1.72, -0.24, (0.22, 0.10, 0.03), 'Grille'),
              ('side', -0.95, 0.60, (0.22, 0.08, 0.05, 1), 'Grille'), ('side', -0.95, 0.60, (0.22, 0.08, 0.05, -1), 'Grille')],
        paint=srgb(0xaeb4ba), rim=(0.05, 0.05, 0.055), caliper=(0.75, 0.85, 0.05),
        spokes=[(14, 0.19, 0.03, 0.018, 0.15, 0.0, -0.40)], interior=dict(dx=0.14, dz=-0.08), details=details_spyder918,
    ),
    'speedster': dict(  # L4.56 W1.85 H1.25 WB2.45 — open top, low windshield, twin humps, wide hips
        L=4.56, W=1.85, H=1.25, WB=2.45, XF=2.23, XR=-2.33, X0=-2.355, X1=2.255, TIRE_R=0.345, TIRE_W={'F': 0.245, 'R': 0.305},
        HW=P((-2.355, 0.78), (-2.33, 0.83), (-2.25, 0.875), (-2.0, 0.905), (-1.6, 0.92), (-1.225, 0.925), (-0.75, 0.895), (-0.3, 0.862),
             (0.3, 0.862), (0.8, 0.875), (1.225, 0.89), (1.7, 0.865), (2.0, 0.82), (2.15, 0.75), (2.23, 0.60), (2.255, 0.48)),
        ZB=P((-2.355, 0.31), (-2.2, 0.24), (-1.9, 0.16), (-1.5, 0.135), (1.7, 0.13), (2.1, 0.15), (2.255, 0.22)),
        ZS=P((-2.355, 0.50), (-2.0, 0.58), (-1.225, 0.615), (-0.3, 0.58), (0.5, 0.56), (1.225, 0.55), (2.0, 0.46), (2.255, 0.34)),
        ZT=P((-2.355, 0.76), (-2.31, 0.85), (-2.21, 0.89), (-2.0, 0.905), (-1.5, 0.915), (-0.6, 0.905), (0.6, 0.88), (1.0, 0.84),
             (1.4, 0.78), (1.8, 0.69), (2.1, 0.585), (2.255, 0.44)),
        RISE=lambda x: 0.12 * bump(x, 1.225, 1.05, 0.75) + 0.08 * bump(x, -1.225, 0.9, 0.85), EU=EU_STD, CLO=CLO_STD,
        open_top=True,
        cuts=[('cockpit', (-0.07, 0.62), (0.59, 0.46), None, 'Interior'),
              ('front', 0.0, 0.30, (0.50, 0.11, 0.05), 'Grille'), ('front', 0.58, 0.30, (0.22, 0.11, 0.05), 'Grille'),
              ('front', -0.58, 0.30, (0.22, 0.11, 0.05), 'Grille')],
        paint=srgb(0x14418f), rim=(0.6, 0.6, 0.62), caliper=(0.75, 0.04, 0.03), seat=(0.25, 0.10, 0.04),
        spokes=[(5, 0.20, 0.03, 0.075, 0.14, 0.0, 0.0)], interior=dict(dx=0.05, dz=-0.06), details=details_speedster,
    ),
    'sf90': dict(  # L4.71 W1.97 H1.19 WB2.65 — cab forward, C taillights, slim LED front, sculpted engine cover
        L=4.71, W=1.97, H=1.19, WB=2.65, XF=2.375, XR=-2.335, X0=-2.36, X1=2.40, TIRE_R=0.35, TIRE_W={'F': 0.255, 'R': 0.315},
        HW=P((-2.36, 0.80), (-2.335, 0.88), (-2.2, 0.95), (-1.9, 0.98), (-1.325, 0.985), (-0.85, 0.95), (-0.35, 0.91), (0.35, 0.91),
             (0.85, 0.935), (1.325, 0.95), (1.8, 0.92), (2.15, 0.84), (2.33, 0.68), (2.40, 0.50)),
        ZB=P((-2.36, 0.30), (-2.2, 0.22), (-1.9, 0.14), (-1.5, 0.115), (1.8, 0.11), (2.2, 0.13), (2.40, 0.19)),
        ZS=P((-2.36, 0.52), (-1.9, 0.60), (-1.325, 0.62), (-0.4, 0.56), (0.5, 0.54), (1.325, 0.52), (2.0, 0.43), (2.40, 0.30)),
        ZT=P((-2.36, 0.80), (-2.32, 0.90), (-2.2, 0.95), (-1.8, 0.96), (-1.2, 0.955), (-0.5, 0.93), (0.4, 0.84), (1.0, 0.76),
             (1.4, 0.70), (1.8, 0.61), (2.15, 0.50), (2.40, 0.36)),
        RISE=lambda x: 0.10 * bump(x, 1.325, 1.0, 0.75) + 0.11 * bump(x, -1.325, 0.9, 0.9), EU=EU_STD, CLO=CLO_STD,
        RT=P((1.10, 0.76), (0.85, 0.92), (0.55, 1.07), (0.25, 1.16), (-0.05, 1.19), (-0.35, 1.18), (-0.65, 1.13), (-0.95, 1.06),
             (-1.4, 1.00), (-1.9, 0.975), (-2.15, 0.96)),
        CHB=P((1.10, 0.58), (0.6, 0.71), (0.0, 0.74), (-0.6, 0.72), (-1.1, 0.68), (-1.6, 0.62), (-2.15, 0.50)),
        CRATIO=P((1.10, 0.78), (0.3, 0.72), (-0.6, 0.70), (-1.0, 0.78), (-2.15, 0.90)), CZB=0.68,
        glass=dict(c0=1.10, c1=-2.15, h=(0.36, 0.9), dlo=(-0.72, 0.70), qp=NOQP, ws=0.18, ws_rel=0.70,
                   rear=(-1.05, -0.70), rear_rel=0.55),
        cuts=[('front', 0.0, 0.26, (1.05, 0.11, 0.06), 'Grille'), ('front', 0.72, 0.28, (0.24, 0.14, 0.06), 'Grille'),
              ('front', -0.72, 0.28, (0.24, 0.14, 0.06), 'Grille'),
              ('side', -0.80, 0.56, (0.40, 0.18, 0.07, 1), 'Grille', -0.10), ('side', -0.80, 0.56, (0.40, 0.18, 0.07, -1), 'Grille', -0.10),
              ('back', 0.0, 0.42, (1.20, 0.14, 0.04), 'Grille')],
        paint=srgb(0xd81a08), rim=(0.04, 0.04, 0.045), caliper=(0.85, 0.55, 0.02),
        spokes=[(5, 0.11, 0.03, 0.05, 0.10, 0.0, -0.08), (5, 0.12, 0.03, 0.028, 0.20, 0.13, -0.12), (5, 0.12, 0.03, 0.028, 0.20, -0.13, -0.12)],
        interior=dict(dx=0.16, dz=-0.06), details=details_sf90,
    ),
    'fxxk': dict(  # L4.72 W2.05 H1.11 WB2.65 — extreme width, huge wing, shark fin, diffuser, slicks
        L=4.72, W=2.05, H=1.11, WB=2.65, XF=2.43, XR=-2.29, X0=-2.315, X1=2.455, TIRE_R=0.355, TIRE_W={'F': 0.305, 'R': 0.345},
        HW=P((-2.315, 0.84), (-2.29, 0.92), (-2.15, 1.00), (-1.8, 1.02), (-1.325, 1.025), (-0.85, 0.97), (-0.35, 0.90), (0.35, 0.90),
             (0.85, 0.97), (1.325, 1.00), (1.8, 0.96), (2.15, 0.86), (2.38, 0.66), (2.455, 0.46)),
        ZB=P((-2.315, 0.30), (-2.15, 0.22), (-1.85, 0.12), (-1.5, 0.10), (1.8, 0.095), (2.25, 0.11), (2.455, 0.16)),
        ZS=P((-2.315, 0.48), (-1.9, 0.56), (-1.325, 0.58), (-0.4, 0.52), (0.5, 0.50), (1.325, 0.48), (2.0, 0.40), (2.455, 0.27)),
        ZT=P((-2.315, 0.72), (-2.27, 0.82), (-2.15, 0.86), (-1.8, 0.87), (-1.2, 0.87), (-0.5, 0.85), (0.4, 0.78), (0.9, 0.72),
             (1.325, 0.66), (1.8, 0.57), (2.15, 0.46), (2.455, 0.32)),
        RISE=lambda x: 0.15 * bump(x, 1.325, 1.05, 0.8) + 0.15 * bump(x, -1.325, 0.95, 0.9), EU=EU_STD, CLO=CLO_STD,
        RT=P((1.0, 0.72), (0.75, 0.88), (0.45, 1.02), (0.15, 1.09), (-0.15, 1.11), (-0.45, 1.095), (-0.8, 1.03), (-1.2, 0.95),
             (-1.6, 0.90), (-1.95, 0.875)),
        CHB=P((1.0, 0.52), (0.55, 0.62), (0.0, 0.64), (-0.5, 0.61), (-1.0, 0.52), (-1.5, 0.40), (-1.95, 0.28)),
        CRATIO=P((1.0, 0.76), (0.3, 0.70), (-0.5, 0.66), (-1.2, 0.68), (-1.95, 0.70)), CZB=0.64,
        glass=dict(c0=1.0, c1=-1.95, h=(0.36, 0.9), dlo=(-0.58, 0.60), qp=NOQP, ws=0.12, ws_rel=0.70, rear=None, rear_rel=0),
        cuts=[('front', 0.40, 0.25, (0.46, 0.17, 0.08), 'Grille'), ('front', -0.40, 0.25, (0.46, 0.17, 0.08), 'Grille'),
              ('front', 0.0, 0.21, (0.18, 0.08, 0.05), 'Grille'), ('back', 0.0, 0.48, (1.50, 0.24, 0.06), 'Grille'),
              ('side', -0.85, 0.52, (0.36, 0.16, 0.07, 1), 'Grille', -0.10), ('side', -0.85, 0.52, (0.36, 0.16, 0.07, -1), 'Grille', -0.10)],
        paint=srgb(0xc40f14), rim=(0.05, 0.05, 0.055), caliper=(0.85, 0.55, 0.02), slick=True,
        spokes=[(5, 0.20, 0.035, 0.05, 0.145, 0.0, -0.10)], interior=dict(dx=0.12, dz=-0.10, cage=True, cage_h=1.12),
        details=details_fxxk,
    ),
}
DEFAULT_SHOTS = {'34': ((5.6, 4.1, 1.55), (0.05, 0, 0.55), 45), 'rear': ((-5.7, 3.4, 1.75), (-0.1, 0, 0.6), 45)}

# ---------------------------------------------------------------- assemble / export
def join_static(wheels):
    statics = [o for o in COLL.objects if o.type == 'MESH' and o not in wheels]
    with bpy.context.temp_override(active_object=statics[0], selected_editable_objects=statics,
                                   selected_objects=statics, object=statics[0]):
        bpy.ops.object.join()
    body = statics[0]; body.name = 'Car_Body'; body.data.name = 'Car_Body'
    return body

def tri_count(obs):
    n = 0
    for o in obs:
        o.data.calc_loop_triangles(); n += len(o.data.loop_triangles)
    return n

def export(objs, name, path):
    root = bpy.data.objects.new(name + '_root', None); COLL.objects.link(root)
    for o in objs: o.parent = root
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs + [root]: o.select_set(True)
    bpy.context.view_layer.objects.active = root
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True,
                              export_apply=True, export_yup=True,
                              export_draco_mesh_compression_enable=True,
                              export_draco_mesh_compression_level=6,
                              export_draco_position_quantization=14,
                              export_draco_normal_quantization=10)

# ---------------------------------------------------------------- render
def look(cam, target):
    d = Vector(target) - cam.location
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()

def area(name, loc, target, size, energy, sx=None):
    ld = bpy.data.lights.new(name, 'AREA'); ld.energy = energy; ld.shape = 'RECTANGLE'
    ld.size = size; ld.size_y = sx or size
    ob = bpy.data.objects.new(name, ld); scene.collection.objects.link(ob); ob.location = loc; look(ob, target)

def setup_stage(res=(960, 540), spread=1.0):
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'; scene.cycles.samples = 64; scene.cycles.blur_glossy = 1.0; scene.cycles.sample_clamp_indirect = 4.0; scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = False  # this Blender build has no OIDN
    scene.cycles.max_bounces = 6; scene.cycles.transmission_bounces = 4
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    try: scene.view_settings.view_transform = 'AgX'; scene.view_settings.look = 'AgX - Punchy'
    except Exception: pass
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    sky = world.node_tree.nodes.new('ShaderNodeTexSky'); sky.sky_type = 'NISHITA'
    sky.sun_elevation = math.radians(28); sky.sun_rotation = math.radians(140); sky.sun_intensity = 0.25
    world.node_tree.links.new(sky.outputs['Color'], bg.inputs['Color']); bg.inputs['Strength'].default_value = 0.18
    fm, fb = principled('Floor', (0.11, 0.11, 0.115), 0.42)
    bmf = bmesh.new(); bmesh.ops.create_grid(bmf, x_segments=1, y_segments=1, size=30 * spread)
    me = bpy.data.meshes.new('floor'); bmf.to_mesh(me); bmf.free(); me.materials.append(fm)
    fl = bpy.data.objects.new('floor', me); scene.collection.objects.link(fl)
    k = spread
    area('key', (0.6, 1.0, 5.0 * min(k, 1.6)), (0, 0, 0.5), 5.5 * k, 1400 * k * k, 2.6 * k)
    area('fill', (3.5 * k, 5.5 * k, 2.2), (0, 0, 0.6), 3.0 * k, 500 * k * k)
    area('rim', (-5.5 * k, -3.5 * k, 2.6), (0, 0, 0.7), 3.0 * k, 700 * k * k)
    area('front', (6.0 * k, -2.5 * k, 1.8), (0, 0, 0.6), 2.5 * k, 350 * k * k)
    cd = bpy.data.cameras.new('cam'); cam = bpy.data.objects.new('cam', cd); scene.collection.objects.link(cam)
    scene.camera = cam
    return cam

def shoot(cam, name, loc, tgt, lens):
    cam.location = loc; cam.data.lens = lens; look(cam, tgt)
    scene.render.filepath = os.path.join(OUT_REN, name + '.png')
    bpy.ops.render.render(write_still=True)
    print('[v3] rendered', scene.render.filepath)

# ---------------------------------------------------------------- main
def reset(name):
    global scene, COLL
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()
    scene = bpy.context.scene
    COLL = bpy.data.collections.new('car_' + name); scene.collection.children.link(COLL)

def build_car(name, dry=False, render=True):
    global C
    C = dict(SPECS[name]); C['AX'] = C['WB'] / 2
    reset(name)
    build_materials()
    body = build_body()
    if C.get('open_top'):
        S = Surf([body]); build_open_top(S)
        S = Surf([o for o in COLL.objects if o.name.startswith(('body', 'hump'))])
    else:
        cabin = build_cabin()
        S = Surf([body, cabin])
    C['details'](S)
    build_interior()
    wheels = []
    for nm, ax, s, axle in (('Wheel_FL', C['AX'], 1, 'F'), ('Wheel_FR', C['AX'], -1, 'F'),
                            ('Wheel_RL', -C['AX'], 1, 'R'), ('Wheel_RR', -C['AX'], -1, 'R')):
        hub_y = s * (C['HW'](ax) - C['TIRE_W'][axle] / 2 - 0.012)
        wheels.append(build_wheel(nm, (ax, hub_y, C['TIRE_R']), axle))
    car = join_static(wheels)
    objs = [car] + wheels
    tris = tri_count(objs)
    lo = Vector((1e9,) * 3); hi = Vector((-1e9,) * 3)
    for o in objs:
        for v in o.data.vertices:
            p = o.matrix_world @ v.co; lo = Vector(map(min, lo, p)); hi = Vector(map(max, hi, p))
    dims = [round(v, 3) for v in (hi - lo)]
    print(f'[v3] {name} tris={tris} bbox LxWxH={dims} spec={C["L"]}x{C["W"]}x{C["H"]}')
    if dry: return
    out = os.path.join(ROOT, 'public', 'models', f'car_{name}.glb')
    export(objs, name, out)
    size = os.path.getsize(out)
    print(f'[v3] {name} glb_bytes={size}')
    rep = json.load(open(REPORT)) if os.path.exists(REPORT) else {}
    rep[name] = {'tris': tris, 'glb_bytes': size, 'bbox_lwh': dims}
    rep = {k: rep[k] for k in ORDER if k in rep}
    with open(REPORT, 'w') as f: json.dump(rep, f, indent=2)
    if render:
        cam = setup_stage()
        for shot, (loc, tgt, lens) in C.get('shots', DEFAULT_SHOTS).items():
            shoot(cam, f'{name}_{shot}', loc, tgt, lens)

def lineup():
    reset('lineup')
    cam = setup_stage(res=(1600, 640), spread=2.2)
    for i, nm in enumerate(ORDER):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, 'public', 'models', f'car_{nm}.glb'))
        roots = [o for o in bpy.data.objects if o not in before and o.parent is None]
        for r in roots:
            r.location = (0.0, (2.5 - i) * 2.55, 0.0); r.rotation_mode = 'XYZ'; r.rotation_euler = (0, 0, 0.55)
    shoot(cam, 'lineup', (13.5, 0.0, 3.0), (0.0, 0.0, 0.45), 34)

def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if '--lineup' in argv:
        lineup(); return
    name = argv[argv.index('--car') + 1] if '--car' in argv else 'gt3rs'
    build_car(name, dry='--dry' in argv, render='--norender' not in argv)

main()
