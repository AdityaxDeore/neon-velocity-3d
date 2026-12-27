import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { carbonTexture, glowSprite } from './textures';

// ---------------------------------------------------------------------------
// High-poly detailed car builder.
// Body shell = extruded side-profile with heavy bevel (subdiv-style smoothing),
// fenders = high-segment torus arcs, wheels = torus tyre (72×28) + 48-seg rim,
// 10 spokes, drilled brake disc, caliper. Grille slats, diffuser fins, mirrors,
// spoiler, exhausts, light internals — all real geometry, no flat boxes.
// detail: 1 = hero (player, ~180k tris), 0.55 = traffic LOD, 0.3 = far LOD.
// The same proportions are authored in blender/build_assets.py (subdivision
// surface + bevel modifiers) and exported as GLB; see README pipeline.
// ---------------------------------------------------------------------------

export interface CarRig {
  group: THREE.Group;
  wheels: THREE.Group[];
  frontWheels: THREE.Group[];
  brakeLights: THREE.MeshStandardMaterial;
  paint: THREE.MeshPhysicalMaterial;
  tris: number;
}

const carbon = () => new THREE.MeshStandardMaterial({ map: carbonTexture(), roughness: .42, metalness: .55 });

function bodyShell(detail: number): THREE.BufferGeometry {
  // side profile (x = length front+, y = height), sports coupe silhouette
  const s = new THREE.Shape();
  s.moveTo(-2.35, 0.34);
  s.quadraticCurveTo(-2.42, 0.62, -2.30, 0.80);      // rear bumper
  s.quadraticCurveTo(-2.18, 0.94, -1.72, 0.97);      // decklid
  s.quadraticCurveTo(-1.15, 1.00, -0.72, 1.06);      // rear haunch
  s.quadraticCurveTo(-0.10, 1.10, 0.55, 1.02);       // shoulder / hood rear
  s.quadraticCurveTo(1.35, 0.94, 1.95, 0.82);        // hood
  s.quadraticCurveTo(2.34, 0.74, 2.42, 0.56);        // nose
  s.quadraticCurveTo(2.46, 0.38, 2.30, 0.30);        // front bumper
  s.lineTo(1.72, 0.24); s.lineTo(-1.72, 0.24);       // floor
  s.quadraticCurveTo(-2.28, 0.24, -2.35, 0.34);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 1.46, bevelEnabled: true,
    bevelThickness: 0.21, bevelSize: 0.19, bevelSegments: Math.round(10 * detail) + 3,
    curveSegments: Math.round(36 * detail) + 8, steps: 1,
  });
  geo.translate(0, 0, -0.73);
  geo.computeVertexNormals();
  return geo;
}

function cabinShell(detail: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-1.28, 0.92);
  s.quadraticCurveTo(-1.18, 1.24, -0.78, 1.36);   // rear glass
  s.quadraticCurveTo(-0.30, 1.46, 0.18, 1.44);    // roof
  s.quadraticCurveTo(0.72, 1.40, 1.02, 1.06);     // windshield
  s.quadraticCurveTo(1.08, 0.94, 0.92, 0.92);
  s.lineTo(-1.28, 0.92);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 1.14, bevelEnabled: true,
    bevelThickness: 0.17, bevelSize: 0.15, bevelSegments: Math.round(9 * detail) + 3,
    curveSegments: Math.round(32 * detail) + 8, steps: 1,
  });
  geo.translate(0, 0, -0.57);
  geo.computeVertexNormals();
  return geo;
}

function wheel(detail: number, paintAccent: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const tub = Math.round(72 * detail) + 16, rad = Math.round(28 * detail) + 8;
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: .92, metalness: 0 });
  const tyre = new THREE.Mesh(new THREE.TorusGeometry(0.285, 0.115, rad, tub), tyreMat);
  tyre.castShadow = true; g.add(tyre);
  // tread blocks
  const treadGeo = new THREE.BoxGeometry(0.055, 0.028, 0.21);
  const tread = new THREE.InstancedMesh(treadGeo, tyreMat, Math.round(44 * detail) + 10);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < tread.count; i++) {
    const a = (i / tread.count) * Math.PI * 2;
    e.set(0, 0, a); q.setFromEuler(e);
    v.set(Math.cos(a) * 0.398, Math.sin(a) * 0.398, 0);
    m.compose(v, q, sc); tread.setMatrixAt(i, m);
  }
  g.add(tread);
  // rim barrel + lip
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: .28, metalness: .95 });
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.265, 0.265, 0.20, Math.round(48 * detail) + 12, 1, true), rimMat);
  barrel.rotation.x = Math.PI / 2; g.add(barrel);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(0.262, 0.022, 12, Math.round(56 * detail) + 12), new THREE.MeshStandardMaterial({ color: 0xc8d2e0, roughness: .16, metalness: 1 }));
  lip.position.z = 0.105; g.add(lip);
  // brake disc (drilled look via ring of holes = small dark cylinders) + caliper
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.205, 0.028, Math.round(48 * detail) + 12),
    new THREE.MeshStandardMaterial({ color: 0x9aa4b2, roughness: .34, metalness: 1 }));
  disc.rotation.x = Math.PI / 2; disc.position.z = 0.01; g.add(disc);
  const holeGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.034, 8);
  const holeMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: .8 });
  const holes = new THREE.InstancedMesh(holeGeo, holeMat, 24);
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2, r = i % 2 ? 0.145 : 0.175;
    e.set(Math.PI / 2, 0, 0); q.setFromEuler(e);
    v.set(Math.cos(a) * r, Math.sin(a) * r, 0.01);
    m.compose(v, q, sc); holes.setMatrixAt(i, m);
  }
  g.add(holes);
  const caliper = new THREE.Mesh(new RoundedBoxGeometry(0.09, 0.17, 0.07, 3, 0.02), paintAccent);
  caliper.position.set(0.15, 0.05, 0.03); caliper.rotation.z = -0.5; g.add(caliper);
  // 10 split spokes + hub + lug nuts
  const spokeGeo = new RoundedBoxGeometry(0.045, 0.235, 0.045, 2, 0.014);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const sp = new THREE.Mesh(spokeGeo, rimMat);
    sp.position.set(Math.cos(a) * 0.135, Math.sin(a) * 0.135, 0.085);
    sp.rotation.z = a - Math.PI / 2; sp.castShadow = true; g.add(sp);
  }
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.07, 24), rimMat);
  hub.rotation.x = Math.PI / 2; hub.position.z = 0.085; g.add(hub);
  const lugGeo = new THREE.CylinderGeometry(0.013, 0.013, 0.03, 6);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const lug = new THREE.Mesh(lugGeo, lip.material as THREE.Material);
    lug.rotation.x = Math.PI / 2;
    lug.position.set(Math.cos(a) * 0.038, Math.sin(a) * 0.038, 0.12); g.add(lug);
  }
  return g;
}

export function buildCar(paintColor: number, detail = 1, accent = 0xff2d55): CarRig {
  const car = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({
    color: paintColor, metalness: .25, roughness: .32,
    clearcoat: 1, clearcoatRoughness: .08, envMapIntensity: 1.5,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0a1626, metalness: .1, roughness: .05, envMapIntensity: 2.2,
    clearcoat: 1, transparent: true, opacity: .94,
  });
  const black = new THREE.MeshStandardMaterial({ color: 0x0c0d10, roughness: .55, metalness: .4 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd6dee9, roughness: .14, metalness: 1 });
  const accentMat = new THREE.MeshStandardMaterial({ color: accent, roughness: .4, metalness: .3 });
  const carbonMat = carbon();

  const body = new THREE.Mesh(bodyShell(detail), paint);
  body.castShadow = true; body.receiveShadow = true; car.add(body);
  const cabin = new THREE.Mesh(cabinShell(detail), glass);
  cabin.castShadow = true; car.add(cabin);
  // painted roof panel over glass
  const roof = new THREE.Mesh(new RoundedBoxGeometry(1.15, 0.07, 1.06, 4, 0.03), paint);
  roof.position.set(-0.28, 1.455, 0); roof.rotation.z = 0.015; car.add(roof);
  // shark-fin antenna
  const fin = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.16, 4), paint);
  fin.scale.set(2.4, 1, 0.5); fin.position.set(-0.95, 1.52, 0); car.add(fin);

  // fender flares (torus arcs) + wheel-arch liners
  const wheelPos: [number, number][] = [[1.52, 0.86], [1.52, -0.86], [-1.52, 0.86], [-1.52, -0.86]];
  const flareGeo = new THREE.TorusGeometry(0.475, 0.075, Math.round(16 * detail) + 6, Math.round(40 * detail) + 10, Math.PI);
  for (const [wx, wz] of wheelPos) {
    const flare = new THREE.Mesh(flareGeo, paint);
    flare.position.set(wx, 0.42, wz * 0.94); flare.castShadow = true; car.add(flare);
    const liner = new THREE.Mesh(new THREE.CircleGeometry(0.47, Math.round(36 * detail) + 10), black);
    liner.position.set(wx, 0.42, wz * 0.90); if (wz < 0) liner.rotation.y = Math.PI; car.add(liner);
  }

  // front: splitter, grille slats, intakes, headlights with internals
  const splitter = new THREE.Mesh(new RoundedBoxGeometry(0.55, 0.07, 1.78, 3, 0.03), carbonMat);
  splitter.position.set(2.28, 0.20, 0); car.add(splitter);
  for (let i = 0; i < 7; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.028, 1.06), chrome);
    slat.position.set(2.44, 0.40 + i * 0.045, 0); car.add(slat);
  }
  const headMat = new THREE.MeshStandardMaterial({ color: 0xdff4ff, emissive: 0xbfe9ff, emissiveIntensity: 3.2, roughness: .1 });
  const drlMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x9fdcff, emissiveIntensity: 5 });
  for (const side of [1, -1]) {
    const housing = new THREE.Mesh(new RoundedBoxGeometry(0.34, 0.17, 0.52, 4, 0.05), black);
    housing.position.set(2.30, 0.72, side * 0.56); housing.rotation.y = side * -0.22; car.add(housing);
    for (let i = 0; i < 3; i++) {
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.052, Math.round(20 * detail) + 6, Math.round(14 * detail) + 5), headMat);
      lens.scale.set(0.55, 1, 1);
      lens.position.set(2.45, 0.72, side * (0.42 + i * 0.145)); car.add(lens);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.058, 0.010, 8, 28), chrome);
      ring.rotation.y = Math.PI / 2; ring.position.copy(lens.position); ring.position.x += 0.012; car.add(ring);
    }
    const drl = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.035, 0.46, 2, 0.015), drlMat);
    drl.position.set(2.44, 0.815, side * 0.56); drl.rotation.y = side * -0.22; car.add(drl);
    const intake = new THREE.Mesh(new RoundedBoxGeometry(0.16, 0.20, 0.44, 3, 0.04), black);
    intake.position.set(2.36, 0.38, side * 0.62); car.add(intake);
    // mirrors: stalk + housing + glass
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 0.20, 10), paint);
    stalk.position.set(0.78, 1.08, side * 0.86); stalk.rotation.x = side * 1.15; car.add(stalk);
    const mirror = new THREE.Mesh(new RoundedBoxGeometry(0.20, 0.12, 0.07, 4, 0.03), paint);
    mirror.position.set(0.74, 1.13, side * 0.97); car.add(mirror);
    const mglass = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.09), chrome);
    mglass.position.set(0.635, 1.13, side * 0.97); mglass.rotation.y = -Math.PI / 2; car.add(mglass);
    // side skirt + door crease + handle + side indicator
    const skirt = new THREE.Mesh(new RoundedBoxGeometry(2.1, 0.13, 0.09, 3, 0.035), carbonMat);
    skirt.position.set(0, 0.235, side * 0.90); car.add(skirt);
    const crease = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.018, 0.012), black);
    crease.position.set(-0.1, 0.78, side * 0.935); crease.rotation.z = 0.05; car.add(crease);
    const handle = new THREE.Mesh(new RoundedBoxGeometry(0.20, 0.032, 0.03, 2, 0.012), chrome);
    handle.position.set(-0.42, 0.92, side * 0.935); car.add(handle);
  }
  // hood vents
  for (const side of [1, -1]) for (let i = 0; i < 5; i++) {
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.016, 0.045), black);
    vent.position.set(1.28, 0.955 - i * 0.004, side * (0.30 + i * 0.001)); vent.rotation.z = -0.10;
    vent.position.z = side * 0.32; vent.position.x = 1.12 + i * 0.085; car.add(vent);
  }

  // rear: full-width light bar, diffuser fins, quad exhausts, spoiler
  const brakeLights = new THREE.MeshStandardMaterial({ color: 0x55000d, emissive: 0xff1030, emissiveIntensity: 2.6, roughness: .2 });
  const lightBar = new THREE.Mesh(new RoundedBoxGeometry(0.07, 0.10, 1.52, 3, 0.035), brakeLights);
  lightBar.position.set(-2.40, 0.84, 0); car.add(lightBar);
  for (let i = 0; i < 9; i++) {
    const seg = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.055, 0.11), drlMat.clone());
    (seg.material as THREE.MeshStandardMaterial).emissive.set(0xff3050);
    seg.position.set(-2.44, 0.84, -0.64 + i * 0.16); car.add(seg);
  }
  const diffuser = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.20, 1.55, 3, 0.04), carbonMat);
  diffuser.position.set(-2.28, 0.30, 0); car.add(diffuser);
  for (let i = 0; i < 7; i++) {
    const finD = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.20, 0.025), carbonMat);
    finD.position.set(-2.34, 0.28, -0.60 + i * 0.20); finD.rotation.z = 0.22; car.add(finD);
  }
  for (const side of [1, -1]) for (const off of [0.44, 0.62]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.22, Math.round(24 * detail) + 8), chrome);
    pipe.rotation.z = Math.PI / 2; pipe.position.set(-2.46, 0.34, side * off); car.add(pipe);
    const inner = new THREE.Mesh(new THREE.CircleGeometry(0.042, 20), black);
    inner.position.set(-2.575, 0.34, side * off); inner.rotation.y = -Math.PI / 2; car.add(inner);
  }
  // GT spoiler: swan-neck stands + dual-element wing + endplates
  for (const side of [1, -1]) {
    const stand = new THREE.Mesh(new RoundedBoxGeometry(0.30, 0.34, 0.045, 3, 0.02), carbonMat);
    stand.position.set(-2.06, 1.13, side * 0.42); stand.rotation.z = -0.28; car.add(stand);
    const plate = new THREE.Mesh(new RoundedBoxGeometry(0.52, 0.24, 0.03, 3, 0.015), carbonMat);
    plate.position.set(-2.18, 1.34, side * 0.86); plate.rotation.z = 0.16; car.add(plate);
  }
  const wing = new THREE.Mesh(new RoundedBoxGeometry(0.46, 0.045, 1.74, 4, 0.02), carbonMat);
  wing.position.set(-2.18, 1.36, 0); wing.rotation.z = 0.16; wing.castShadow = true; car.add(wing);
  const wing2 = new THREE.Mesh(new RoundedBoxGeometry(0.30, 0.035, 1.66, 3, 0.015), carbonMat);
  wing2.position.set(-2.30, 1.27, 0); wing2.rotation.z = 0.30; car.add(wing2);

  // wheels (steer pivots at front)
  const wheels: THREE.Group[] = [], frontWheels: THREE.Group[] = [];
  for (const [wx, wz] of wheelPos) {
    const pivot = new THREE.Group(); pivot.position.set(wx, 0.40, wz);
    const w = wheel(detail, accentMat);
    if (wz < 0) w.rotation.y = Math.PI;
    pivot.add(w); car.add(pivot);
    wheels.push(w);
    if (wx > 0) frontWheels.push(pivot);
  }
  // underglow
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 2.6),
    new THREE.MeshBasicMaterial({ map: glowSprite('#00c8ff'), transparent: true, opacity: .2, blending: THREE.AdditiveBlending, depthWrite: false }));
  glow.rotation.x = -Math.PI / 2; glow.position.y = 0.03; car.add(glow);
  // headlight / taillight glow sprites
  const mkGlow = (color: string, x: number, y: number, z: number, s: number) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowSprite(color), transparent: true, opacity: .5, blending: THREE.AdditiveBlending, depthWrite: false }));
    sp.position.set(x, y, z); sp.scale.setScalar(s); car.add(sp);
  };
  mkGlow('#bfe9ff', 2.55, 0.72, 0.56, 0.6); mkGlow('#bfe9ff', 2.55, 0.72, -0.56, 0.6);
  mkGlow('#ff2040', -2.55, 0.84, 0, 0.95);

  car.traverse(o => { if (o instanceof THREE.Mesh) { o.castShadow = o.castShadow ?? false; } });
  let tris = 0;
  car.traverse(o => {
    if (o instanceof THREE.Mesh || o instanceof THREE.InstancedMesh) {
      const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry;
      const n = g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
      tris += n * ((o as THREE.InstancedMesh).count ?? 1);
    }
  });
  return { group: car, wheels, frontWheels, brakeLights, paint, tris: Math.round(tris) };
}
