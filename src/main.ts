import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { buildCar, type CarRig } from './car';
import { roadMaps, facadeMaps, neonSign, glowSprite } from './textures';

// ============================ renderer / scene ============================
const canvas = document.getElementById('game') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x0a1024, 0.0078);
const camera = new THREE.PerspectiveCamera(64, innerWidth / innerHeight, 0.1, 900);

// procedural night-city environment for PBR reflections (mini HDRI substitute)
{
  const envScene = new THREE.Scene();
  const geo = new THREE.SphereGeometry(50, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: `varying vec3 vP;
      void main(){ float h=normalize(vP).y;
        vec3 c=mix(vec3(0.10,0.06,0.16),vec3(0.015,0.03,0.10),smoothstep(-0.1,0.65,h));
        c+=vec3(1.0,0.35,0.65)*pow(max(0.0,1.0-abs(h+0.02)*4.5),3.0)*0.28;   // neon horizon band
        c+=vec3(0.0,0.75,1.0)*pow(max(0.0,1.0-abs(h-0.10)*5.0),3.0)*0.24;
        c+=vec3(1.0,0.75,0.4)*pow(max(0.0,dot(normalize(vP),normalize(vec3(0.5,0.25,-0.8)))),24.0)*1.4; // city glow spot
        gl_FragColor=vec4(c,1.0); }`,
  });
  envScene.add(new THREE.Mesh(geo, mat));
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0.04).texture;
  // visible sky dome = same shader, larger
  const sky = new THREE.Mesh(new THREE.SphereGeometry(760, 40, 20), mat.clone());
  (sky.material as THREE.ShaderMaterial).fog = false;
  scene.add(sky);
}

// stars + moon
{
  const n = 1400, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, e = Math.random() * 0.9 + 0.12, r = 700;
    pos.set([Math.cos(a) * Math.cos(e) * r, Math.sin(e) * r, Math.sin(a) * Math.cos(e) * r], i * 3);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xcfe6ff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: .8 }));
  scene.add(stars);
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowSprite('#e8f2ff'), fog: false, transparent: true, opacity: .95 }));
  moon.position.set(-260, 300, -620); moon.scale.setScalar(90); scene.add(moon);
}

// lights
scene.add(new THREE.HemisphereLight(0x35508a, 0x0a0c14, 0.85));
const moonLight = new THREE.DirectionalLight(0x9fc4ff, 1.15);
moonLight.position.set(-40, 70, -30);
moonLight.castShadow = true;
moonLight.shadow.mapSize.set(2048, 2048);
moonLight.shadow.camera.left = -45; moonLight.shadow.camera.right = 45;
moonLight.shadow.camera.top = 60; moonLight.shadow.camera.bottom = -30;
moonLight.shadow.camera.far = 220; moonLight.shadow.bias = -0.0004;
moonLight.shadow.radius = 4;
scene.add(moonLight, moonLight.target);
const neonPink = new THREE.PointLight(0xff2d95, 110, 75, 1.9); neonPink.position.set(-16, 9, -38); scene.add(neonPink);
const neonCyan = new THREE.PointLight(0x00c8ff, 110, 75, 1.9); neonCyan.position.set(16, 9, -70); scene.add(neonCyan);

// ============================ road + wet reflection ============================
const ROAD_W = 22, SEG = 44, NSEG = 13;
const rm = roadMaps();
rm.map.repeat.set(1, 90); rm.normalMap.repeat.set(6, 360); rm.roughnessMap.repeat.set(2, 180);
const roadMat = new THREE.MeshStandardMaterial({
  map: rm.map, normalMap: rm.normalMap, normalScale: new THREE.Vector2(0.55, 0.55),
  roughnessMap: rm.roughnessMap, roughness: 1, metalness: .08,
  envMapIntensity: 1.35, transparent: true, opacity: 0.86,
});
const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_W, 900), roadMat);
road.rotation.x = -Math.PI / 2; road.position.z = -380; road.receiveShadow = true; scene.add(road);
// planar mirror under the translucent wet asphalt = real wet reflection
const reflector = new Reflector(new THREE.PlaneGeometry(ROAD_W, 900), {
  clipBias: 0.003, textureWidth: 1024, textureHeight: 1024, color: 0x8a97ad,
});
reflector.rotation.x = -Math.PI / 2; reflector.position.set(0, -0.035, -380); scene.add(reflector);
// sidewalks / shoulders
const shoulderMat = new THREE.MeshStandardMaterial({ color: 0x11141d, roughness: .38, metalness: .1, envMapIntensity: .9 });
for (const side of [1, -1]) {
  const sh = new THREE.Mesh(new THREE.PlaneGeometry(9, 900), shoulderMat);
  sh.rotation.x = -Math.PI / 2; sh.position.set(side * (ROAD_W / 2 + 4.5), 0.012, -380);
  sh.receiveShadow = true; scene.add(sh);
  // guardrail: posts instanced + twin rails
  const railMat = new THREE.MeshStandardMaterial({ color: 0xaeb9c9, roughness: .3, metalness: .95 });
  for (const h of [0.55, 0.82]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.16, 900), railMat);
    rail.position.set(side * (ROAD_W / 2 + 0.55), h, -380); scene.add(rail);
  }
  const postGeo = new THREE.BoxGeometry(0.12, 0.85, 0.12);
  const posts = new THREE.InstancedMesh(postGeo, railMat, 150);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < 150; i++) { m4.setPosition(side * (ROAD_W / 2 + 0.62), 0.42, 30 - i * 6); posts.setMatrixAt(i, m4); }
  scene.add(posts);
  // reflective delineators
  const delGeo = new THREE.BoxGeometry(0.09, 0.14, 0.03);
  const delMat = new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff3040, emissiveIntensity: 2.4 });
  const dels = new THREE.InstancedMesh(delGeo, delMat, 75);
  for (let i = 0; i < 75; i++) { m4.setPosition(side * (ROAD_W / 2 + 0.48), 0.84, 30 - i * 12); dels.setMatrixAt(i, m4); }
  scene.add(dels);
}

// ============================ city segments ============================
const facades = [facadeMaps(222), facadeMaps(258), facadeMaps(200), facadeMaps(285), facadeMaps(175)];
const buildingMats = facades.map(f => new THREE.MeshStandardMaterial({
  map: f.map, emissiveMap: f.emissiveMap, emissive: 0xffffff, emissiveIntensity: 0.72,
  roughness: .82, metalness: .08,
}));
const roofMat = new THREE.MeshStandardMaterial({ color: 0x0b0e16, roughness: .9 });
const signs: [string, string][] = [
  ['NEON', '#00e5ff'], ['TOKYO', '#ff2d95'], ['RAMEN', '#ffb300'], ['HOTEL', '#37ff9a'],
  ['CLUB 9', '#b26bff'], ['24H', '#ff5030'], ['BAR', '#00ffc8'], ['DRIFT', '#ff2d55'],
  ['ARCADE', '#4d7cff'], ['SUSHI', '#ff8ac2'],
];
const signMats = signs.map(([t, c]) => new THREE.MeshBasicMaterial({ map: neonSign(t, c), toneMapped: false }));
const poleMat = new THREE.MeshStandardMaterial({ color: 0x232833, roughness: .45, metalness: .85 });
const lampMat = new THREE.MeshStandardMaterial({ color: 0xfff2d8, emissive: 0xffd9a0, emissiveIntensity: 6 });
const coneMat = new THREE.MeshBasicMaterial({
  color: 0xffc98a, transparent: true, opacity: 0.032, blending: THREE.AdditiveBlending,
  depthWrite: false, side: THREE.DoubleSide, fog: false,
});
const gantryMat = new THREE.MeshStandardMaterial({ color: 0x1a2030, roughness: .5, metalness: .8 });
const gantrySignMat = new THREE.MeshBasicMaterial({ map: neonSign('NEON CITY →', '#37ff9a'), toneMapped: false });

const beacons: THREE.Mesh[] = [];
let seed = 31; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

function makeSegment(idx: number): THREE.Group {
  const g = new THREE.Group();
  for (const side of [1, -1]) {
    let z = -SEG / 2;
    while (z < SEG / 2 - 6) {
      const w = 9 + rnd() * 9, d = 9 + rnd() * 7, h = 16 + rnd() * 46;
      const b = new THREE.Mesh(new THREE.BoxGeometry(d, h, w),
        [buildingMats[(rnd() * 5) | 0], buildingMats[(rnd() * 5) | 0], roofMat, roofMat,
         buildingMats[(rnd() * 5) | 0], buildingMats[(rnd() * 5) | 0]]);
      b.position.set(side * (ROAD_W / 2 + 8.5 + d / 2 + rnd() * 5), h / 2, z + w / 2);
      g.add(b);
      // rooftop water tower / AC boxes / antenna with blinking beacon on some
      if (rnd() < .5) {
        const ac = new THREE.Mesh(new RoundedBoxGeometry(2.2, 1.1, 1.6, 2, .08), poleMat);
        ac.position.set(b.position.x + (rnd() - .5) * 3, h + .55, b.position.z + (rnd() - .5) * 3); g.add(ac);
      }
      if (rnd() < .34) {
        const ant = new THREE.Mesh(new THREE.CylinderGeometry(.05, .09, 6.5, 6), poleMat);
        ant.position.set(b.position.x, h + 3.2, b.position.z); g.add(ant);
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(.17, 10, 8),
          new THREE.MeshBasicMaterial({ color: 0xff2038 }));
        beacon.position.set(b.position.x, h + 6.5, b.position.z); beacons.push(beacon); g.add(beacon);
      }
      // neon sign facing road
      if (rnd() < .62) {
        const s = new THREE.Mesh(new THREE.PlaneGeometry(7.5, 2.35), signMats[(rnd() * signMats.length) | 0]);
        s.position.set(side * (ROAD_W / 2 + 8.2), 5.5 + rnd() * 13, z + w / 2);
        s.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
        g.add(s);
        const back = new THREE.Mesh(new THREE.BoxGeometry(.18, 2.6, 7.8), gantryMat);
        back.position.set(side * (ROAD_W / 2 + 8.45), s.position.y, s.position.z); g.add(back);
      }
      z += w + 1.5 + rnd() * 3;
    }
    // streetlights every ~14.6m alternating
    for (let i = 0; i < 3; i++) {
      const lz = -SEG / 2 + 7 + i * 15 + (side > 0 ? 7 : 0);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(.07, .11, 7.6, 12), poleMat);
      pole.position.set(side * (ROAD_W / 2 + 1.4), 3.8, lz); pole.castShadow = true; g.add(pole);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(.05, .05, 2.6, 10), poleMat);
      arm.rotation.z = Math.PI / 2.25 * side; arm.position.set(side * (ROAD_W / 2 + 0.55), 7.55, lz); g.add(arm);
      const head = new THREE.Mesh(new RoundedBoxGeometry(.85, .14, .34, 2, .05), lampMat);
      head.position.set(side * (ROAD_W / 2 - 0.5), 7.85, lz); g.add(head);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(3.4, 7.8, 24, 1, true), coneMat);
      cone.position.set(side * (ROAD_W / 2 - 0.5), 3.95, lz); g.add(cone);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowSprite('#ffd9a0'), transparent: true, opacity: .5, blending: THREE.AdditiveBlending, depthWrite: false }));
      halo.position.copy(head.position); halo.scale.setScalar(2.1); g.add(halo);
    }
  }
  // overhead gantry every 3rd segment
  if (idx % 3 === 0) {
    for (const side of [1, -1]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(.22, .28, 8.6, 14), gantryMat);
      leg.position.set(side * (ROAD_W / 2 + 1.1), 4.3, 0); leg.castShadow = true; g.add(leg);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(ROAD_W + 3, .55, .55), gantryMat);
    beam.position.y = 8.6; g.add(beam);
    const beam2 = new THREE.Mesh(new THREE.BoxGeometry(ROAD_W + 3, .3, .3), gantryMat);
    beam2.position.y = 7.75; g.add(beam2);
    for (let i = 0; i < 9; i++) {
      const diag = new THREE.Mesh(new THREE.CylinderGeometry(.06, .06, 1.25, 8), gantryMat);
      diag.position.set(-ROAD_W / 2 + 1.4 + i * 2.55, 8.18, 0); diag.rotation.z = i % 2 ? .8 : -.8; g.add(diag);
    }
    const board = new THREE.Mesh(new THREE.PlaneGeometry(11, 2.1), gantrySignMat);
    board.position.set(0, 7.1, .32); g.add(board);
    const boardBack = new THREE.Mesh(new THREE.BoxGeometry(11.3, 2.4, .18), gantryMat);
    boardBack.position.set(0, 7.1, .18); g.add(boardBack);
  }
  return g;
}
const segments: THREE.Group[] = [];
for (let i = 0; i < NSEG; i++) {
  const s = makeSegment(i);
  s.position.z = 26 - i * SEG;
  scene.add(s); segments.push(s);
}

// rain (stretched points, recycled in a box around camera)
const RAIN = 5200;
const rainPos = new Float32Array(RAIN * 3);
for (let i = 0; i < RAIN; i++) rainPos.set([(Math.random() - .5) * 70, Math.random() * 42, 18 - Math.random() * 130], i * 3);
const rainGeo = new THREE.BufferGeometry();
rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
const rain = new THREE.Points(rainGeo, new THREE.PointsMaterial({
  color: 0xaaccee, size: .09, transparent: true, opacity: .32,
  blending: THREE.AdditiveBlending, depthWrite: false,
}));
scene.add(rain);
// wheel spray
const SPRAY = 700, sprayPos = new Float32Array(SPRAY * 3), sprayVel = new Float32Array(SPRAY * 3);
const sprayGeo = new THREE.BufferGeometry();
sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3));
const spray = new THREE.Points(sprayGeo, new THREE.PointsMaterial({
  color: 0xbfd8ee, size: .17, transparent: true, opacity: .4,
  blending: THREE.AdditiveBlending, depthWrite: false,
}));
scene.add(spray);

// ============================ cars ============================
const PAINTS = [0xd90429, 0x0066ff, 0xff7a00, 0x12c95e, 0xb26bff, 0xf2f4f8, 0x111318, 0xffd60a];
let paintIdx = 0;
const player: CarRig = buildCar(PAINTS[0], 1);
player.group.rotation.y = Math.PI / 2; // model front +X -> world -Z (driving direction)
scene.add(player.group);
console.info(`[NeonVelocity] hero car triangles: ${player.tris.toLocaleString()}`);
const headlight = new THREE.SpotLight(0xcfeaff, 900, 95, 0.46, 0.55, 1.6);
headlight.position.set(0, 1.0, -2.2); scene.add(headlight, headlight.target);
headlight.target.position.set(0, 0, -42);
const tailGlow = new THREE.PointLight(0xff2038, 10, 11, 1.8);
tailGlow.position.set(0, 0.9, 2.6); scene.add(tailGlow);

interface Traffic { rig: CarRig; lane: number; z: number; speed: number; passed: boolean; }
const LANES = [-8.4, -4.2, 0, 4.2, 8.4];
const traffic: Traffic[] = [];
const trafficPaints = [0x8a93a5, 0x2b4c8c, 0x6e1423, 0x14532d, 0x3f3f46, 0x7c4a12, 0x1e3a5f, 0x581c87];
for (let i = 0; i < 9; i++) {
  const rig = buildCar(trafficPaints[i % trafficPaints.length], 0.3, 0xffb300);
  rig.group.rotation.y = Math.PI / 2;
  scene.add(rig.group);
  traffic.push({ rig, lane: LANES[(Math.random() * 5) | 0], z: -70 - i * 46 - Math.random() * 30, speed: 11 + Math.random() * 8, passed: false });
}
console.info(`[NeonVelocity] traffic car triangles: ${traffic[0].rig.tris.toLocaleString()} (LOD 0.3)`);

// ============================ post-processing ============================
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.5, 0.55, 0.82);
composer.addPass(bloom);
const gradePass = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uSpeed: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime; uniform float uSpeed; varying vec2 vUv;
    void main(){
      vec2 c = vUv - 0.5; float r2 = dot(c,c);
      // chromatic aberration + radial speed blur (cheap motion-blur feel)
      vec2 dir = c * (0.0035 + uSpeed*0.010);
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + dir).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - dir).b;
      if (uSpeed > 0.02) {
        vec3 acc = col;
        for (int i = 1; i <= 4; i++) acc += texture2D(tDiffuse, vUv - c * uSpeed * 0.015 * float(i)).rgb;
        col = acc / 5.0;
      }
      // teal-orange night grade
      col = mix(col, col * vec3(0.94, 1.03, 1.12), 0.55);
      col += vec3(0.012, 0.02, 0.045) * (1.0 - smoothstep(0.0, 0.55, length(col))); // lifted blue shadows
      col *= 1.0 - r2 * 0.85; // vignette
      float grain = fract(sin(dot(vUv * (uTime+13.0), vec2(12.9898,78.233))) * 43758.5453);
      col += (grain - 0.5) * 0.015;
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composer.addPass(gradePass);
const smaa = new SMAAPass();
composer.addPass(smaa);
composer.addPass(new OutputPass());

// ============================ quality scaling ============================
const isMobile = matchMedia('(pointer: coarse)').matches;
let pixelRatio = Math.min(devicePixelRatio || 1, isMobile ? 1.5 : 1.75);
let qualityTier = 2; // 2 ultra, 1 high, 0 smooth
const _qp = new URLSearchParams(location.search);
if (_qp.has('q')) qualityTier = Math.max(0, Math.min(2, +_qp.get('q')!));
if (_qp.has('pr')) pixelRatio = Math.max(0.35, +_qp.get('pr')!);
function applySize() {
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
function applyTier() {
  reflector.visible = qualityTier >= 1;
  roadMat.opacity = qualityTier >= 1 ? 0.86 : 1;
  bloom.enabled = qualityTier >= 1;
  bloom.strength = qualityTier === 2 ? 0.5 : 0.4;
  smaa.enabled = qualityTier >= 1;
  renderer.shadowMap.enabled = qualityTier >= 1;
  moonLight.castShadow = qualityTier >= 1;
  rain.visible = qualityTier >= 1;
  scene.traverse(o => { if (o instanceof THREE.Mesh && o.material) (o.material as THREE.Material).needsUpdate = true; });
}
applySize(); applyTier();
addEventListener('resize', applySize);

// ============================ game state / input ============================
const $ = (id: string) => document.getElementById(id)!;
const shot = new URLSearchParams(location.search).has('shot');
let state: 'menu' | 'race' | 'pause' | 'over' = 'menu';
let speed = 0, steer = 0, playerX = 0, score = 0, combo = 1, hull = 3, nitro = 1;
let distance = 0, invuln = 0, camMode = 0, menuAngle = 0, shake = 0, best = +(localStorage.getItem('nv-best') || 0);
const keys = new Set<string>();
addEventListener('keydown', e => {
  keys.add(e.code);
  if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  if (e.code === 'KeyC') camMode = (camMode + 1) % 3;
  if (['ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', e => keys.delete(e.code));
let dragX: number | null = null;
canvas.addEventListener('pointerdown', e => { dragX = e.clientX; });
addEventListener('pointermove', e => {
  if (dragX !== null && state === 'race') { playerX += (e.clientX - dragX) * 0.012; dragX = e.clientX; }
});
addEventListener('pointerup', () => dragX = null);
const touchState: Record<string, boolean> = {};
for (const [id, k] of [['t-left', 'left'], ['t-right', 'right'], ['t-gas', 'gas'], ['t-brake', 'brake'], ['t-nitro', 'nitro']] as const) {
  const el = $(id);
  el.addEventListener('pointerdown', e => { e.preventDefault(); touchState[k] = true; });
  el.addEventListener('pointerup', () => touchState[k] = false);
  el.addEventListener('pointerleave', () => touchState[k] = false);
}
const paintsEl = $('paints');
PAINTS.forEach((c, i) => {
  const b = document.createElement('button');
  b.className = 'paint' + (i === 0 ? ' sel' : '');
  b.style.background = `radial-gradient(circle at 32% 30%, #ffffff88, transparent 42%), #${c.toString(16).padStart(6, '0')}`;
  b.onclick = () => {
    paintIdx = i; player.paint.color.set(c);
    paintsEl.querySelectorAll('.paint').forEach((p, j) => p.classList.toggle('sel', j === i));
  };
  paintsEl.appendChild(b);
});
if (best) $('best').textContent = `BEST ${best.toLocaleString()}`;

let toastTimer = 0;
function toast(msg: string) {
  const t = $('toast'); t.textContent = msg; t.style.opacity = '1';
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => t.style.opacity = '0', 1150);
}
function startRace() {
  state = 'race'; speed = 0; playerX = 0; score = 0; combo = 1; hull = 3; nitro = 1; distance = 0; invuln = 0;
  traffic.forEach((t, i) => { t.z = -80 - i * 48 - Math.random() * 26; t.lane = LANES[(Math.random() * 5) | 0]; t.passed = false; });
  $('menu').classList.add('hidden'); $('gameover').classList.add('hidden');
  $('hud').classList.remove('hidden');
  if (isMobile) $('touch').classList.remove('hidden');
  toast('GO!');
}
function gameOver() {
  state = 'over';
  best = Math.max(best, Math.floor(score)); localStorage.setItem('nv-best', String(best));
  $('final-stats').innerHTML = `Score <b>${Math.floor(score).toLocaleString()}</b> · Distance <b>${(distance / 1000).toFixed(2)} km</b><br/>Best <b>${best.toLocaleString()}</b>`;
  $('gameover').classList.remove('hidden');
  $('touch').classList.add('hidden');
}
function togglePause() {
  if (state === 'race') { state = 'pause'; toast('PAUSED — P to resume'); }
  else if (state === 'pause') { state = 'race'; toast('GO!'); }
}
$('start').onclick = startRace;
$('restart').onclick = startRace;
$('pause-btn').onclick = togglePause;

// engine audio (synthesized, starts on user gesture)
let audio: { ctx: AudioContext; osc: OscillatorNode; osc2: OscillatorNode; gain: GainNode } | null = null;
function ensureAudio() {
  if (audio) return;
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator(); osc.type = 'sawtooth';
    const osc2 = ctx.createOscillator(); osc2.type = 'square';
    const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 900;
    const gain = ctx.createGain(); gain.gain.value = 0;
    osc.connect(filter); osc2.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc2.start();
    audio = { ctx, osc, osc2, gain };
  } catch { /* no audio */ }
}
$('start').addEventListener('click', ensureAudio);
$('restart').addEventListener('click', ensureAudio);

// ============================ main loop ============================
let lastT = performance.now();
let fpsEMA = 60, adaptTimer = 0, elapsed = 0;
const camTarget = new THREE.Vector3(), camPos = new THREE.Vector3(7, 2.6, 8);
function animate() {
  requestAnimationFrame(animate);
  const nowT = performance.now(); const dt = Math.min((nowT - lastT) / 1000, 0.05); lastT = nowT;
  elapsed += dt;
  const racing = state === 'race';
  const gas = keys.has('KeyW') || keys.has('ArrowUp') || touchState.gas || shot;
  const brake = keys.has('KeyS') || keys.has('ArrowDown') || keys.has('Space') || touchState.brake;
  const left = keys.has('KeyA') || keys.has('ArrowLeft') || touchState.left;
  const right = keys.has('KeyD') || keys.has('ArrowRight') || touchState.right;
  const wantNitro = (keys.has('ShiftLeft') || keys.has('ShiftRight') || touchState.nitro) && nitro > 0.02;

  if (racing) {
    const topSpeed = wantNitro ? 74 : 54;
    if (gas) speed += (wantNitro ? 21 : 13.5) * dt * (1 - speed / (topSpeed * 1.25));
    else speed -= 7 * dt;
    if (brake) speed -= 30 * dt;
    speed = THREE.MathUtils.clamp(speed, 0, topSpeed);
    if (wantNitro && gas) nitro = Math.max(0, nitro - dt * 0.34);
    else nitro = Math.min(1, nitro + dt * 0.055);
    const steerTarget = (left ? -1 : 0) + (right ? 1 : 0);
    steer += (steerTarget - steer) * Math.min(1, dt * 9);
    playerX += steer * dt * (7.5 + speed * 0.14);
    playerX = THREE.MathUtils.clamp(playerX, -9.2, 9.2);
    distance += speed * dt;
    score += speed * dt * 1.7 * combo;
    invuln = Math.max(0, invuln - dt);
    player.brakeLights.emissiveIntensity = brake ? 6.5 : 2.6;
  } else if (state === 'menu') {
    speed = THREE.MathUtils.lerp(speed, 14, dt); // slow city cruise behind menu
  } else {
    speed = THREE.MathUtils.lerp(speed, 0, dt * 2);
  }

  // world motion (player stays near origin, city streams past)
  const move = speed * dt;
  rm.map.offset.y += move / 10; // texture repeat 90 over 900m -> 10m per tile
  for (const s of segments) {
    s.position.z += move;
    if (s.position.z - SEG / 2 > 34) s.position.z -= SEG * NSEG;
  }
  neonPink.position.z = -38 + Math.sin(elapsed * .13) * 26;
  neonCyan.position.z = -70 + Math.cos(elapsed * .11) * 26;
  const beaconOn = Math.sin(elapsed * 3.2) > 0; for (const b of beacons) b.visible = beaconOn;

  // traffic
  for (const t of traffic) {
    const rel = speed - t.speed;
    t.z += rel * dt;
    if (t.z > 26) { // respawn far ahead, avoid stacking same lane near others
      t.z = -520 - Math.random() * 90;
      t.lane = LANES[(Math.random() * 5) | 0];
      t.speed = 11 + Math.random() * 9; t.passed = false;
    }
    if (t.z < -640) { t.z = -120 - Math.random() * 60; t.passed = false; }
    t.rig.group.position.set(t.lane, 0, t.z);
    for (const w of t.rig.wheels) w.rotation.z -= (t.speed * dt) / 0.40;
    if (racing && !t.passed && t.z > 2.6) {
      t.passed = true;
      const lateral = Math.abs(t.lane - playerX);
      if (lateral > 1.95 && lateral < 3.6 && speed > 24) {
        combo = Math.min(9, combo + 1);
        const bonus = 250 * combo; score += bonus; nitro = Math.min(1, nitro + .14);
        toast(`NEAR MISS +${bonus}  ×${combo}`);
      }
    }
    if (racing && invuln <= 0 && Math.abs(t.z) < 4.35 && Math.abs(t.lane - playerX) < 1.92 && speed > 6) {
      hull--; invuln = 1.6; combo = 1; shake = 1; speed *= 0.42;
      toast(hull > 0 ? `CRASH! HULL ${'♥'.repeat(hull)}` : 'WRECKED');
      if (hull <= 0) gameOver();
    }
  }

  // player pose: lean, pitch, wheel spin/steer, invuln blink
  player.group.position.set(playerX, 0, 0);
  player.group.rotation.z = -steer * 0.045;
  player.group.rotation.x = THREE.MathUtils.lerp(player.group.rotation.x, (gas ? -0.012 : 0.01) + (brake ? 0.02 : 0), dt * 5);
  player.group.visible = invuln <= 0 || Math.sin(elapsed * 26) > -0.2;
  for (const w of player.wheels) w.rotation.z -= (speed * dt) / 0.40;
  for (const p of player.frontWheels) p.rotation.y = -steer * 0.34;
  headlight.position.x = playerX; headlight.target.position.x = playerX + steer * 4;
  tailGlow.position.x = playerX;

  // rain + spray
  if (rain.visible) {
    const p = rainGeo.attributes.position.array as Float32Array;
    for (let i = 0; i < RAIN; i++) {
      p[i * 3 + 1] -= dt * 34; p[i * 3 + 2] += move * 0.92;
      if (p[i * 3 + 1] < 0) p[i * 3 + 1] = 42;
      if (p[i * 3 + 2] > 20) p[i * 3 + 2] -= 132;
    }
    rainGeo.attributes.position.needsUpdate = true;
  }
  {
    const p = sprayPos;
    for (let i = 0; i < SPRAY; i++) {
      sprayVel[i * 3 + 1] -= dt * 7;
      p[i * 3] += sprayVel[i * 3] * dt; p[i * 3 + 1] += sprayVel[i * 3 + 1] * dt;
      p[i * 3 + 2] += (sprayVel[i * 3 + 2] + speed * 0.82) * dt;
      if (p[i * 3 + 1] < 0.02 || p[i * 3 + 2] > 16) {
        const side = Math.random() < .5 ? -0.86 : 0.86;
        p[i * 3] = playerX + side; p[i * 3 + 1] = 0.12; p[i * 3 + 2] = 1.6;
        sprayVel[i * 3] = (Math.random() - .5) * 1.6 + side * 1.1;
        sprayVel[i * 3 + 1] = 1 + Math.random() * 2.4 * (speed / 54);
        sprayVel[i * 3 + 2] = 2.5 + Math.random() * 3;
      }
    }
    sprayGeo.attributes.position.needsUpdate = true;
    (spray.material as THREE.PointsMaterial).opacity = THREE.MathUtils.clamp(speed / 130, 0, .42);
  }

  // camera
  shake = Math.max(0, shake - dt * 2.4);
  const shX = (Math.random() - .5) * shake * .5, shY = (Math.random() - .5) * shake * .35;
  if (state === 'menu' && !shot) {
    menuAngle += dt * 0.24;
    camPos.set(Math.sin(menuAngle) * 8.6, 2.3 + Math.sin(elapsed * .5) * .5, Math.cos(menuAngle) * 8.6);
    camera.position.lerp(camPos, Math.min(1, dt * 3));
    camera.lookAt(0, 0.75, 0);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 52, dt * 3);
  } else {
    const modes: [number, number, number][] = [[0, 3.1, 9.4], [0, 1.55, 6.2], [0, 5.6, 13.5]];
    const [mx, my, mz] = shot ? [4.9, 1.95, 7.6] : modes[camMode];
    camPos.set(playerX * 0.72 + mx, my, mz);
    camera.position.lerp(camPos, Math.min(1, dt * (shot ? 10 : 4.2)));
    camera.position.x += shX; camera.position.y += shY;
    camTarget.set(playerX * 0.9, 1.05, shot ? -3.5 : -16);
    camera.lookAt(camTarget);
    const targetFov = 62 + (speed / 74) * 15 + (wantNitro && gas ? 5 : 0);
    camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, dt * 3.2);
  }
  camera.updateProjectionMatrix();
  gradePass.uniforms.uTime.value = elapsed;
  gradePass.uniforms.uSpeed.value = racing ? THREE.MathUtils.clamp((speed - 30) / 55, 0, 1) : 0;

  // audio
  if (audio) {
    const rpm = 55 + speed * 3.4 + (gas ? 26 : 0);
    audio.osc.frequency.value = rpm; audio.osc2.frequency.value = rpm * 0.5 + 2;
    audio.gain.gain.value = racing ? 0.028 + speed / 74 * 0.05 : 0.012;
  }

  // HUD
  if (racing || state === 'pause') {
    $('score').textContent = Math.floor(score).toLocaleString();
    $('combo').textContent = '×' + combo;
    $('hull').textContent = '♥'.repeat(Math.max(0, hull)) + '♡'.repeat(3 - Math.max(0, hull));
    $('speed').textContent = String(Math.round(speed * 3.6));
    ($('nitro') as HTMLElement).style.width = (nitro * 100).toFixed(1) + '%';
  }

  // adaptive quality: dynamic resolution first, then tier drops — target 60fps
  if (dt > 0) fpsEMA = fpsEMA * 0.96 + (1 / dt) * 0.04;
  adaptTimer += dt;
  if (adaptTimer > 1.6 && !shot) {
    adaptTimer = 0;
    const maxPR = Math.min(devicePixelRatio || 1, isMobile ? 1.5 : 1.75);
    if (fpsEMA < 47 && pixelRatio > 0.62) { pixelRatio = Math.max(0.62, pixelRatio - 0.18); applySize(); }
    else if (fpsEMA < 40 && qualityTier > 0) { qualityTier--; applyTier(); }
    else if (fpsEMA > 58 && pixelRatio < maxPR) { pixelRatio = Math.min(maxPR, pixelRatio + 0.12); applySize(); }
    else if (fpsEMA > 59 && qualityTier < 2 && pixelRatio >= maxPR - 0.01) { qualityTier++; applyTier(); }
  }
  $('fps').textContent = `${Math.round(fpsEMA)} · ${['SMOOTH', 'HIGH', 'ULTRA'][qualityTier]}`;

  composer.render();
}
animate();
$('loading').style.display = 'none';
if (shot) { startRace(); speed = 46; }
(window as unknown as { __nv: object }).__nv = { renderer, scene, camera, player, traffic };
