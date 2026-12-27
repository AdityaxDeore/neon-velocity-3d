import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

export interface CarDef {
  id: string; name: string; sub: string; paint: number;
  power: number; topSpeed: number; grip: number; // game stats 0..100 / km/h
  cockpit: [number, number, number]; hoodY: number;
}
export const CARS: CarDef[] = [
  { id: 'gt3rs', name: 'APEX GT3 RS', sub: 'Track weapon · swan-neck wing', paint: 0x969da6, power: 86, topSpeed: 296, grip: 96, cockpit: [-0.34, 1.15, 0.20], hoodY: 1.02 },
  { id: 'modena', name: 'VELOCE 360', sub: 'V8 classic · side intakes', paint: 0xc40f14, power: 78, topSpeed: 295, grip: 84, cockpit: [-0.34, 1.09, 0.20], hoodY: 0.94 },
  { id: 'spyder918', name: 'HYBRID 918', sub: 'Hybrid hypercar · top exhausts', paint: 0xaeb4ba, power: 97, topSpeed: 345, grip: 93, cockpit: [-0.34, 1.05, 0.20], hoodY: 0.92 },
  { id: 'speedster', name: 'HERITAGE SPEEDSTER', sub: 'Open top · twin humps', paint: 0x14418f, power: 80, topSpeed: 310, grip: 85, cockpit: [-0.34, 1.13, 0.20], hoodY: 1.00 },
  { id: 'sf90', name: 'STRADALE SF', sub: 'Hybrid V8 · slim LED', paint: 0xd81a08, power: 99, topSpeed: 340, grip: 92, cockpit: [-0.34, 1.07, 0.20], hoodY: 0.94 },
  { id: 'fxxk', name: 'CORSA FXX', sub: 'Track-only · shark fin', paint: 0xc40f14, power: 100, topSpeed: 350, grip: 98, cockpit: [-0.34, 1.09, 0.20], hoodY: 0.92 },
];

function canvasTex(size: number, draw: (x: CanvasRenderingContext2D, s: number) => void, srgb = false) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d')!, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
// carbon 2x2 twill weave (albedo + normal-ish bump via same map)
const carbonMap = canvasTex(128, (x, s) => {
  x.fillStyle = '#0a0a0c'; x.fillRect(0, 0, s, s);
  const cell = s / 8;
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const horiz = (i + j) % 2 === 0;
    const g = horiz ? x.createLinearGradient(i * cell, j * cell, i * cell, (j + 1) * cell)
                    : x.createLinearGradient(i * cell, j * cell, (i + 1) * cell, j * cell);
    g.addColorStop(0, '#050506'); g.addColorStop(0.5, '#3a3f47'); g.addColorStop(1, '#050506');
    x.fillStyle = g; x.fillRect(i * cell, j * cell, cell, cell);
  }
}, true);
carbonMap.repeat.set(24, 24);
// metallic paint flake roughness
const flakeMap = canvasTex(256, (x, s) => {
  x.fillStyle = '#4d4d4d'; x.fillRect(0, 0, s, s);
  for (let i = 0; i < 9000; i++) {
    const g = 40 + Math.random() * 130;
    x.fillStyle = `rgb(${g},${g},${g})`;
    x.fillRect(Math.random() * s, Math.random() * s, 1.4, 1.4);
  }
});
flakeMap.repeat.set(10, 10);
// tire sidewall roughness / tread-ish noise
const tireMap = canvasTex(256, (x, s) => {
  x.fillStyle = '#161616'; x.fillRect(0, 0, s, s);
  for (let i = 0; i < 5000; i++) {
    const g = 14 + Math.random() * 34;
    x.fillStyle = `rgb(${g},${g},${g})`;
    x.fillRect(Math.random() * s, Math.random() * s, 2, 2);
  }
}, true);
tireMap.repeat.set(6, 6);

export interface CarRig {
  group: THREE.Group;
  paint: THREE.MeshPhysicalMaterial;
  wheels: THREE.Object3D[];
  frontWheels: THREE.Object3D[];
  brakeMat: THREE.MeshStandardMaterial;
  tris: number;
}

function materialsFor(def: CarDef) {
  const paint = new THREE.MeshPhysicalMaterial({
    color: def.paint, metalness: 0.38, roughness: 0.37, roughnessMap: flakeMap,
    clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.0,
  });
  const mats: Record<string, THREE.Material> = {
    Paint: paint,
    Accent: new THREE.MeshPhysicalMaterial({ color: 0x111318, metalness: 0.4, roughness: 0.4, clearcoat: 0.8, envMapIntensity: 1 }),
    Carbon: new THREE.MeshPhysicalMaterial({ map: carbonMap, bumpMap: carbonMap, bumpScale: 0.6, metalness: 0.35, roughness: 0.42, clearcoat: 0.7, clearcoatRoughness: 0.18, envMapIntensity: 1.1 }),
    Glass: new THREE.MeshPhysicalMaterial({ color: 0x0b141d, metalness: 0.9, roughness: 0.05, transparent: true, opacity: 0.58, envMapIntensity: 1.6, side: THREE.DoubleSide }),
    LensClear: new THREE.MeshPhysicalMaterial({ color: 0xbfd4e2, metalness: 0.6, roughness: 0.06, transparent: true, opacity: 0.38, clearcoat: 1, envMapIntensity: 1.5 }),
    DarkTrim: new THREE.MeshStandardMaterial({ color: 0x141519, metalness: 0.25, roughness: 0.62, envMapIntensity: 0.7 }),
    Grille: new THREE.MeshStandardMaterial({ color: 0x060607, metalness: 0.1, roughness: 0.9 }),
    Chrome: new THREE.MeshStandardMaterial({ color: 0xf2f5f8, metalness: 1, roughness: 0.1, envMapIntensity: 1.5 }),
    MetalDark: new THREE.MeshStandardMaterial({ color: 0x2c2f34, metalness: 1, roughness: 0.35, envMapIntensity: 1 }),
    Exhaust: new THREE.MeshStandardMaterial({ color: 0x6b6259, metalness: 1, roughness: 0.32, envMapIntensity: 1.1 }),
    Tire: new THREE.MeshStandardMaterial({ map: tireMap, color: 0xffffff, metalness: 0, roughness: 0.94, envMapIntensity: 0.35 }),
    Rim: new THREE.MeshStandardMaterial({ color: 0xd7dade, metalness: 1, roughness: 0.24, envMapIntensity: 1.35 }),
    RimDark: new THREE.MeshStandardMaterial({ color: 0x1b1c1f, metalness: 0.95, roughness: 0.34, envMapIntensity: 1.1 }),
    Brake: new THREE.MeshStandardMaterial({ color: 0x9ba0a6, metalness: 1, roughness: 0.38, envMapIntensity: 1 }),
    Caliper: new THREE.MeshPhysicalMaterial({ color: 0xf2b705, metalness: 0.3, roughness: 0.4, clearcoat: 0.6 }),
    LightFront: new THREE.MeshStandardMaterial({ color: 0xdcefff, emissive: 0xbfe2ff, emissiveIntensity: 2.6, metalness: 0.3, roughness: 0.2 }),
    LightRear: new THREE.MeshStandardMaterial({ color: 0x5c0208, emissive: 0xff1220, emissiveIntensity: 2.4, metalness: 0.3, roughness: 0.25 }),
    Interior: new THREE.MeshStandardMaterial({ color: 0x17181c, metalness: 0.05, roughness: 0.85, envMapIntensity: 0.4 }),
    Seat: new THREE.MeshStandardMaterial({ color: 0x1d1e24, metalness: 0, roughness: 0.78, envMapIntensity: 0.4 }),
    SeatAccent: new THREE.MeshStandardMaterial({ color: 0x8f0f16, metalness: 0, roughness: 0.72 }),
    Screen: new THREE.MeshStandardMaterial({ color: 0x06121e, emissive: 0x1a6fb8, emissiveIntensity: 1.5, roughness: 0.3 }),
    Stripe: new THREE.MeshPhysicalMaterial({ color: 0xf4f5f7, metalness: 0.4, roughness: 0.35, clearcoat: 1, envMapIntensity: 1.2 }),
  };
  return { paint, mats, brake: mats.LightRear as THREE.MeshStandardMaterial };
}

function findWheel(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  let found: THREE.Object3D | undefined;
  root.traverse(o => { if (!found && o.name.startsWith(name)) found = o; });
  return found;
}
const draco = new DRACOLoader();
draco.setDecoderPath('draco/');
const loader = new GLTFLoader();
loader.setDRACOLoader(draco);
const cache = new Map<string, Promise<CarRig>>();

export function loadCar(def: CarDef): Promise<CarRig> {
  const hit = cache.get(def.id);
  if (hit) return hit;
  const p = loader.loadAsync(`models/car_${def.id}.glb`).then(gltf => {
    const { paint, mats, brake } = materialsFor(def);
    const root = gltf.scene;
    let tris = 0;
    root.traverse(o => {
      if (o instanceof THREE.Mesh) {
        const name = (o.material as THREE.Material)?.name || '';
        const key = name.startsWith('Paint') ? 'Paint' : name.startsWith('Accent') ? 'Accent' : name;
        if (mats[key]) o.material = mats[key];
        o.castShadow = key !== 'Glass' && key !== 'LensClear';
        o.receiveShadow = true;
        const g = o.geometry as THREE.BufferGeometry;
        tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
      }
    });
    const group = new THREE.Group();
    group.add(root);
    group.rotation.y = Math.PI / 2; // model front +X -> world -Z
    const wheels: THREE.Object3D[] = [];
    const frontWheels: THREE.Object3D[] = [];
    for (const n of ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR']) {
      const w = findWheel(root, n);
      if (w) {
        w.rotation.order = 'YZX';
        wheels.push(w);
        if (n.includes('_F')) frontWheels.push(w);
      }
    }
    console.info(`[NeonVelocity] ${def.id}: ${Math.round(tris).toLocaleString()} tris, wheels=${wheels.length}`);
    return { group, paint, wheels, frontWheels, brakeMat: brake, tris: Math.round(tris) };
  });
  cache.set(def.id, p);
  return p;
}

/** Clone a loaded rig for traffic with its own paint color. */
export function cloneCar(rig: CarRig, paintColor: number): CarRig {
  const group = rig.group.clone(true);
  const paint = rig.paint.clone();
  paint.color.set(paintColor);
  const brakeMat = rig.brakeMat.clone();
  group.traverse(o => {
    if (o instanceof THREE.Mesh && o.material === rig.paint) o.material = paint;
    if (o instanceof THREE.Mesh && o.material === rig.brakeMat) o.material = brakeMat;
  });
  const wheels: THREE.Object3D[] = [];
  const frontWheels: THREE.Object3D[] = [];
  for (const n of ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR']) {
    const w = findWheel(group, n);
    if (w) { w.rotation.order = 'YZX'; wheels.push(w); if (n.includes('_F')) frontWheels.push(w); }
  }
  return { group, paint, wheels, frontWheels, brakeMat, tris: rig.tris };
}
