# Neon Velocity 3D

Extreme-graphics midnight wet-city highway racer. **Three.js / WebGL2**, playable in Chrome, assets authored in **Blender** (subdivision + bevel high-poly, GLB export, Cycles render).

**Play:** https://adityaxdeore.github.io/neon-velocity-3d/

![Race](docs/shot-race.png)
![Menu](docs/shot-menu.png)
![Blender Cycles render](docs/blender-render.png)

## Gameplay
Weave 5-lane traffic, chain near-misses for combo score, burn nitro, survive on 3 hull.
8 paint colours, synthesized engine audio, touch controls, pause, 3 cameras, persistent best score.

| Input | Action |
|---|---|
| W A S D / arrows | drive / steer |
| SHIFT | nitro |
| SPACE | brake |
| P / Esc | pause |
| C | camera (chase / low / far) |
| drag / touch buttons | steer, gas, brake, nitro |

## Graphics (why it looks like this)
- **High-poly detailed cars, not low-poly boxes** — hero car **114,862 triangles** at runtime
  (extruded bevelled body shell, torus-arc fender flares, 72×28 torus tyres with instanced
  tread blocks, 48-seg rims, 10 spokes, drilled brake discs, calipers, grille slats,
  diffuser fins, GT wing, light internals). Traffic uses a 54,794-tri LOD of the same car.
- **Blender pipeline** — `blender/build_assets.py` builds the same car + city block in
  Blender with Subdivision Surface (level 3/4) + Bevel modifiers and Principled-BSDF PBR
  materials (clearcoat paint, glass, emissive lights). Evaluated car: **188,724 triangles**.
  Exports `public/models/neon_car.glb` + `neon_city.glb` (modifiers applied) and renders
  `docs/blender-render.png` in Cycles. Source scene: `blender/neon_velocity.blend`.
  Re-run: `blender -b --python blender/build_assets.py`
- **Wet road** — real planar reflection (`Reflector`) under translucent asphalt with
  procedural albedo / normal / roughness maps (puddle roughness ≈ mirror), env reflections.
- **Lighting** — ACES filmic tone mapping, procedural night-city HDRI substitute (PMREM),
  moon directional + soft shadows, neon point lights, headlight spotlight, volumetric
  streetlight cones + exponential fog, emissive windows/neon signs.
- **Post** — Unreal bloom, SMAA, custom grade pass: chromatic aberration, radial speed
  blur, teal-orange grade, lifted blue shadows, vignette, film grain.
- **Weather/FX** — 5,200 rain particles, wheel spray, underglow, light halos, blinking
  rooftop beacons, animated gantry signs, instanced guardrail posts/delineators.
- **Smooth on no-GPU laptops** — GPU-tier auto-detection with dynamic resolution scaling
  (0.62–1.75 pixel ratio) and ULTRA → HIGH → SMOOTH tier drops (reflection/bloom/SMAA/
  shadows/rain) targeting 60fps on integrated graphics, maxing detail when the GPU allows.
  Instancing, shared materials/geometries, recycled city segments, zero per-frame allocation
  in the hot loop.

## Run locally
```bash
npm install
npm run dev      # Vite dev server
npm run build    # production build -> dist/
npm run deploy   # build + publish to GitHub Pages (gh-pages branch)
node scripts/qa.mjs   # headless Chromium QA: screenshots + FPS/tri report (serve dist on :8931 first)
```

## Structure
- `src/main.ts` — renderer, city, traffic, post-processing, adaptive quality, game loop
- `src/car.ts` — high-poly car builder (hero + LODs)
- `src/textures.ts` — procedural PBR maps (asphalt, facades, neon signs)
- `blender/` — Blender source scene + headless build/export/render script
- `public/models/` — exported GLBs

Built by Aditya Chandrajit Deore. MIT license.
