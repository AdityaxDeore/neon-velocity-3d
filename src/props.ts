import * as THREE from 'three';

// Destructible roadside props: cones, plastic barriers, crates, tire stacks.
// Lightweight rigid-body debris (velocity + angular spin + gravity + ground
// bounce/friction) pooled and recycled as the world streams past the car.

type PropKind = 'cone' | 'barrier' | 'crate' | 'tires';
interface Prop {
  kind: PropKind;
  obj: THREE.Group;
  x: number; z: number; y: number;
  vx: number; vy: number; vz: number;
  rx: number; rz: number; wx: number; wz: number;
  state: 'idle' | 'flying' | 'rest';
  restTimer: number;
  radius: number; mass: number; score: number;
}

function stripeTexture(c1: string, c2: string) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d')!;
  x.fillStyle = c1; x.fillRect(0, 0, 128, 128);
  x.fillStyle = c2;
  for (let i = -2; i < 6; i++) {
    x.save(); x.translate(i * 36, 0); x.rotate(0.6); x.fillRect(0, -40, 18, 220); x.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function woodTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d')!;
  x.fillStyle = '#9a6b3f'; x.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 5; i++) {
    x.fillStyle = i % 2 ? '#8a5c33' : '#a87a4a';
    x.fillRect(0, i * 26, 128, 24);
  }
  x.strokeStyle = '#5d3d20'; x.lineWidth = 7; x.strokeRect(4, 4, 120, 120);
  x.beginPath(); x.moveTo(0, 0); x.lineTo(128, 128); x.moveTo(128, 0); x.lineTo(0, 128); x.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const MATS = {
  coneOrange: new THREE.MeshStandardMaterial({ color: 0xe8551a, roughness: 0.55 }),
  coneWhite: new THREE.MeshStandardMaterial({ color: 0xf2f4f6, roughness: 0.4 }),
  barrier: new THREE.MeshStandardMaterial({ map: stripeTexture('#e8e9eb', '#c22430'), roughness: 0.5 }),
  crate: new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.85 }),
  tire: new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.92 }),
  tirePaint: new THREE.MeshStandardMaterial({ color: 0xc22430, roughness: 0.7 }),
};

function buildProp(kind: PropKind): THREE.Group {
  const g = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z); m.rotation.x = rx;
    m.castShadow = true; m.receiveShadow = true;
    g.add(m); return m;
  };
  if (kind === 'cone') {
    add(new THREE.CylinderGeometry(0.035, 0.17, 0.62, 20), MATS.coneOrange, 0, 0.33, 0);
    add(new THREE.CylinderGeometry(0.095, 0.125, 0.16, 20), MATS.coneWhite, 0, 0.36, 0);
    add(new THREE.BoxGeometry(0.38, 0.035, 0.38), MATS.coneOrange, 0, 0.018, 0);
  } else if (kind === 'barrier') {
    add(new THREE.BoxGeometry(1.9, 0.72, 0.42), MATS.barrier, 0, 0.46, 0);
    add(new THREE.BoxGeometry(2.0, 0.10, 0.55), MATS.tire, 0, 0.05, 0);
    add(new THREE.BoxGeometry(1.9, 0.09, 0.46), MATS.coneWhite, 0, 0.86, 0);
  } else if (kind === 'crate') {
    add(new THREE.BoxGeometry(0.78, 0.78, 0.78), MATS.crate, 0, 0.39, 0);
  } else {
    for (let i = 0; i < 3; i++) {
      add(new THREE.TorusGeometry(0.30, 0.145, 14, 36), i === 1 ? MATS.tirePaint : MATS.tire,
        0, 0.16 + i * 0.29, 0, Math.PI / 2);
    }
  }
  return g;
}

const SPECS: Record<PropKind, { radius: number; mass: number; score: number }> = {
  cone: { radius: 0.42, mass: 0.25, score: 50 },
  barrier: { radius: 1.05, mass: 1.6, score: 150 },
  crate: { radius: 0.62, mass: 0.8, score: 100 },
  tires: { radius: 0.58, mass: 1.1, score: 120 },
};

export interface PropsSystem {
  group: THREE.Group;
  update(dt: number, worldSpeed: number, playerX: number, playerSpeed: number,
         onSmash: (score: number, impact: number, kind: PropKind) => void): void;
  reset(): void;
}

export function createProps(scene: THREE.Scene): PropsSystem {
  const group = new THREE.Group();
  scene.add(group);
  const props: Prop[] = [];
  const kinds: PropKind[] = ['cone', 'cone', 'cone', 'barrier', 'crate', 'crate', 'tires', 'cone'];
  let seed = 987654;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

  function spawn(p: Prop, far: boolean) {
    // mostly shoulder/edge, sometimes in a lane (never a full wall)
    const r = rnd();
    if (p.kind === 'barrier') p.x = (rnd() < 0.5 ? -1 : 1) * (6.1 + rnd() * 0.5);
    else if (r < 0.55) p.x = (rnd() < 0.5 ? -1 : 1) * (5.6 + rnd() * 1.5);
    else p.x = [-5.4, -1.8, 1.8, 5.4][(rnd() * 4) | 0] + (rnd() - 0.5) * 0.8;
    p.z = far ? -260 - rnd() * 260 : -60 - rnd() * 420;
    p.y = 0; p.vx = p.vy = p.vz = 0; p.rx = p.rz = 0; p.wx = p.wz = 0;
    p.state = 'idle'; p.restTimer = 0;
    p.obj.rotation.set(0, rnd() * Math.PI * 2, 0);
    p.obj.position.set(p.x, 0, p.z);
    p.obj.visible = true;
  }
  for (let i = 0; i < 34; i++) {
    const kind = kinds[i % kinds.length];
    const obj = buildProp(kind);
    group.add(obj);
    const p: Prop = {
      kind, obj, x: 0, z: 0, y: 0, vx: 0, vy: 0, vz: 0, rx: 0, rz: 0, wx: 0, wz: 0,
      state: 'idle', restTimer: 0, ...SPECS[kind],
    };
    spawn(p, false);
    p.z = -40 - i * 15 - rnd() * 10;
    props.push(p);
  }

  return {
    group,
    reset() { props.forEach((p, i) => { spawn(p, false); p.z = -40 - i * 15; }); },
    update(dt, worldSpeed, playerX, playerSpeed, onSmash) {
      for (const p of props) {
        if (p.state === 'idle') {
          p.z += worldSpeed * dt;
          if (p.z > 34) spawn(p, true);
          p.obj.position.set(p.x, 0, p.z);
          // collision with player car (at origin, half-width ~0.95, half-length ~2.3)
          if (Math.abs(p.z) < 2.3 + p.radius * 0.5 && Math.abs(p.x - playerX) < 0.95 + p.radius * 0.72
              && playerSpeed > 3) {
            p.state = 'flying';
            const side = Math.sign(p.x - playerX) || (rnd() < 0.5 ? -1 : 1);
            const energy = Math.min(playerSpeed, 62) / p.mass;
            p.vx = side * (2.2 + rnd() * 3.2) * Math.min(energy * 0.16, 2.4);
            p.vy = (3.2 + rnd() * 3.6) * Math.min(energy * 0.13, 2.1);
            p.vz = -(playerSpeed * (0.34 / p.mass) + rnd() * 4); // launched forward (-Z)
            p.wx = (rnd() - 0.5) * 13 / p.mass;
            p.wz = side * (3 + rnd() * 7) / p.mass;
            onSmash(p.score, Math.min(1, p.mass * playerSpeed / 70), p.kind);
          }
        } else if (p.state === 'flying') {
          p.vy -= 16.5 * dt; // slightly gamey gravity for readable arcs
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.z += (worldSpeed + p.vz) * dt;
          p.rx += p.wx * dt; p.rz += p.wz * dt;
          const floor = p.kind === 'barrier' ? 0.30 : 0.22;
          if (p.y < floor && p.vy < 0) {
            p.y = floor;
            p.vy = -p.vy * 0.38;
            p.vx *= 0.62; p.vz *= 0.55; p.wx *= 0.55; p.wz *= 0.55;
            if (Math.abs(p.vy) < 1.1) { p.state = 'rest'; p.restTimer = 0; }
          }
          if (p.z > 40 || p.z < -560) spawn(p, true);
          p.obj.position.set(p.x, p.y, p.z);
          p.obj.rotation.set(p.rx, p.obj.rotation.y, p.rz);
        } else { // rest: stream past, then recycle
          p.z += worldSpeed * dt;
          p.restTimer += dt;
          p.obj.position.set(p.x, p.y, p.z);
          if (p.z > 34 || p.restTimer > 14) spawn(p, true);
        }
      }
    },
  };
}
