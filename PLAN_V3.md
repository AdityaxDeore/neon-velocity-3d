# Neon Velocity v3 — proper shapes rebuild (Aditya: v2 shapes very bad/low)

## Critique of v2 (from docs/shot-*.png, blender-cars-lineup.png)
- Cars: slab flat sides, tiny/narrow cabin, flat vertical rear, no haunch swell, wheels tucked/small arches, nose too long/flat, greenhouse not teardrop, no shoulder line/door sculpt, wing mounts crude.
- World: cartoon low-poly blob/cone trees, flat green hills, no texture detail, guardrail toy-like, sky flat. Reads mobile cartoon, not Forza.

## Reference bar
Forza Horizon: 6 distinct cars (911 GT3 RS, Ferrari 360 CS, 918 Spyder, 911 Speedster, SF90, FXX K Evo inspired, NO logos), rear chase cam car large, glossy clearcoat paint, carbon weave, glass canopy, tire sidewall/tread, biomes alpine snow/desert/forest dappled/jungle wet/rural, dynamic sun shadows, minimal HUD.
AAA tools: vehicle physics, destructible props, traffic AI pathfinding, meshoptimizer/Draco, Effekseer-style particles, endless streaming.

## Car proportion specs (metres, use real dims)
- GT3 RS-like: L4.57 W1.90 H1.32 WB2.46, rear haunches widest, sloping fastback roof to ducktail, swan-neck wing above roofline, front splitter, hood vents, center exhausts.
- 360 CS-like: L4.48 W1.92 H1.24 WB2.60, mid-engine, cabin forward, round quad taillights, side intakes behind doors, low wedge nose.
- 918-like: L4.64 W1.94 H1.17 WB2.73, teardrop canopy, muscular rear fenders, top exhausts, active rear wing.
- Speedster-like: L4.56 W1.85 H1.25 WB2.45, open top, twin humps, low windshield, wide hips, light bar.
- SF90-like: L4.71 W1.97 H1.19 WB2.65, cab-forward, C taillights, slim LED front, sculpted engine cover.
- FXX K-like: L4.72 W2.05 H1.11 WB2.65, extreme width, huge wing, shark fin, diffuser, slicks.
Common: wheel diameter ~0.68-0.72, arch gap small, track wide wheels flush with fenders, shoulder crease, door scallop, rocker carbon, mirrors on stalks, panel gaps (dark inset lines), headlight internals (projectors/DRL), grille mesh, brake discs/calipers, detailed interior (seats, wheel, dash, cage where track).

## Modelling method (Blender, headless script)
Loft with MANY stations + cross-sections shaped per station (not box): separate lower body, upper cabin/greenhouse, fender haunch bulges (scaled spheres/lathe blended or station width profile), boolean arches, subdivision 2-3, bevel, smooth shading + weighted normals, crease edges for shoulder. Materials Principled clearcoat paint (flake noise), carbon weave procedural, glass transmission-ish, rubber, metal. Export Draco GLB per car, merged by material, named wheel nodes for spin/steer. Cycles render EVERY car (3/4 front, rear, side) + lineup -> docs/renders/. Iterate until silhouette reads correct in renders BEFORE runtime integration.

## World v3
- Trees: alpha-cut foliage cards on branched trunks (pine: layered needle cards; broadleaf: clustered cards), instanced thousands, color variation, wind sway shader.
- Terrain: displacement + procedural splat textures (grass/rock/snow/sand/dirt normal+roughness), detailed road (asphalt aggregate normal, painted lines worn, rumble strips, wet reflection jungle).
- Sky: gradient+sun disc+clouds shader, PMREM env, fog aerial perspective, god-ray-ish light shafts forest, dappled shadows (shadow map + foliage alpha shadows where feasible).
- Props: guardrails posts, signs, cones/barriers/crates destructible, buildings/barns rural, mesas desert, snow peaks alpine.
- Post: ACES, bloom subtle, SMAA, motion blur speed, vignette/grain/chromatic mild, color grade per biome.
- Adaptive ULTRA/HIGH/SMOOTH dynamic res, instancing, LOD, merged draw calls, 60fps integrated GPU target, Chrome.

## Systems keep/upgrade
Bicycle physics slip/load/weight transfer/suspension, destructible rigid debris, traffic AI lane pathfinding, nitro, near-miss combo, hull, garage paints/stats, chase/cockpit/hood cams, touch+keyboard, audio synth, best score.

## Process
Claude Code kick Opus high effort, plan first (this file), small chunks, commit+push GitHub each chunk, screenshot QA vs refs iterate, zero console errors, Pages deploy verify 200.
Skills/repos: ~/workspace/ui-toolkit (hallmark/taste/frontend-design), three.js examples, meshoptimizer, Rapier evaluated, Effekseer particles style, ozz animation style.
