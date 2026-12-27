import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { CARS, loadCar, cloneCar, type CarRig } from './cars';
import { createEnvironment, type BiomeName } from './environment';
import { roadMaps } from './textures';
import { createVehicle, stepVehicle, guardrailContact, type VehicleState } from './physics';
import { createProps } from './props';

// ============================ renderer / scene ============================
const canvas = document.getElementById('game') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.08, 1600);
const env = createEnvironment(scene, renderer);
const props = createProps(scene);

// ============================ road ============================
const ROAD_W = 15;
const rm = roadMaps();
rm.map.repeat.set(1, 38); rm.normalMap.repeat.set(3, 114); rm.roughnessMap.repeat.set(1, 38);
const roadMat = new THREE.MeshStandardMaterial({
  map: rm.map, normalMap: rm.normalMap, normalScale: new THREE.Vector2(0.5, 0.5),
  roughnessMap: rm.roughnessMap, roughness: 1, metalness: 0.04,
  envMapIntensity: 0.55, transparent: true,
});
const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_W, 912), roadMat);
road.rotation.x = -Math.PI / 2; road.position.z = -400; road.receiveShadow = true; scene.add(road);
// planar mirror under translucent asphalt, only in wet biomes
const reflector = new Reflector(new THREE.PlaneGeometry(ROAD_W, 912), {
  clipBias: 0.003, textureWidth: 1024, textureHeight: 1024, color: 0x9fb2c4,
});
reflector.rotation.x = -Math.PI / 2; reflector.position.set(0, -0.03, -400);
reflector.visible = false; scene.add(reflector);

// ============================ post-processing ============================
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.32, 0.5, 0.86);
composer.addPass(bloom);
const gradePass = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uSpeed: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime; uniform float uSpeed; varying vec2 vUv;
    void main(){
      vec2 c = vUv - 0.5; float r2 = dot(c,c);
      vec2 dir = c * (0.0016 + uSpeed*0.006);
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + dir).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - dir).b;
      if (uSpeed > 0.02) {
        vec3 acc = col;
        for (int i = 1; i <= 4; i++) acc += texture2D(tDiffuse, vUv - c * uSpeed * 0.012 * float(i)).rgb;
        col = acc / 5.0;
      }
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(lum), col, 1.14);               // daylight saturation
      col *= vec3(1.03, 1.0, 0.97);                  // warm sun grade
      col *= 1.0 - r2 * 0.55;                        // gentle vignette
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composer.addPass(gradePass);
const smaa = new SMAAPass();
composer.addPass(smaa);
composer.addPass(new OutputPass());

// ============================ quality scaling ============================
const isMobile = matchMedia('(pointer: coarse)').matches;
const params = new URLSearchParams(location.search);
const shot = params.has('shot');
let pixelRatio = Math.min(devicePixelRatio || 1, isMobile ? 1.5 : 1.75);
let qualityTier = 2;
if (params.has('q')) qualityTier = Math.max(0, Math.min(2, +params.get('q')!));
if (params.has('pr')) pixelRatio = Math.max(0.35, +params.get('pr')!);
function applySize() {
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
function applyTier() {
  bloom.enabled = qualityTier >= 1;
  smaa.enabled = qualityTier >= 1;
  renderer.shadowMap.enabled = qualityTier >= 1;
  env.setQuality(qualityTier);
  scene.traverse(o => {
    if (o instanceof THREE.Mesh && o.material) (o.material as THREE.Material).needsUpdate = true;
  });
}
applySize(); applyTier();
addEventListener('resize', applySize);

// ============================ garage / player ============================
const $ = (id: string) => document.getElementById(id)!;
const PAINTS = [0xc40f14, 0x14418f, 0xf2b705, 0x0d7a3e, 0xf4f5f7, 0x14161a, 0xb8bcc2, 0xff6a00, 0x5b2ea6, 0x0e7c86];
let carIdx = Math.max(0, Math.min(CARS.length - 1, +(params.get('car') || 0)));
let paintIdx = -1; // -1 = factory paint
let player: CarRig | null = null;
const playerHolder = new THREE.Group();
let wheelBaseY: number[] = [];
const vehicle: VehicleState = createVehicle();
let loadingCar = false;

const dotsEl = $('car-dots');
CARS.forEach(() => dotsEl.appendChild(document.createElement('i')));
const paintsEl = $('paints');
PAINTS.forEach((c, i) => {
  const b = document.createElement('button');
  b.className = 'paint';
  b.style.background = `radial-gradient(circle at 32% 30%, #ffffff99, transparent 45%), #${c.toString(16).padStart(6, '0')}`;
  b.onclick = () => {
    paintIdx = i;
    if (player) player.paint.color.set(c);
    paintsEl.querySelectorAll('.paint').forEach((p, j) => p.classList.toggle('sel', j === i));
  };
  paintsEl.appendChild(b);
});

async function selectCar(idx: number) {
  carIdx = (idx + CARS.length) % CARS.length;
  const def = CARS[carIdx];
  $('car-name').textContent = def.name;
  $('car-sub').textContent = def.sub;
  $('car-stats').innerHTML =
    `<span class="stat"><b>${def.power}</b>POWER</span>` +
    `<span class="stat"><b>${def.topSpeed}</b>KM/H</span>` +
    `<span class="stat"><b>${def.grip}</b>GRIP</span>`;
  dotsEl.querySelectorAll('i').forEach((d, j) => d.classList.toggle('sel', j === carIdx));
  loadingCar = true;
  ($('start') as HTMLButtonElement).disabled = true;
  const rig = await loadCar(def);
  if (CARS[carIdx] !== def) return; // user kept flipping
  if (player) scene.remove(playerHolder);
  player = rig;
  player.paint.color.set(paintIdx >= 0 ? PAINTS[paintIdx] : def.paint);
  playerHolder.clear();
  playerHolder.add(player.group);
  playerHolder.position.set(0, 0, 0);
  scene.add(playerHolder);
  wheelBaseY = player.wheels.map(w => w.position.y);
  loadingCar = false;
  ($('start') as HTMLButtonElement).disabled = false;
  $('loading').style.display = 'none';
  preloadTraffic();
}
$('car-prev').onclick = () => selectCar(carIdx - 1);
$('car-next').onclick = () => selectCar(carIdx + 1);

// ============================ traffic ============================
interface Traffic { rig: CarRig; holder: THREE.Group; lane: number; targetLane: number; x: number; z: number; speed: number; cruise: number; passed: boolean; cooldown: number; braking: boolean; }
const LANES = [-5.4, -1.8, 1.8, 5.4];
const traffic: Traffic[] = [];
const trafficPaints = [0x8a93a5, 0x2b4c8c, 0x6e1423, 0x14532d, 0x3f3f46, 0xc7c9cc, 0x7c4a12, 0x1e3a5f];
let trafficReady = false;
async function preloadTraffic() {
  if (trafficReady || !player) return;
  trafficReady = true;
  // traffic = the other five models (lazy, one by one), cloned with own paint
  const others = CARS.filter((_, i) => i !== carIdx);
  for (let i = 0; i < 7; i++) {
    const def = others[i % others.length];
    try {
      const base = await loadCar(def);
      const rig = cloneCar(base, trafficPaints[i % trafficPaints.length]);
      const holder = new THREE.Group();
      holder.add(rig.group);
      scene.add(holder);
      const lane = (Math.random() * LANES.length) | 0;
      traffic.push({
        rig, holder, lane, targetLane: lane, x: LANES[lane],
        z: -90 - i * 62 - Math.random() * 30,
        speed: 13 + Math.random() * 9, cruise: 14 + Math.random() * 10,
        passed: false, cooldown: 0, braking: false,
      });
    } catch { /* traffic slot skipped */ }
  }
}

// ============================ game state / input ============================
let state: 'menu' | 'race' | 'pause' | 'over' = 'menu';
let speed = 0, steer = 0, playerX = 0, score = 0, combo = 1, hull = 3, nitro = 1;
let distance = 0, invuln = 0, camMode = +(params.get('cam') || 0) % 3, menuAngle = 2.55, shake = 0;
let best = +(localStorage.getItem('nv2-best') || 0);
if (best) $('best').textContent = `BEST ${best.toLocaleString()}`;
const keys = new Set<string>();
addEventListener('keydown', e => {
  keys.add(e.code);
  if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  if (e.code === 'KeyC' && state === 'race') { camMode = (camMode + 1) % 3; toast(['CHASE', 'COCKPIT', 'HOOD'][camMode]); }
  if (state === 'menu' && e.code === 'ArrowLeft') selectCar(carIdx - 1);
  if (state === 'menu' && e.code === 'ArrowRight') selectCar(carIdx + 1);
  if (state === 'menu' && e.code === 'Enter' && !loadingCar) startRace();
  if (['ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', e => keys.delete(e.code));
let dragX: number | null = null;
canvas.addEventListener('pointerdown', e => { dragX = e.clientX; });
addEventListener('pointermove', e => {
  if (dragX !== null && state === 'race') { vehicle.x += (e.clientX - dragX) * 0.011; dragX = e.clientX; }
});
addEventListener('pointerup', () => dragX = null);
const touchState: Record<string, boolean> = {};
for (const [id, k] of [['t-left', 'left'], ['t-right', 'right'], ['t-gas', 'gas'], ['t-brake', 'brake'], ['t-nitro', 'nitro']] as const) {
  const el = $(id);
  el.addEventListener('pointerdown', e => { e.preventDefault(); touchState[k] = true; });
  el.addEventListener('pointerup', () => touchState[k] = false);
  el.addEventListener('pointerleave', () => touchState[k] = false);
}
let toastTimer = 0;
function toast(msg: string) {
  const t = $('toast'); t.textContent = msg; t.style.opacity = '1';
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => t.style.opacity = '0', 1200);
}
function startRace() {
  if (!player || loadingCar) return;
  state = 'race'; speed = 0; playerX = 0; score = 0; combo = 1; hull = 3; nitro = 1; distance = 0; invuln = 0;
  Object.assign(vehicle, createVehicle());
  props.reset();
  traffic.forEach((t, i) => {
    t.z = shot ? -30 - i * 24 : -90 - i * 64 - Math.random() * 26;
    t.lane = t.targetLane = (Math.random() * LANES.length) | 0;
    t.x = LANES[t.lane]; t.speed = t.cruise; t.passed = false; t.cooldown = 0;
  });
  $('menu').classList.add('hidden'); $('gameover').classList.add('hidden');
  $('hud').classList.remove('hidden');
  if (isMobile) $('touch').classList.remove('hidden');
  toast('GO!');
}
function gameOver() {
  state = 'over';
  best = Math.max(best, Math.floor(score)); localStorage.setItem('nv2-best', String(best));
  $('final-stats').innerHTML = `Score <b>${Math.floor(score).toLocaleString()}</b> · Distance <b>${(distance / 1000).toFixed(2)} km</b><br/>Best <b>${best.toLocaleString()}</b>`;
  $('gameover').classList.remove('hidden');
  $('touch').classList.add('hidden');
}
function togglePause() {
  if (state === 'race') { state = 'pause'; toast('PAUSED'); }
  else if (state === 'pause') { state = 'race'; toast('GO!'); }
}
$('start').onclick = startRace;
$('restart').onclick = startRace;
$('pause-btn').onclick = togglePause;
$('to-garage').onclick = () => {
  state = 'menu'; speed = 0; playerX = 0;
  $('gameover').classList.add('hidden'); $('hud').classList.add('hidden');
  $('menu').classList.remove('hidden');
};

// engine audio (synthesized)
let audio: { osc: OscillatorNode; osc2: OscillatorNode; gain: GainNode } | null = null;
function ensureAudio() {
  if (audio) return;
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator(); osc.type = 'sawtooth';
    const osc2 = ctx.createOscillator(); osc2.type = 'square';
    const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 1100;
    const gain = ctx.createGain(); gain.gain.value = 0;
    osc.connect(filter); osc2.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc2.start();
    audio = { osc, osc2, gain };
  } catch { /* no audio */ }
}
$('start').addEventListener('click', ensureAudio);
$('restart').addEventListener('click', ensureAudio);

// ============================ main loop ============================
const BIOME_LABEL: Record<BiomeName, string> = {
  alpine: 'ALPINE', desert: 'DESERT', forest: 'FOREST', jungle: 'JUNGLE', rural: 'RURAL',
};
let lastT = performance.now();
let fpsEMA = 60, adaptTimer = 0, elapsed = 0, wheelSpin = 0;
const camPos = new THREE.Vector3(6, 2, 6);
const camTarget = new THREE.Vector3();

function animate() {
  requestAnimationFrame(animate);
  const nowT = performance.now();
  const dt = Math.min((nowT - lastT) / 1000, 0.05); lastT = nowT;
  elapsed += dt;
  const racing = state === 'race';
  const def = CARS[carIdx];
  const gas = keys.has('KeyW') || keys.has('ArrowUp') || touchState.gas || shot;
  const brake = keys.has('KeyS') || keys.has('ArrowDown') || keys.has('Space') || touchState.brake;
  const left = keys.has('KeyA') || (state !== 'menu' && keys.has('ArrowLeft')) || touchState.left;
  const right = keys.has('KeyD') || (state !== 'menu' && keys.has('ArrowRight')) || touchState.right;
  const wantNitro = (keys.has('ShiftLeft') || keys.has('ShiftRight') || touchState.nitro) && nitro > 0.02;

  if (racing) {
    if (wantNitro && gas) nitro = Math.max(0, nitro - dt * 0.32);
    else nitro = Math.min(1, nitro + dt * 0.05);
    const steerInput = (left ? -1 : 0) + (right ? 1 : 0);
    steer += (steerInput - steer) * Math.min(1, dt * 10);
    stepVehicle(vehicle, {
      throttle: gas ? 1 : 0, brake: brake ? 1 : 0,
      steer, nitro: wantNitro && gas,
    }, {
      mass: 1420, power: def.power, grip: def.grip,
      topSpeed: def.topSpeed / 3.6, wheelbase: 2.6,
    }, dt, elapsed);
    const railHit = guardrailContact(vehicle, 6.35);
    if (railHit > 0.25 && invuln <= 0) {
      shake = Math.max(shake, railHit * 0.7);
      combo = 1;
      toast('RAIL!');
    }
    speed = vehicle.vx;
    playerX = vehicle.x;
    distance += speed * dt;
    score += speed * dt * 1.8 * combo * (vehicle.drifting ? 1.6 : 1);
    if (vehicle.drifting && speed > 22 && Math.random() < dt * 0.5) toast('DRIFT \u00d7' + combo);
    invuln = Math.max(0, invuln - dt);
    if (player) player.brakeMat.emissiveIntensity = brake ? 5.5 : 2.4;
  } else if (state === 'menu') {
    speed = THREE.MathUtils.lerp(speed, 0, dt * 2);
    vehicle.vx = speed;
  } else {
    speed = THREE.MathUtils.lerp(speed, 0, dt * 1.6);
    vehicle.vx = speed;
  }
  // destructible props
  props.update(dt, racing || state === 'over' ? speed : 0, playerX, racing ? speed : 0,
    (pts, impact, kind) => {
      score += pts * combo;
      shake = Math.max(shake, impact * 0.55);
      vehicle.vx *= 1 - impact * 0.10;
      toast(kind.toUpperCase() + ' SMASH +' + pts * combo);
    });

  // world streaming + biome cycle; road texture scroll (24m per tile)
  env.update(dt, racing || state === 'over' ? speed : 0, distance);
  rm.map.offset.y += (speed * dt) / 24;
  rm.normalMap.offset.y += (speed * dt) / 8;
  rm.roughnessMap.offset.y += (speed * dt) / 24;
  // wet-road reflection in jungle / damp forest
  const wet = env.wetness;
  reflector.visible = wet > 0.45 && qualityTier >= 1;
  roadMat.opacity = reflector.visible ? 0.82 : 1;
  roadMat.envMapIntensity = 0.55 + wet * 1.5;
  roadMat.roughness = 1 - wet * 0.45;

  // traffic AI: perceive vehicle ahead + player approach, score lanes
  // (lane-graph pathfinding), change lanes smoothly, brake when boxed in.
  for (const t of traffic) {
    t.cooldown = Math.max(0, t.cooldown - dt);
    let aheadGap = Infinity, aheadSpeed = Infinity;
    for (const o of traffic) {
      if (o === t) continue;
      const dz = t.z - o.z;
      if (dz > 0 && dz < aheadGap && Math.abs(o.x - t.x) < 2.0) { aheadGap = dz; aheadSpeed = o.speed; }
    }
    const playerBehind = t.z < 4 && t.z > -46 && Math.abs(playerX - t.x) < 2.3 && speed > t.speed + 9;
    const blocked = aheadGap < 30 && aheadSpeed < t.cruise - 1.5;
    if ((blocked || playerBehind) && t.cooldown <= 0 && racing) {
      let bestLane = t.targetLane, bestCost = Infinity;
      for (let li = 0; li < LANES.length; li++) {
        let cost = Math.abs(li - t.targetLane) * 14;
        for (const o of traffic) {
          if (o === t) continue;
          const dz = Math.abs(o.z - t.z);
          if (Math.abs(o.x - LANES[li]) < 2.0 && dz < 46) cost += (46 - dz) * 2.4;
        }
        if (Math.abs(playerX - LANES[li]) < 2.3 && t.z > -52 && t.z < 6) cost += 130;
        if (li === t.targetLane && blocked) cost += 90;
        if (cost < bestCost) { bestCost = cost; bestLane = li; }
      }
      if (bestLane !== t.targetLane) { t.targetLane = bestLane; t.cooldown = 2.6; }
    }
    let desired = t.cruise;
    if (aheadGap < 34) desired = Math.min(desired, aheadSpeed + Math.max(0, aheadGap - 13) * 0.32);
    t.braking = desired < t.speed - 0.6;
    t.speed += THREE.MathUtils.clamp(desired - t.speed, -9.5 * dt, 3.4 * dt);
    const targetX = LANES[t.targetLane];
    const latVel = THREE.MathUtils.clamp((targetX - t.x) * 0.85, -2.6, 2.6);
    t.x += latVel * dt;
    if (Math.abs(targetX - t.x) < 0.06) t.lane = t.targetLane;
    t.z += (speed - t.speed) * dt;
    if (t.z > 30) {
      t.z = -480 - Math.random() * 110;
      t.lane = t.targetLane = (Math.random() * LANES.length) | 0;
      t.x = LANES[t.lane];
      t.cruise = 14 + Math.random() * 10; t.speed = t.cruise; t.passed = false;
    }
    if (t.z < -620) { t.z = -130 - Math.random() * 70; t.passed = false; }
    t.holder.position.set(t.x, 0, t.z);
    t.holder.rotation.y = -Math.atan2(latVel, Math.max(t.speed, 6)) * 0.85;
    t.holder.rotation.z = THREE.MathUtils.clamp(latVel * 0.012, -0.03, 0.03);
    for (const w of t.rig.wheels) w.rotation.z -= (t.speed * dt) / 0.355;
    for (const w of t.rig.frontWheels) w.rotation.y = THREE.MathUtils.clamp(latVel * 0.09, -0.3, 0.3);
    t.rig.brakeMat.emissiveIntensity = t.braking ? 5.2 : 2.2;
    if (racing && !t.passed && t.z > 3.0) {
      t.passed = true;
      const lateral = Math.abs(t.x - playerX);
      if (lateral > 2.05 && lateral < 3.9 && speed > 26) {
        combo = Math.min(9, combo + 1);
        const bonus = 250 * combo; score += bonus; nitro = Math.min(1, nitro + 0.14);
        toast('NEAR MISS +' + bonus + '  \u00d7' + combo);
      }
    }
    if (racing && invuln <= 0 && Math.abs(t.z) < 4.5 && Math.abs(t.x - playerX) < 1.95 && speed > 7) {
      hull--; invuln = 1.6; combo = 1; shake = 1;
      vehicle.vx = Math.min(vehicle.vx * 0.45, t.speed + 4);
      vehicle.yawRate += (playerX < t.x ? -0.55 : 0.55);
      vehicle.vy += (playerX < t.x ? -2.4 : 2.4);
      t.speed += 3.5;
      toast(hull > 0 ? 'CRASH! ' + '\u2665'.repeat(hull) : 'WRECKED');
      if (hull <= 0) gameOver();
    }
  }

  // player pose from physics: yaw/pitch/roll/heave + per-wheel travel
  wheelSpin -= (speed * dt) / 0.355;
  if (player) {
    playerHolder.position.set(playerX, vehicle.heave, 0);
    playerHolder.rotation.order = 'YXZ';
    playerHolder.rotation.y = -vehicle.yaw;
    playerHolder.rotation.x = vehicle.pitch;
    playerHolder.rotation.z = vehicle.roll;
    player.group.visible = invuln <= 0 || Math.sin(elapsed * 26) > -0.2;
    player.wheels.forEach((w, i) => {
      w.rotation.z = wheelSpin;
      if (wheelBaseY[i] !== undefined) w.position.y = wheelBaseY[i] - vehicle.wheelTravel[i] * 0.55;
    });
    for (const w of player.frontWheels) w.rotation.y = vehicle.steerAngle;
  }


  // camera
  shake = Math.max(0, shake - dt * 2.4);
  const shX = (Math.random() - .5) * shake * .45, shY = (Math.random() - .5) * shake * .3;
  if (state === 'menu' && !shot) {
    menuAngle += dt * 0.16;
    camPos.set(Math.sin(menuAngle) * 9.6, 2.5 + Math.sin(elapsed * .45) * .35, Math.cos(menuAngle) * 9.6);
    camera.position.lerp(camPos, Math.min(1, dt * 3.5));
    camera.lookAt(0, 0.42, 0);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 44, dt * 3);
  } else if (camMode === 1 && player) {
    const [cx, cy, cz] = def.cockpit;
    camera.position.set(playerX + cx + shX * .4, cy + shY * .4, cz);
    camTarget.set(playerX + cx + steer * 2.2, cy - 2.4, cz - 30);
    camera.lookAt(camTarget);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 66 + speed * 0.10, dt * 3);
  } else if (camMode === 2 && player) {
    camera.position.set(playerX + shX * .4, def.hoodY + shY * .4, -1.35);
    camTarget.set(playerX + steer * 2.6, def.hoodY - 0.30, -34);
    camera.lookAt(camTarget);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 64 + speed * 0.12, dt * 3);
  } else {
    // chase: car large in frame (Forza rear chase)
    camPos.set(playerX * 0.74, 1.62, 5.55);
    camera.position.lerp(camPos, Math.min(1, dt * (shot ? 12 : 4.6)));
    camera.position.x += shX; camera.position.y += shY;
    camTarget.set(playerX * 0.92, 0.78, -11);
    camera.lookAt(camTarget);
    const targetFov = 55 + (speed / 95) * 13 + (wantNitro && gas ? 4 : 0);
    camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, dt * 3.2);
  }
  camera.updateProjectionMatrix();
  gradePass.uniforms.uTime.value = elapsed;
  gradePass.uniforms.uSpeed.value = racing ? THREE.MathUtils.clamp((speed - 34) / 60, 0, 1) : 0;

  if (audio) {
    const rpm = 52 + speed * 3.1 + (gas && racing ? 24 : 0);
    audio.osc.frequency.value = rpm; audio.osc2.frequency.value = rpm * 0.5 + 2;
    audio.gain.gain.value = racing ? 0.026 + (speed / 95) * 0.045 : 0.008;
  }

  if (racing || state === 'pause') {
    $('score').textContent = Math.floor(score).toLocaleString();
    $('combo').textContent = '×' + combo;
    $('speed').textContent = String(Math.round(speed * 3.6));
    ($('nitro') as HTMLElement).style.width = (nitro * 100).toFixed(1) + '%';
    $('biome-name').textContent = BIOME_LABEL[env.biome];
  }

  // adaptive quality: dynamic resolution first, then tier drops
  if (dt > 0) fpsEMA = fpsEMA * 0.96 + (1 / dt) * 0.04;
  adaptTimer += dt;
  if (adaptTimer > 1.6 && !shot && !params.has('q')) {
    adaptTimer = 0;
    const maxPR = Math.min(devicePixelRatio || 1, isMobile ? 1.5 : 1.75);
    if (fpsEMA < 47 && pixelRatio > 0.62) { pixelRatio = Math.max(0.62, pixelRatio - 0.18); applySize(); }
    else if (fpsEMA < 40 && qualityTier > 0) { qualityTier--; applyTier(); }
    else if (fpsEMA > 58 && pixelRatio < maxPR) { pixelRatio = Math.min(maxPR, pixelRatio + 0.12); applySize(); }
    else if (fpsEMA > 59 && qualityTier < 2 && pixelRatio >= maxPR - 0.01) { qualityTier++; applyTier(); }
  }
  $('fps').textContent = `${Math.round(fpsEMA)} FPS · ${['SMOOTH', 'HIGH', 'ULTRA'][qualityTier]}`;

  composer.render();
}

// boot
const startBiome = params.get('biome') as BiomeName | null;
env.setBiome(startBiome && startBiome in BIOME_LABEL ? startBiome : 'forest', true);
selectCar(carIdx).then(() => {
  if (shot) {
    startRace();
    vehicle.vx = 44; speed = 44;
    camera.position.set(0, 1.62, 5.55);
  }
});
animate();
(window as unknown as { __nv: object }).__nv = { renderer, scene, camera, env, get player() { return player; }, traffic };
