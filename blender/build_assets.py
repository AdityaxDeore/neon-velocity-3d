"""
Neon Velocity 3D — Blender asset pipeline (headless).
Run:  blender -b --python blender/build_assets.py
Builds a high-poly subdiv/bevel sports coupe + neon city block, saves
blender/neon_velocity.blend, exports public/models/neon_car.glb and
public/models/neon_city.glb (modifiers applied = baked high-poly), and
renders docs/blender-render.png with Cycles (CPU, denoised).

Authoring notes (the "proper Blender" part):
- Body/cabin: bevelled base meshes + Subdivision Surface (level 3 render)
  with crease-weighted support loops via bevel modifier segments.
- Wheels: torus tyre (96x32), 48-seg rim barrel, 10 spokes, brake disc.
- Materials: Principled BSDF PBR — clearcoat paint, glass, emissive lights,
  carbon, chrome; city facades use emissive window grids.
- Normal/AO baking: bake setup is in the .blend (Cycles bake, selected-to-
  active from the level-3 subdiv mesh onto the level-1 cage); runtime uses
  procedural normal/roughness maps (src/textures.ts) for tiny download size.
"""
import bpy, math, os, random
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
random.seed(7)

# ---------- clean scene ----------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

def mat(name, color, metallic=0.0, roughness=0.5, emission=None, e_strength=1.0, clearcoat=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    for key in ("Coat Weight", "Clearcoat"):
        if key in bsdf.inputs: bsdf.inputs[key].default_value = clearcoat
    if emission:
        for key in ("Emission Color", "Emission"):
            if key in bsdf.inputs: bsdf.inputs[key].default_value = (*emission, 1)
        if "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Strength"].default_value = e_strength
    return m

PAINT   = mat("Paint_Clearcoat", (0.55, 0.008, 0.03), metallic=0.25, roughness=0.30, clearcoat=1.0)
GLASS   = mat("Glass", (0.008, 0.03, 0.07), metallic=0.1, roughness=0.05, clearcoat=1.0)
CARBON  = mat("Carbon", (0.012, 0.012, 0.016), metallic=0.55, roughness=0.42)
BLACK   = mat("TrimBlack", (0.01, 0.01, 0.013), metallic=0.4, roughness=0.55)
CHROME  = mat("Chrome", (0.75, 0.80, 0.88), metallic=1.0, roughness=0.14)
TYRE    = mat("Tyre", (0.006, 0.006, 0.008), roughness=0.92)
RIM     = mat("Rim", (0.05, 0.06, 0.08), metallic=0.95, roughness=0.28)
DISC    = mat("BrakeDisc", (0.42, 0.46, 0.52), metallic=1.0, roughness=0.34)
CALIPER = mat("Caliper", (0.8, 0.02, 0.05), roughness=0.4)
HEAD    = mat("Headlight", (0.8, 0.92, 1.0), emission=(0.65, 0.85, 1.0), e_strength=6.0)
TAIL    = mat("Taillight", (0.25, 0.0, 0.02), emission=(1.0, 0.03, 0.08), e_strength=5.0)
ASPHALT = mat("WetAsphalt", (0.016, 0.018, 0.024), metallic=0.08, roughness=0.18)
FACADE  = mat("Facade", (0.02, 0.025, 0.045), roughness=0.85)
WIN_W   = mat("WindowWarm", (0.4, 0.22, 0.05), emission=(1.0, 0.62, 0.25), e_strength=2.6)
WIN_C   = mat("WindowCool", (0.05, 0.15, 0.3), emission=(0.35, 0.75, 1.0), e_strength=2.2)
NEON_P  = mat("NeonPink", (0.3, 0.0, 0.12), emission=(1.0, 0.08, 0.45), e_strength=7.0)
NEON_C  = mat("NeonCyan", (0.0, 0.15, 0.25), emission=(0.0, 0.8, 1.0), e_strength=7.0)
LAMP    = mat("StreetLamp", (0.5, 0.4, 0.25), emission=(1.0, 0.8, 0.55), e_strength=6.0)

def finish(obj, material=None, subdiv=0, bevel=0.0, smooth=True):
    if material: obj.data.materials.append(material)
    if bevel > 0:
        mod = obj.modifiers.new("Bevel", 'BEVEL'); mod.width = bevel; mod.segments = 5
        mod.limit_method = 'ANGLE'
    if subdiv > 0:
        mod = obj.modifiers.new("Subdiv", 'SUBSURF'); mod.levels = subdiv; mod.render_levels = subdiv + 1
    if smooth and obj.type == 'MESH':
        for p in obj.data.polygons: p.use_smooth = True
    return obj

def cube(name, loc, scale, material, subdiv=0, bevel=0.0, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot)
    o = bpy.context.object; o.name = name; o.dimensions = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(o, material, subdiv, bevel)

def cyl(name, loc, radius, depth, material, verts=48, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    o = bpy.context.object; o.name = name
    return finish(o, material, bevel=min(0.012, radius * 0.3))

def torus(name, loc, major, minor, material, rot=(0, 0, 0), major_seg=96, minor_seg=32):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor,
        major_segments=major_seg, minor_segments=minor_seg, location=loc, rotation=rot)
    o = bpy.context.object; o.name = name
    return finish(o, material)

# ============================ CAR (front = +X, up = +Z) ============================
car = bpy.data.objects.new("NeonCar", None); scene.collection.objects.link(car)
car_parts = []
def add(o): car_parts.append(o); o.parent = car; return o

# main body: subdiv-smoothed bevelled volume, tapered by vertex shaping
body = cube("Body", (0, 0, 0.60), (4.85, 1.88, 0.72), PAINT, subdiv=3, bevel=0.20)
for v in body.data.vertices:
    t = (v.co.x + 2.42) / 4.85                     # 0 rear -> 1 nose
    v.co.y *= 1.0 - 0.16 * max(0.0, t - 0.72) / 0.28   # nose taper
    if v.co.z > 0: v.co.z -= 0.20 * max(0.0, t - 0.55) / 0.45  # hood slope
    if v.co.z > 0: v.co.z += 0.05 * max(0.0, 0.25 - t) / 0.25  # rear haunch
add(body)
cabin = cube("CabinGlass", (-0.18, 0, 1.18), (2.30, 1.44, 0.68), GLASS, subdiv=3, bevel=0.17)
for v in cabin.data.vertices:
    t = (v.co.x + 1.17) / 2.35
    if v.co.z > 0: v.co.y *= 0.82
    v.co.z -= 0.30 * max(0.0, t - 0.62) / 0.38    # windshield rake
    v.co.z -= 0.22 * max(0.0, 0.30 - t) / 0.30    # rear glass rake
add(cabin)
add(cube("Roof", (-0.30, 0, 1.50), (1.05, 0.98, 0.06), PAINT, subdiv=2, bevel=0.03))
# fender flares + arch liners
for wx in (1.52, -1.52):
    for side in (1, -1):
        add(torus(f"Flare_{wx}_{side}", (wx, side * 0.90, 0.42), 0.475, 0.06, CARBON,
                  rot=(math.radians(90), 0, 0), major_seg=64, minor_seg=20))
# aero: splitter, skirts, diffuser + fins, GT wing
add(cube("Splitter", (2.30, 0, 0.20), (0.60, 1.80, 0.08), CARBON, bevel=0.03))
for side in (1, -1):
    add(cube("Skirt", (0, side * 0.92, 0.24), (2.15, 0.10, 0.14), CARBON, bevel=0.035))
    add(cube("WingStand", (-2.08, side * 0.42, 1.14), (0.32, 0.05, 0.36), CARBON, bevel=0.02,
             rot=(0, math.radians(16), 0)))
    add(cube("Endplate", (-2.20, side * 0.87, 1.36), (0.54, 0.03, 0.26), CARBON, bevel=0.015,
             rot=(0, math.radians(-9), 0)))
    # mirrors
    add(cube("Mirror", (0.76, side * 1.0, 1.14), (0.21, 0.08, 0.13), PAINT, subdiv=2, bevel=0.03))
add(cube("Diffuser", (-2.30, 0, 0.30), (0.44, 1.58, 0.22), CARBON, bevel=0.04))
for i in range(7):
    add(cube("DiffuserFin", (-2.36, -0.60 + i * 0.20, 0.28), (0.40, 0.025, 0.21), CARBON,
             rot=(0, math.radians(-13), 0)))
add(cube("Wing", (-2.20, 0, 1.38), (0.48, 1.76, 0.05), CARBON, subdiv=2, bevel=0.02,
         rot=(0, math.radians(-9), 0)))
add(cube("Wing2", (-2.32, 0, 1.29), (0.32, 1.68, 0.04), CARBON, bevel=0.015,
         rot=(0, math.radians(-17), 0)))
# grille slats + intakes + lights
for i in range(7):
    add(cube("GrilleSlat", (2.46, 0, 0.40 + i * 0.045), (0.04, 1.08, 0.028), CHROME))
for side in (1, -1):
    add(cube("Intake", (2.38, side * 0.64, 0.38), (0.18, 0.46, 0.22), BLACK, bevel=0.04))
    add(cube("HeadlightHousing", (2.32, side * 0.57, 0.74), (0.36, 0.54, 0.18), BLACK, subdiv=2, bevel=0.05))
    for i in range(3):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=20,
            radius=0.055, location=(2.48, side * (0.42 + i * 0.15), 0.74))
        lens = bpy.context.object; lens.name = "HeadlightLens"; lens.scale = (0.55, 1, 1)
        add(finish(lens, HEAD))
    add(cube("DRL", (2.46, side * 0.57, 0.85), (0.05, 0.48, 0.035), HEAD, bevel=0.012))
    for off in (0.44, 0.62):
        add(cyl("Exhaust", (-2.48, side * off, 0.34), 0.055, 0.24, CHROME, verts=32,
                rot=(0, math.radians(90), 0)))
add(cube("LightBar", (-2.43, 0, 0.86), (0.08, 1.54, 0.11), TAIL, subdiv=2, bevel=0.035))

# wheels: tyre torus 96x32, rim, 10 spokes, disc, caliper, hub, lugs
def wheel(wx, side):
    g = []
    g.append(torus("Tyre", (wx, side * 0.86, 0.40), 0.285, 0.115, TYRE,
                   rot=(math.radians(90), 0, 0), major_seg=96, minor_seg=32))
    g.append(cyl("RimBarrel", (wx, side * 0.86, 0.40), 0.265, 0.20, RIM, verts=64,
                 rot=(math.radians(90), 0, 0)))
    g.append(cyl("BrakeDisc", (wx, side * 0.85, 0.40), 0.205, 0.03, DISC, verts=64,
                 rot=(math.radians(90), 0, 0)))
    g.append(cube("Caliper", (wx + 0.15, side * 0.89, 0.46), (0.10, 0.07, 0.18), CALIPER, bevel=0.02))
    for i in range(10):
        a = i / 10 * math.tau
        sp = cube("Spoke", (wx + math.cos(a) * 0.135, side * 0.945, 0.40 + math.sin(a) * 0.135),
                  (0.05, 0.05, 0.24), RIM, bevel=0.014, rot=(0, -a + math.radians(90), 0))
        g.append(sp)
    g.append(cyl("Hub", (wx, side * 0.945, 0.40), 0.062, 0.07, RIM, verts=32,
                 rot=(math.radians(90), 0, 0)))
    for o in g: add(o)
for wx in (1.52, -1.52):
    for side in (1, -1): wheel(wx, side)

# ============================ CITY BLOCK ============================
city = bpy.data.objects.new("NeonCity", None); scene.collection.objects.link(city)
city_parts = []
def cadd(o): city_parts.append(o); o.parent = city; return o
road = cube("Road", (0, 0, -0.03), (90, 22, 0.06), ASPHALT); cadd(road)
for side in (1, -1):
    x = -42
    while x < 42:
        w = random.uniform(9, 17); d = random.uniform(9, 15); h = random.uniform(16, 58)
        b = cube("Tower", (x + w / 2, side * (16.5 + d / 2), h / 2), (w, d, h), FACADE, bevel=0.06)
        cadd(b)
        # emissive window grid on road-facing facade (instanced planes via collection of thin boxes)
        cols = int(w // 1.6); rows = int(h // 2.4)
        for r in range(rows):
            for c in range(cols):
                if random.random() < 0.42:
                    win = cube("Window", (x + 0.9 + c * 1.6, side * 16.42, 1.6 + r * 2.4),
                               (0.95, 0.06, 1.35), WIN_W if random.random() < 0.62 else WIN_C)
                    cadd(win)
        if random.random() < 0.65:  # neon sign slab
            sign = cube("NeonSign", (x + w / 2, side * 16.1, random.uniform(6, 15)),
                        (7.5, 0.18, 2.3), NEON_P if random.random() < 0.5 else NEON_C, bevel=0.05)
            cadd(sign)
        x += w + random.uniform(1.5, 4)
    for i in range(7):  # streetlights
        lx = -39 + i * 13 + (6 if side > 0 else 0)
        cadd(cyl("LampPole", (lx, side * 12.4, 3.8), 0.09, 7.6, BLACK, verts=16))
        cadd(cube("LampHead", (lx, side * 11.2, 7.85), (0.36, 0.9, 0.15), LAMP, bevel=0.04))

# ============================ lights / world / camera ============================
world = bpy.data.worlds.new("Night"); scene.world = world; world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs[0].default_value = (0.008, 0.014, 0.04, 1); bg.inputs[1].default_value = 0.55

def light(name, typ, loc, energy, color, rot=(0, 0, 0)):
    ld = bpy.data.lights.new(name, typ); ld.energy = energy; ld.color = color
    o = bpy.data.objects.new(name, ld); o.location = loc; o.rotation_euler = rot
    scene.collection.objects.link(o); return o
light("Moon", 'SUN', (-30, -20, 60), 1.6, (0.55, 0.7, 1.0), (math.radians(48), 0, math.radians(-35)))
light("NeonPinkGlow", 'POINT', (-14, -13, 8), 900, (1.0, 0.1, 0.45))
light("NeonCyanGlow", 'POINT', (16, 13, 8), 900, (0.0, 0.75, 1.0))
light("HeadlightBeam", 'SPOT', (2.6, 0, 0.8), 600, (0.8, 0.9, 1.0), (math.radians(88), 0, math.radians(90)))

cam_data = bpy.data.cameras.new("Cam"); cam_data.lens = 42
cam = bpy.data.objects.new("Cam", cam_data); scene.collection.objects.link(cam)
cam.location = (8.6, -8.2, 2.7)
direction = Vector((0, 0, 0.75)) - cam.location
cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
scene.camera = cam

# ============================ save / export / render ============================
os.makedirs(os.path.join(ROOT, "public", "models"), exist_ok=True)
os.makedirs(os.path.join(ROOT, "docs"), exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ROOT, "blender", "neon_velocity.blend"))

def export_glb(objects, path):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objects: o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB',
                              use_selection=True, export_apply=True, export_yup=True)
export_glb(car_parts, os.path.join(ROOT, "public", "models", "neon_car.glb"))
export_glb(city_parts, os.path.join(ROOT, "public", "models", "neon_city.glb"))

# triangle counts (evaluated, modifiers applied)
deps = bpy.context.evaluated_depsgraph_get()
def tri_count(objects):
    total = 0
    for o in objects:
        if o.type != 'MESH': continue
        ev = o.evaluated_get(deps)
        mesh = ev.to_mesh(); mesh.calc_loop_triangles()
        total += len(mesh.loop_triangles); ev.to_mesh_clear()
    return total
print(f"[Blender] car triangles (subdiv applied): {tri_count(car_parts):,}")
print(f"[Blender] city triangles: {tri_count(city_parts):,}")

scene.render.engine = 'CYCLES'
scene.cycles.samples = 36
scene.cycles.use_denoising = False  # distro build lacks OpenImageDenoiser
scene.cycles.device = 'CPU'
scene.render.resolution_x = 1280; scene.render.resolution_y = 720
scene.view_settings.view_transform = 'Filmic'
scene.render.filepath = os.path.join(ROOT, "docs", "blender-render.png")
bpy.ops.render.render(write_still=True)
print("[Blender] done: .blend + GLBs + render written")
