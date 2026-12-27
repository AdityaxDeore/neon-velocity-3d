"""Neon Velocity v3 — GT3 RS-like car, proper proportions (PLAN_V3.md GT3 spec).

Run:  blender -b --python blender/build_cars_v3.py
Out:  public/models/car_gt3rs.glb (Draco), docs/renders/gt3rs_{34,rear,side}.png

Axes (Blender): +X forward, +Y left, +Z up, ground z=0. Axle midpoint at x=0.
Spec: L4.57 W1.90 H1.32 WB2.46. Runtime contract (src/cars.ts): material names
(Paint, Glass, Carbon, ...) and wheel nodes Wheel_FL/FR/RL/RR with hub origins
and identity rotation.
"""
import bpy, bmesh, math, os, bisect, json

# Blender 4.0 distro build ships without Draco; reuse the lib from the local 4.2 download if present
_DRACO = os.path.expanduser('~/workspace/.blender-dl/blender-4.2.9-linux-x64/4.2/python/lib/python3.11/site-packages')
if 'BLENDER_EXTERN_DRACO_LIBRARY_PATH' not in os.environ and os.path.exists(os.path.join(_DRACO, 'libextern_draco.so')):
    os.environ['BLENDER_EXTERN_DRACO_LIBRARY_PATH'] = os.path.join(_DRACO, 'libextern_draco.so')
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OUT_GLB = os.path.join(ROOT, 'public', 'models', 'car_gt3rs.glb')
OUT_REN = os.path.join(ROOT, 'docs', 'renders')
os.makedirs(OUT_REN, exist_ok=True)

L, W, H, WB = 4.57, 1.90, 1.32, 2.46
XF, XR = 2.235, -2.335            # nose / tail (front overhang 1.005, rear 1.105)
AX = WB / 2                        # axles at +-1.23
TIRE_R = 0.35
TIRE_W = {'F': 0.265, 'R': 0.315}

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

def sgn(v): return 1.0 if v >= 0 else -1.0
def sstep(a, b, v):
    t = min(1.0, max(0.0, (v - a) / (b - a))); return t * t * (3 - 2 * t)
def bump(x, c, wf, wr):
    t = (x - c) / (wf if x > c else wr)
    return math.cos(t * math.pi / 2) ** 2 if abs(t) < 1 else 0.0

# ---------------------------------------------------------------- scene reset + materials
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
COLL = bpy.data.collections.new('car_gt3rs'); scene.collection.children.link(COLL)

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
    m, b = principled('Paint', (0.02, 0.16, 0.62), 0.28, 0.6, 1.0)          # shark-blue metallic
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
    m, b = principled('Tire', (0.018, 0.018, 0.019), 0.85)
    principled('Rim', (0.06, 0.06, 0.065), 0.25, 1.0)                          # satin gunmetal
    principled('RimDark', (0.02, 0.02, 0.022), 0.5, 0.8)
    principled('Brake', (0.35, 0.34, 0.33), 0.45, 1.0)
    principled('Caliper', (0.85, 0.55, 0.02), 0.35, 0.0, 0.8)                  # yellow ceramic calipers
    principled('Chrome', (0.9, 0.9, 0.92), 0.05, 1.0)
    principled('Exhaust', (0.55, 0.45, 0.38), 0.3, 1.0)
    principled('LightFront', (0.9, 0.95, 1.0), 0.1, emit=(0.85, 0.92, 1.0), emit_s=6.0)
    principled('LightRear', (0.6, 0.0, 0.0), 0.2, emit=(1.0, 0.02, 0.01), emit_s=4.0)
    principled('LensClear', (0.9, 0.9, 0.9), 0.0, trans=1.0, alpha=0.25)
    principled('Interior', (0.025, 0.025, 0.027), 0.7)
    principled('Seat', (0.03, 0.03, 0.032), 0.8)
    principled('SeatAccent', (0.7, 0.4, 0.02), 0.6)
    principled('MetalDark', (0.08, 0.08, 0.085), 0.4, 1.0)
    principled('Accent', (0.85, 0.55, 0.02), 0.35, 0.0, 0.8)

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

# ---------------------------------------------------------------- body profiles (metres)
HW = pchip([(-2.36, 0.80), (-2.335, 0.85), (-2.25, 0.897), (-2.0, 0.925), (-1.6, 0.945), (-1.23, 0.95),
            (-0.75, 0.92), (-0.3, 0.887), (0.3, 0.887), (0.8, 0.90), (1.23, 0.915), (1.7, 0.89),
            (2.0, 0.845), (2.15, 0.77), (2.235, 0.62), (2.26, 0.50)])
ZB = pchip([(-2.36, 0.31), (-2.2, 0.24), (-1.9, 0.16), (-1.5, 0.135), (1.7, 0.13), (2.1, 0.15), (2.26, 0.22)])
ZS = pchip([(-2.36, 0.50), (-2.0, 0.585), (-1.23, 0.625), (-0.3, 0.585), (0.5, 0.565), (1.23, 0.55),
            (2.0, 0.46), (2.26, 0.34)])
ZT = pchip([(-2.36, 0.80), (-2.32, 0.905), (-2.22, 0.965), (-2.05, 0.94), (-1.5, 0.95), (-0.5, 0.95),
            (0.6, 0.905), (1.0, 0.85), (1.4, 0.78), (1.8, 0.69), (2.1, 0.585), (2.26, 0.44)])
def RISE(x):  # fender crowns above hood / deck centre
    return 0.10 * bump(x, AX, 1.1, 0.75) + 0.07 * bump(x, -AX, 0.9, 0.85)
EU = pchip([(-2.4, 3.7), (-1.5, 3.4), (-0.6, 2.6), (2.3, 2.6)])          # upper squareness: flat rear deck
CLO = pchip([(-2.4, 0.58), (-1.6, 0.56), (-0.5, 0.25), (2.3, 0.25)])     # haunch crease start (sharper at rear)

def body_ring(x, N):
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
    n = 44
    xs = []
    for i in range(n):
        t = i / (n - 1); u = 0.55 * t + 0.45 * (0.5 - 0.5 * math.cos(math.pi * t))
        xs.append(-2.36 + (2.26 + 2.36) * u)
    bm = loft([body_ring(x, 48) for x in xs]); set_mat(bm, 'Paint')
    ob = make_obj('body', bm); subdivide(ob, 2)
    # wheel arches: per-side cylinder cutters (DarkTrim faces become the wheel well)
    for ax in (AX, -AX):
        hw = HW(ax)
        for side in (1, -1):
            cb = bm_cyl(TIRE_R + 0.035, 0.46, 'DarkTrim', segs=72)
            c = part('cutter', cb, rot=(math.pi / 2, 0, 0), loc=(ax, side * (hw - 0.19), TIRE_R))
            m = ob.modifiers.new('arch', 'BOOLEAN'); m.object = c; m.solver = 'EXACT'
            try: m.material_mode = 'INDEX'
            except Exception: pass
            bake(ob); bpy.data.objects.remove(c, do_unlink=True)
    return ob

# ---------------------------------------------------------------- greenhouse (fastback to ducktail)
RT = pchip([(0.86, 0.82), (0.6, 1.02), (0.3, 1.20), (0.0, 1.29), (-0.25, 1.32), (-0.55, 1.305),
            (-0.9, 1.225), (-1.3, 1.105), (-1.7, 0.995), (-2.06, 0.905)])
CHB = pchip([(0.86, 0.56), (0.5, 0.69), (0.0, 0.725), (-0.6, 0.715), (-1.2, 0.665), (-1.7, 0.565), (-2.06, 0.44)])
CRATIO = pchip([(0.86, 0.80), (0.3, 0.73), (-0.6, 0.72), (-1.2, 0.80), (-2.06, 0.88)])
CZB = 0.70

def cabin_ring(x, N=32):
    rt, hb = RT(x), CHB(x); ht = hb * CRATIO(x); zm = (rt + CZB) / 2; zh = (rt - CZB) / 2
    pts = []
    for j in range(N):
        th = 2 * math.pi * j / N; c, s = math.cos(th), math.sin(th)
        z = zm + zh * sgn(s) * abs(s) ** (2 / 3.0)
        h = min(1.0, max(0.0, (z - CZB) / (rt - CZB)))
        w = hb + (ht - hb) * h ** 1.6
        pts.append(Vector((x, w * sgn(c) * abs(c) ** (2 / 3.0), z)))
    return pts

def build_cabin():
    xs = [0.86, 0.80, 0.70, 0.58, 0.46, 0.34, 0.22, 0.10, -0.03, -0.17, -0.31, -0.45, -0.56, -0.64,
          -0.76, -0.90, -1.05, -1.20, -1.35, -1.50, -1.65, -1.80, -1.94, -2.06]
    bm = loft([cabin_ring(x) for x in xs])
    for f in bm.faces:
        c = f.calc_center_median(); nr = f.normal; x = c.x
        h = (c.z - CZB) / max(1e-3, RT(x) - CZB); rel = abs(c.y) / CHB(x)
        mat = 'Paint'
        if abs(nr.x) > 0.97 and abs(nr.y) < 0.2 and abs(nr.z) < 0.2 and (x > 0.85 or x < -2.05):
            mat = 'Paint'                                     # end caps
        elif abs(nr.y) > 0.55:                                # sides: DLO with quarter pillar
            if h > 0.36 and h < 0.9 and -1.02 < x < 0.64 and not (-0.64 < x < -0.56):
                mat = 'Glass'
        elif nr.z > 0:
            if x > 0.16 and rel < 0.70 and h > 0.3:
                mat = 'Glass'                                 # windshield, A-pillars stay paint
            elif -1.72 < x < -0.92 and rel < 0.62:
                mat = 'Glass'                                 # fastback rear window
        f.material_index = MI[mat]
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

# ---------------------------------------------------------------- details
def build_details(S):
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
            if len(pts) > 3: make_obj('door_gap', sweep(pts, (0, 0, 1) if False else (1, 0, 0), 0.006, 0.004, 'DarkTrim'), smooth=False)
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

def build_wing(S):
    # NACA-4412-like section, chord 0.38, -9 deg, top at ~1.40 (above 1.32 roofline)
    c, xc, zc, aoa = 0.38, -2.02, 1.40, math.radians(9)
    sec = []
    for i in range(16):
        t = 1 - i / 15; xx = (1 - math.cos(math.pi * t)) / 2
        yt = 5 * 0.13 * (0.2969 * math.sqrt(xx) - 0.126 * xx - 0.3516 * xx ** 2 + 0.2843 * xx ** 3 - 0.1036 * xx ** 4)
        yc = 0.04 / 0.16 * (0.8 * xx - xx * xx) if xx < 0.4 else 0.04 / 0.36 * (0.2 + 0.8 * xx - xx * xx)
        sec.append((xx, yc + yt))
    sec += [((1 - math.cos(math.pi * (i / 15))) / 2, 0) for i in range(1, 15)]
    sec2 = []
    for xx, z in sec[:16]: sec2.append((xx, z))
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
    part('tub', bm_box((1.85, 1.36, 0.30), 'Interior'), smooth=False, loc=(-0.10, 0, 0.42))
    part('dash', bm_box((0.34, 1.32, 0.16), 'Interior'), smooth=False, loc=(0.56, 0, 0.84), rot=(0, -0.25, 0))
    for s in (1, -1):
        y0 = s * 0.33
        back = seat_shell(lambda t: 0.20 - 0.05 * t - 0.03 * bump(t, 0.82, 0.18, 0.12), lambda t: 0.10 * (1 - 0.55 * t), 0.56, 8)
        xform(back, loc=(-0.50, y0, 0.66), rot=(0, -0.30, 0))          # shell opens forward (+X), rises along Z
        ob = make_obj('seat_back', back); subdivide(ob, 1)
        base = seat_shell(lambda t: 0.19 - 0.02 * t, lambda t: 0.07 + 0.02 * t, 0.42, 6)
        xform(base, loc=(-0.50, y0, 0.60), rot=(0, -math.pi / 2 + 0.10, 0))   # lay down: opens up, runs forward
        ob = make_obj('seat_base', base); subdivide(ob, 1)
        part('seat_stripe', bm_box((0.02, 0.05, 0.40), 'SeatAccent'), smooth=False, loc=(-0.47, y0, 0.92), rot=(0, -0.30, 0))
    sw = lathe([(0.17 + 0.016 * math.cos(a), 0.016 * math.sin(a)) for a in [2 * math.pi * k / 8 for k in range(8)]], 32, lambda j: 'Interior')
    part('steering', sw, loc=(0.30, 0.36, 0.93), rot=(0, 0, math.pi / 2), )
    # roll cage (RS clubsport): main hoop + diagonal
    for s in (1, -1):
        make_obj('cage', sweep([(-0.78, s * 0.60, 0.55), (-0.80, s * 0.55, 1.10), (-0.80, s * 0.42, 1.17)], (1, 0, 0), 0.04, 0.04, 'MetalDark'), smooth=False)
    make_obj('cage_top', sweep([(-0.80, 0.43, 1.17), (-0.80, -0.43, 1.17)], (1, 0, 0), 0.04, 0.04, 'MetalDark'), smooth=False)
    make_obj('cage_diag', sweep([(-0.80, 0.52, 1.12), (-0.80, -0.58, 0.58)], (1, 0, 0), 0.04, 0.04, 'MetalDark'), smooth=False)

# ---------------------------------------------------------------- wheels
def build_wheel(name, hub, axle):
    w = TIRE_W[axle]; hw = w / 2; rr = 0.258
    # tire: sidewall bulge + 3 tread grooves
    prof = [(rr, -hw + 0.012), (0.30, -hw), (0.335, -hw + 0.008), (0.349, -hw + 0.03)]
    for g in (-1, 0, 1):
        a = g * w * 0.22
        prof += [(0.35, a - 0.014), (0.342, a - 0.008), (0.342, a + 0.008), (0.35, a + 0.014)]
    prof += [(0.349, hw - 0.03), (0.335, hw - 0.008), (0.30, hw), (rr, hw - 0.012)]
    prof = prof[::-1]
    bm = lathe(prof, 72, lambda j: 'Tire')
    # rim barrel (dark inside) + polished lip
    barrel = lathe([(rr - 0.005, hw - 0.012), (rr - 0.02, hw - 0.012), (rr - 0.02, -hw + 0.02), (rr - 0.005, -hw + 0.02)][::-1], 64, lambda j: 'RimDark')
    lip = lathe([(rr + 0.004 + 0.008 * math.cos(a), hw - 0.016 + 0.008 * math.sin(a)) for a in [2 * math.pi * k / 8 for k in range(8)]], 64, lambda j: 'Rim')
    parts = [barrel, lip]
    # 10 dished spokes + centre-lock hub
    for k in range(10):
        ang = 2 * math.pi * k / 10
        sp = bm_box((0.20, 0.03, 0.036), 'Rim')
        xform(sp, rot=(0, 0.0, 0))
        M = Matrix.Rotation(-ang, 4, 'Y') @ Matrix.Translation((0.145, hw - 0.045, 0)) @ Matrix.Rotation(-0.12, 4, 'Z')
        bmesh.ops.transform(sp, matrix=M, verts=sp.verts); parts.append(sp)
    hubb = bm_cyl(0.07, 0.05, 'Rim', 32); xform(hubb, loc=(0, hw - 0.05, 0), rot=(math.pi / 2, 0, 0)); parts.append(hubb)
    nut = bm_cyl(0.034, 0.03, 'Accent', 6); xform(nut, loc=(0, hw - 0.02, 0), rot=(math.pi / 2, 0, 0)); parts.append(nut)
    disc = bm_cyl(0.19, 0.032, 'Brake', 48); xform(disc, loc=(0, -0.01, 0), rot=(math.pi / 2, 0, 0)); parts.append(disc)
    hat = bm_cyl(0.09, 0.06, 'MetalDark', 32); xform(hat, loc=(0, 0.02, 0), rot=(math.pi / 2, 0, 0)); parts.append(hat)
    for p in parts:
        me = bpy.data.meshes.new('t'); p.to_mesh(me); p.free(); bm.from_mesh(me); bpy.data.meshes.remove(me)
    if hub[1] < 0:  # right side: mirror geometry so outer face is -Y (keep node rotation identity)
        bmesh.ops.scale(bm, vec=(1, -1, 1), verts=bm.verts); bmesh.ops.reverse_faces(bm, faces=bm.faces)
    ob = make_obj(name, bm); ob.location = hub
    # static caliper (not part of spinning wheel node)
    cal = bm_box((0.07, 0.075, 0.17), 'Caliper')
    a = math.radians(-40)
    part('caliper', cal, loc=(hub[0] - 0.16 * math.sin(-a) * -1 if False else hub[0] - 0.12, hub[1] - (0.01 if hub[1] > 0 else -0.01), hub[2] + 0.115),
         rot=(0, a, 0))
    return ob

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

def export(objs):
    root = bpy.data.objects.new('gt3rs_root', None); COLL.objects.link(root)
    for o in objs: o.parent = root
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs + [root]: o.select_set(True)
    bpy.context.view_layer.objects.active = root
    bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', use_selection=True,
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

def setup_render():
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'; scene.cycles.samples = 64; scene.cycles.blur_glossy = 1.0; scene.cycles.sample_clamp_indirect = 4.0; scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = False  # this Blender build has no OIDN
    scene.cycles.max_bounces = 6; scene.cycles.transmission_bounces = 4
    scene.render.resolution_x, scene.render.resolution_y = 960, 540
    scene.render.resolution_percentage = 100
    try: scene.view_settings.view_transform = 'AgX'; scene.view_settings.look = 'AgX - Punchy'
    except Exception: pass
    world = bpy.data.worlds.new('studio'); scene.world = world; world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    sky = world.node_tree.nodes.new('ShaderNodeTexSky'); sky.sky_type = 'NISHITA'
    sky.sun_elevation = math.radians(28); sky.sun_rotation = math.radians(140); sky.sun_intensity = 0.25
    world.node_tree.links.new(sky.outputs['Color'], bg.inputs['Color']); bg.inputs['Strength'].default_value = 0.18
    fm, fb = principled('Floor', (0.11, 0.11, 0.115), 0.42)
    bmf = bmesh.new(); bmesh.ops.create_grid(bmf, x_segments=1, y_segments=1, size=30)
    me = bpy.data.meshes.new('floor'); bmf.to_mesh(me); bmf.free(); me.materials.append(fm)
    fl = bpy.data.objects.new('floor', me); scene.collection.objects.link(fl)
    area('key', (0.6, 1.0, 5.0), (0, 0, 0.5), 5.5, 1400, 2.6)
    area('fill', (3.5, 5.5, 2.2), (0, 0, 0.6), 3.0, 500)
    area('rim', (-5.5, -3.5, 2.6), (0, 0, 0.7), 3.0, 700)
    area('front', (6.0, -2.5, 1.8), (0, 0, 0.6), 2.5, 350)
    cd = bpy.data.cameras.new('cam'); cam = bpy.data.objects.new('cam', cd); scene.collection.objects.link(cam)
    scene.camera = cam
    shots = {
        'gt3rs_34':   ((5.6, 4.1, 1.55), (0.05, 0, 0.55), 45),
        'gt3rs_rear': ((-5.7, 3.4, 1.75), (-0.1, 0, 0.6), 45),
        'gt3rs_side': ((0.0, 9.4, 0.72), (0.0, 0, 0.62), 50),
    }
    for nm, (loc, tgt, lens) in shots.items():
        cam.location = loc; cd.lens = lens; look(cam, tgt)
        scene.render.filepath = os.path.join(OUT_REN, nm + '.png')
        bpy.ops.render.render(write_still=True)
        print('[v3] rendered', scene.render.filepath)

def main():
    build_materials()
    body = build_body()
    cabin = build_cabin()
    S = Surf([body, cabin])
    build_details(S)
    build_wing(S)
    build_interior()
    wheels = []
    for nm, ax, s, axle in (('Wheel_FL', AX, 1, 'F'), ('Wheel_FR', AX, -1, 'F'), ('Wheel_RL', -AX, 1, 'R'), ('Wheel_RR', -AX, -1, 'R')):
        hub_y = s * (HW(ax) - TIRE_W[axle] / 2 - 0.012)
        wheels.append(build_wheel(nm, (ax, hub_y, TIRE_R), axle))
    car = join_static(wheels)
    objs = [car] + wheels
    tris = tri_count(objs)
    export(objs)
    size = os.path.getsize(OUT_GLB)
    print(f'[v3] gt3rs tris={tris} glb_bytes={size}')
    with open(os.path.join(ROOT, 'blender', 'cars_v3_report.json'), 'w') as f:
        json.dump({'gt3rs': {'tris': tris, 'glb_bytes': size}}, f, indent=2)
    setup_render()

main()
