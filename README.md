# Neon Velocity 3D — Horizon (v3)

Forza-Horizon-style daylight browser racer. **Three.js / WebGL2**, playable in Chrome,
cars authored in **Blender** (lofted cross-sections + subdivision, boolean wheel arches,
GLB export, Cycles render) and **loaded at runtime**.

**Play:** https://adityaxdeore.github.io/neon-velocity-3d/

![Forest](docs/shot-race-forest.png)
![Alpine](docs/shot-race-alpine.png)
![Garage](docs/shot-garage.png)
![GT3 render](docs/renders/gt3rs_34.png)
![Modena render](docs/renders/modena_34.png)
![FXX render](docs/renders/fxxk_rear.png)

## Cars (garage, ←/→ to browse, 10 paints)
Six distinct high-poly silhouettes (inspired shapes, no logos/trademarks), each with
unique aero, wheels, lighting and a detailed interior for the cockpit camera:

| Car | Triangles | Character |
|---|---:|---|
| Apex GT3 RS | 116,116 | swan-neck wing, fender louvers, roll cage |
| Veloce 360 | 117,196 | side intakes, quad round taillights |
| Hybrid 918 | 115,678 | glass canopy, top exhausts, low wing |
| Heritage Speedster | 95,504 | open top, twin humps, stripes |
| Stradale SF | 113,040 | slim LED, C-shaped taillights |
| Corsa FXX | 106,044 | GT wing, shark fin, roll cage |

Traffic drives the other five models with their own paints.

## World — five biomes, seamless morphs
Alpine snow pines · desert scrub/cacti/mesas · forest dappled shade · jungle wet
(rain, mist, planar wet-road reflection) · rural fields/fences/barns. Biomes cycle
every ~1.4 km with a ~300 m morph of sky, sun, fog, terrain and foliage.
v3: alpha-cut foliage-card trees (pine needle layers + broadleaf clusters, wind sway),
splat terrain textures, detailed asphalt, sky/cloud shader + PMREM, aerial fog,
guardrails/signs, displacement terrain, instancing, sun shadows. Cars rebuilt v3:
proper proportions/greenhouse/haunches, Cycles render per car in docs/renders/.

## Physics & AI (proper systems, not arcade lerp)
- **Vehicle dynamics** (`src/physics.ts`) — bicycle model with tire slip angles,
  load-sensitive grip with smooth saturation, longitudinal/lateral weight transfer,
  speed-sensitive steering rack, drift breakaway, guardrail bounce, and spring-damper
  suspension (pitch/roll/heave + per-wheel travel) driving the body and wheels.
- **Destructible props** (`src/props.ts`) — cones, barriers, crates, tire stacks with
  rigid-body debris (launch velocity, angular spin, gravity, ground bounce/friction),
  score bonuses and impact speed loss.
- **Traffic AI** — perception of the car ahead and of the player approaching,
  lane-graph pathfinding (every lane scored for occupancy/player proximity/change
  cost), smooth lane changes with yaw/wheel steer, following distance and braking.
- Rapier was evaluated and rejected: the world streams past a fixed-origin car, so a
  full rigid-body world adds ~2 MB of WASM for contacts modelled analytically here.

## Graphics
PBR clearcoat paint with metallic flake, carbon 2×2 twill weave, glass, tire tread
blocks + sidewalls, brake discs/calipers, LED headlights/taillight bars, ACES tone
mapping, subtle bloom, SMAA, speed blur + warm daylight grade, chase camera with the
car large in frame, cockpit and hood cameras, minimal HUD.
Adaptive ULTRA/HIGH/SMOOTH tiers + dynamic resolution target 60 fps on integrated
GPUs and scale detail up when the GPU allows.

## Controls
| Input | Action |
|---|---|
| W A S D / arrows | drive / steer (←/→ browse garage in menu) |
| SHIFT | nitro |
| SPACE | brake |
| C | camera (chase / cockpit / hood) |
| P / Esc | pause |
| drag / touch buttons | steer, gas, brake, nitro |

## Blender pipeline
```bash
blender -b --python blender/build_cars.py            # all 6 cars -> public/models/car_*.glb
blender -b --python blender/build_cars.py -- --only gt3rs --render
```
Lofted station cross-sections (Catmull-Rom sampled) → subdivision level 2 → boolean
wheel-arch cuts → detailed wheels/interiors/aero. Source: `blender/cars.blend`,
counts in `blender/cars_report.json`.

## Run locally
```bash
npm install
npm run dev      # Vite dev server
npm run build    # production build -> dist/
npm run deploy   # build + publish to GitHub Pages
node scripts/qa.mjs   # headless QA screenshots (serve dist on :8931 first)
```

## Structure
- `src/main.ts` — game loop, garage, traffic AI, cameras, post, adaptive quality
- `src/cars.ts` — GLB loading (lazy per car), PBR material library, traffic clones
- `src/environment.ts` — five-biome world, sky/sun/fog, instanced foliage, morphs
- `src/physics.ts` — vehicle dynamics + suspension
- `src/props.ts` — destructible props + debris
- `src/textures.ts` — procedural asphalt PBR maps
- `blender/build_cars.py` — Blender car factory (6 cars)
