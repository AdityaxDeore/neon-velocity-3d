// environment.ts — daylight biome world for Neon Velocity.
// Player car sits at origin facing -Z; the world streams toward +Z.
// Road (drawn by main, |x| <= 7.5) is not ours: terrain starts at |x| = 7.2.
// 14 recycled 40 m segments cover z in [-520, +40]. Biomes cycle every
// ~1400 m with a ~300 m morph (sky/fog/sun/terrain/foliage all blend).
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ATLAS, foliageAtlas, terrainMaps } from './textures';

// Aerial perspective: exp2 fog thins with world height so ridgelines and peaks
// keep contrast while valleys and the road corridor haze out. Patched globally
// before any program compiles (all fogged materials pick it up).
THREE.ShaderChunk.fog_pars_vertex = THREE.ShaderChunk.fog_pars_vertex.replace(
  'varying float vFogDepth;', 'varying float vFogDepth;\n\tvarying float vFogWorldY;');
THREE.ShaderChunk.fog_pars_fragment = THREE.ShaderChunk.fog_pars_fragment.replace(
  'varying float vFogDepth;', 'varying float vFogDepth;\n\tvarying float vFogWorldY;');
THREE.ShaderChunk.fog_vertex = THREE.ShaderChunk.fog_vertex.replace(
  'vFogDepth = - mvPosition.z;',
  'vFogDepth = - mvPosition.z;\n\tvFogWorldY = ( transpose( mat3( viewMatrix ) ) * ( mvPosition.xyz - viewMatrix[ 3 ].xyz ) ).y;');
THREE.ShaderChunk.fog_fragment = THREE.ShaderChunk.fog_fragment.replace(
  'float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );',
  'float fogH = mix( 0.4, 1.0, exp( - max( vFogWorldY, 0.0 ) * 0.011 ) );\n\t\tfloat fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth * fogH );');

// Wind sway for instanced foliage (shared clock). Trees: trunk-rooted bend +
// leaf flutter; grass: tip sway. Tree cards also keep alpha coverage at
// distance (mip alpha boost) and use the baked crown normals on both faces.
const windUniforms = { uTime: { value: 0 }, uWind: { value: 1 } };
function patchFoliage(mat: THREE.Material, kind: 'tree' | 'grass', depth = false): void {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = windUniforms.uTime;
    sh.uniforms.uWind = windUniforms.uWind;
    const body = kind === 'tree' ? `
      float hgt = max(transformed.y - 1.0, 0.0);
      float w = hgt * hgt * 0.0045 * uWind;
      float sway = sin(uTime * 1.1 + ph) + 0.35 * sin(uTime * 2.3 + ph * 1.7);
      transformed.x += sway * w;
      transformed.z += cos(uTime * 0.9 + ph) * w * 0.5;
      float fl = smoothstep(1.0, 2.0, transformed.y) * 0.035 * uWind;
      transformed += fl * vec3(sin(uTime * 5.3 + transformed.y * 2.1 + ph), sin(uTime * 6.1 + transformed.x * 2.7), cos(uTime * 4.7 + transformed.z * 2.3));`
      : `
      float w = transformed.y * transformed.y * 0.35 * uWind;
      transformed.x += sin(uTime * 2.2 + ph + transformed.x) * w;
      transformed.z += cos(uTime * 1.7 + ph) * w * 0.5;`;
    sh.vertexShader = 'uniform float uTime;\nuniform float uWind;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
    {
      vec2 ip = vec2(0.0);
      #ifdef USE_INSTANCING
        ip = instanceMatrix[3].xz;
      #endif
      float ph = dot(ip, vec2(0.37, 0.23));${body}
    }`);
    if (kind === 'tree') {
      sh.fragmentShader = sh.fragmentShader.replace('#include <alphatest_fragment>', `
      #ifdef USE_MAP
      { vec2 dx = dFdx(vMapUv * 1024.0), dy = dFdy(vMapUv * 1024.0);
        float lod = 0.5 * log2(max(dot(dx, dx), dot(dy, dy)));
        diffuseColor.a *= 1.0 + max(lod, 0.0) * 0.3; }
      #endif
      #include <alphatest_fragment>`);
      if (!depth) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\n\tnormal = normalize( vNormal );');
    }
  };
  mat.customProgramCacheKey = () => `nv-wind-${kind}-${depth ? 'd' : 'c'}`;
}

export type BiomeName = 'alpine' | 'desert' | 'forest' | 'jungle' | 'rural';

export interface Environment {
  group: THREE.Group;
  update(dt: number, speed: number, distance: number): void;
  setBiome(name: BiomeName, instant?: boolean): void;
  setQuality(tier: number): void;
  biome: BiomeName;
  wetness: number;
  sun: THREE.DirectionalLight;
}

// ---------------------------------------------------------------- utilities
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeInOut = (t: number): number => t * t * (3 - 2 * t);

/** Deterministic seeded RNG (mulberry32). */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Value noise + fbm, deterministic and continuous in world (x, vz) space so
// neighbouring segments share edge heights.
function hash2(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}
function fbm(x: number, z: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x;
  let fz = z;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise(fx, fz);
    norm += amp;
    fx = fx * 2.03 + 11.3;
    fz = fz * 2.03 - 7.1;
    amp *= 0.5;
  }
  return sum / norm;
}

// ------------------------------------------------------------------- biomes
type FoliageType = 'pine' | 'broadleaf' | 'palm' | 'cactus' | 'scrub' | 'rock' | 'grass' | 'fence' | 'hay' | 'sign' | 'marker';
const FOLIAGE_TYPES: FoliageType[] = ['pine', 'broadleaf', 'palm', 'cactus', 'scrub', 'rock', 'grass', 'fence', 'hay', 'sign', 'marker'];
const TREE_TYPES = new Set<FoliageType>(['pine', 'broadleaf', 'palm', 'scrub']);
const FIXED_TYPES = new Set<FoliageType>(['fence', 'sign', 'marker']); // road furniture: never thinned by quality

interface BiomeDef {
  fog: number; fogDensity: number;
  zenith: number; horizon: number; haze: number;
  sunColor: number; sunIntensity: number; sunAz: number; sunEl: number; // degrees; az 0 = ahead (-Z)
  hemiSky: number; hemiGround: number; hemiIntensity: number;
  cloud: number; cloudOpacity: number; mist: number;
  wetness: number; water: number; waterOpacity: number;
  ground: number; grassTint: number; mountainH: number;
  shoulder: number; low: number; mid: number; high: number; rockCol: number; accent: number;
  splat: [number, number, number, number]; // terrain detail weights: grass, rock, sand, snow
  shafts: number;                          // forest light-shaft strength
  counts: Record<FoliageType, number>;
  tints: Partial<Record<FoliageType, number>>;
}

const BIOMES: Record<BiomeName, BiomeDef> = {
  alpine: {
    fog: 0xcfe0ee, fogDensity: 0.001,
    zenith: 0x1d5ac6, horizon: 0xd6e9f6, haze: 0xeaf3fa,
    sunColor: 0xfff1da, sunIntensity: 3.2, sunAz: -38, sunEl: 34,
    hemiSky: 0xbdd8f2, hemiGround: 0xe8edf2, hemiIntensity: 0.55,
    cloud: 0xffffff, cloudOpacity: 0.6, mist: 0.1,
    wetness: 0, water: 0x9fc4d8, waterOpacity: 0,
    ground: 0xdfe8ee, grassTint: 0xd4e2e8, mountainH: 155,
    shoulder: 0x8d9299, low: 0xe6edf2, mid: 0xd3e0ea, high: 0xf7fafc, rockCol: 0x666e78, accent: 0x9db8a4,
    splat: [0.3, 0.6, 0, 1], shafts: 0,
    counts: { pine: 48, broadleaf: 3, palm: 0, cactus: 0, scrub: 18, rock: 22, grass: 26, fence: 0, hay: 0, sign: 1, marker: 8 },
    tints: { pine: 0xb9cdd8, broadleaf: 0xa8c0b0, scrub: 0xc4cfc8, rock: 0xcfd8e2, marker: 0xff7a2a },
  },
  desert: {
    fog: 0xf0d3a0, fogDensity: 0.00115,
    zenith: 0x1f6ad4, horizon: 0xf7dcae, haze: 0xfbe9c4,
    sunColor: 0xffe3b0, sunIntensity: 3.6, sunAz: 28, sunEl: 57,
    hemiSky: 0xc4dcf4, hemiGround: 0xe6c491, hemiIntensity: 0.55,
    cloud: 0xfff6e6, cloudOpacity: 0.45, mist: 0.04,
    wetness: 0, water: 0x7fb2c4, waterOpacity: 0,
    ground: 0xe2ba7e, grassTint: 0xd9bd7a, mountainH: 78,
    shoulder: 0xc9a06b, low: 0xe2bb7c, mid: 0xd9a45f, high: 0xc98a4e, rockCol: 0x9a5f3d, accent: 0xeccd8f,
    splat: [0.15, 0.35, 1, 0], shafts: 0,
    counts: { pine: 0, broadleaf: 3, palm: 2, cactus: 14, scrub: 30, rock: 18, grass: 36, fence: 0, hay: 0, sign: 1, marker: 8 },
    tints: { broadleaf: 0xcbb98a, scrub: 0xd8c49a, rock: 0xd8a878 },
  },
  forest: {
    fog: 0xcfe3cf, fogDensity: 0.0017,
    zenith: 0x1e62d0, horizon: 0xdcefd4, haze: 0xeaf4e2,
    sunColor: 0xfff3d8, sunIntensity: 3.1, sunAz: -24, sunEl: 46,
    hemiSky: 0xbfdcf0, hemiGround: 0x5d7a4a, hemiIntensity: 0.5,
    cloud: 0xffffff, cloudOpacity: 0.65, mist: 0.18,
    wetness: 0.35, water: 0x3d6b66, waterOpacity: 0.55,
    ground: 0x4d7a3e, grassTint: 0x5da244, mountainH: 72,
    shoulder: 0x7a6a52, low: 0x4a7c3a, mid: 0x3c6b31, high: 0x2f5d33, rockCol: 0x6f6a5e, accent: 0x6da34c,
    splat: [1, 0.3, 0, 0], shafts: 0.6,
    counts: { pine: 34, broadleaf: 44, palm: 0, cactus: 0, scrub: 24, rock: 10, grass: 80, fence: 0, hay: 0, sign: 1, marker: 8 },
    tints: { scrub: 0xd6e8c8 },
  },
  jungle: {
    fog: 0xb9d2c0, fogDensity: 0.0034,
    zenith: 0x2c6a8a, horizon: 0xd2e4d2, haze: 0xe2efe0,
    sunColor: 0xf2f0d8, sunIntensity: 2.2, sunAz: 18, sunEl: 52,
    hemiSky: 0xaecfc0, hemiGround: 0x2e5230, hemiIntensity: 0.7,
    cloud: 0xe8ece8, cloudOpacity: 0.75, mist: 0.38,
    wetness: 1, water: 0x2c5a52, waterOpacity: 0.9,
    ground: 0x2c5c30, grassTint: 0x2f7d38, mountainH: 88,
    shoulder: 0x5d4c36, low: 0x2e6b34, mid: 0x245c2e, high: 0x1c4a2c, rockCol: 0x5d5a4c, accent: 0x3f8a3d,
    splat: [1, 0.4, 0, 0], shafts: 0.85,
    counts: { pine: 0, broadleaf: 40, palm: 30, cactus: 0, scrub: 30, rock: 8, grass: 90, fence: 0, hay: 0, sign: 1, marker: 8 },
    tints: { broadleaf: 0x9fc49a, palm: 0xcfe8c0, scrub: 0xa8c8a0, rock: 0x9aa48e },
  },
  rural: {
    fog: 0xdfe4c8, fogDensity: 0.00115,
    zenith: 0x2563d4, horizon: 0xe9dfba, haze: 0xf7ecc8,
    sunColor: 0xffe8bc, sunIntensity: 3.3, sunAz: -42, sunEl: 38,
    hemiSky: 0xc2dcf2, hemiGround: 0x8a9a58, hemiIntensity: 0.5,
    cloud: 0xffffff, cloudOpacity: 0.65, mist: 0.08,
    wetness: 0, water: 0x5d8a94, waterOpacity: 0.25,
    ground: 0x5f9040, grassTint: 0x6da344, mountainH: 44,
    shoulder: 0x8a7a5c, low: 0x5f9a42, mid: 0x4f8438, high: 0x41703e, rockCol: 0x7d7668, accent: 0x7fb04e,
    splat: [1, 0.15, 0.15, 0], shafts: 0,
    counts: { pine: 4, broadleaf: 18, palm: 0, cactus: 0, scrub: 12, rock: 6, grass: 70, fence: 20, hay: 4, sign: 1, marker: 8 },
    tints: { pine: 0xe8f0e0, broadleaf: 0xfff2cc },
  },
};
const BIOME_ORDER: BiomeName[] = ['rural', 'forest', 'jungle', 'desert', 'alpine'];
const FIELD_COLORS = [0x6da344, 0x97b04a, 0xcfa94e, 0x7d5f38, 0x4f8438, 0xb0bf58].map((h) => new THREE.Color(h));

// Blended (lerpable) parameter set.
interface Params {
  fog: THREE.Color; fogDensity: number;
  zenith: THREE.Color; horizon: THREE.Color; haze: THREE.Color;
  sunColor: THREE.Color; sunIntensity: number; sunAz: number; sunEl: number;
  hemiSky: THREE.Color; hemiGround: THREE.Color; hemiIntensity: number;
  cloud: THREE.Color; cloudOpacity: number; mist: number;
  wetness: number; water: THREE.Color; waterOpacity: number;
  ground: THREE.Color; grassTint: THREE.Color; mountainH: number;
  splat: THREE.Vector4; shafts: number;
}
function paramsOf(b: BiomeName): Params {
  const d = BIOMES[b];
  return {
    fog: new THREE.Color(d.fog), fogDensity: d.fogDensity,
    zenith: new THREE.Color(d.zenith), horizon: new THREE.Color(d.horizon), haze: new THREE.Color(d.haze),
    sunColor: new THREE.Color(d.sunColor), sunIntensity: d.sunIntensity, sunAz: d.sunAz, sunEl: d.sunEl,
    hemiSky: new THREE.Color(d.hemiSky), hemiGround: new THREE.Color(d.hemiGround), hemiIntensity: d.hemiIntensity,
    cloud: new THREE.Color(d.cloud), cloudOpacity: d.cloudOpacity, mist: d.mist,
    wetness: d.wetness, water: new THREE.Color(d.water), waterOpacity: d.waterOpacity,
    ground: new THREE.Color(d.ground), grassTint: new THREE.Color(d.grassTint), mountainH: d.mountainH,
    splat: new THREE.Vector4(...d.splat), shafts: d.shafts,
  };
}
function cloneParams(p: Params): Params {
  return {
    fog: p.fog.clone(), fogDensity: p.fogDensity,
    zenith: p.zenith.clone(), horizon: p.horizon.clone(), haze: p.haze.clone(),
    sunColor: p.sunColor.clone(), sunIntensity: p.sunIntensity, sunAz: p.sunAz, sunEl: p.sunEl,
    hemiSky: p.hemiSky.clone(), hemiGround: p.hemiGround.clone(), hemiIntensity: p.hemiIntensity,
    cloud: p.cloud.clone(), cloudOpacity: p.cloudOpacity, mist: p.mist,
    wetness: p.wetness, water: p.water.clone(), waterOpacity: p.waterOpacity,
    ground: p.ground.clone(), grassTint: p.grassTint.clone(), mountainH: p.mountainH,
    splat: p.splat.clone(), shafts: p.shafts,
  };
}
function lerpParams(out: Params, a: Params, b: Params, t: number): void {
  out.fog.lerpColors(a.fog, b.fog, t); out.fogDensity = lerp(a.fogDensity, b.fogDensity, t);
  out.zenith.lerpColors(a.zenith, b.zenith, t);
  out.horizon.lerpColors(a.horizon, b.horizon, t);
  out.haze.lerpColors(a.haze, b.haze, t);
  out.sunColor.lerpColors(a.sunColor, b.sunColor, t);
  out.sunIntensity = lerp(a.sunIntensity, b.sunIntensity, t);
  out.sunAz = lerp(a.sunAz, b.sunAz, t); out.sunEl = lerp(a.sunEl, b.sunEl, t);
  out.hemiSky.lerpColors(a.hemiSky, b.hemiSky, t);
  out.hemiGround.lerpColors(a.hemiGround, b.hemiGround, t);
  out.hemiIntensity = lerp(a.hemiIntensity, b.hemiIntensity, t);
  out.cloud.lerpColors(a.cloud, b.cloud, t);
  out.cloudOpacity = lerp(a.cloudOpacity, b.cloudOpacity, t);
  out.mist = lerp(a.mist, b.mist, t);
  out.wetness = lerp(a.wetness, b.wetness, t);
  out.water.lerpColors(a.water, b.water, t);
  out.waterOpacity = lerp(a.waterOpacity, b.waterOpacity, t);
  out.ground.lerpColors(a.ground, b.ground, t);
  out.grassTint.lerpColors(a.grassTint, b.grassTint, t);
  out.mountainH = lerp(a.mountainH, b.mountainH, t);
  out.splat.lerpVectors(a.splat, b.splat, t);
  out.shafts = lerp(a.shafts, b.shafts, t);
}

// ------------------------------------------------------- terrain shape/color
const BIOME_SEED: Record<BiomeName, number> = { alpine: 31.7, desert: 57.3, forest: 13.1, jungle: 71.9, rural: 3.3 };

function heightAt(biome: BiomeName, x: number, vz: number): number {
  const ax = Math.abs(x);
  if (ax <= 11) return -0.06; // flat shoulder, just below road level (no z-fight at edge)
  const s = smoothstep(11, 27, ax);
  const far = smoothstep(30, 135, ax);
  const seed = BIOME_SEED[biome];
  const n1 = fbm(x * 0.014 + seed, vz * 0.014, 4);
  const n2 = fbm(x * 0.045, vz * 0.045 + seed, 3);
  switch (biome) {
    case 'alpine': {
      const ridge = 1 - Math.abs(2 * fbm(x * 0.01 + seed, vz * 0.01, 4) - 1);
      return s * (1.5 + n1 * 7 + n2 * 2) + Math.pow(far, 1.6) * (24 + ridge * 48);
    }
    case 'desert': {
      const dune = Math.max(0, Math.sin(x * 0.05 + vz * 0.021 + n1 * 5));
      return s * (0.7 + n1 * 3 + dune * 1.7) + far * far * (5 + n1 * 11);
    }
    case 'forest':
      return s * (1 + n1 * 5 + n2 * 1.5) + Math.pow(far, 1.4) * (9 + n1 * 17);
    case 'jungle':
      return s * (1.4 + n1 * 5.5 + n2) + Math.pow(far, 1.4) * (13 + n1 * 22);
    case 'rural': {
      let h = s * (0.4 + n1 * 2.2) + far * (2.5 + n1 * 6.5);
      // gentle field terracing far from the road
      const terrace = Math.round(h / 1.4) * 1.4;
      h = lerp(h, terrace, smoothstep(20, 45, ax) * 0.45);
      return h;
    }
  }
}

const _c1 = new THREE.Color();
const _c2 = new THREE.Color();
function terrainColor(biome: BiomeName, x: number, vz: number, h: number, slope: number, out: THREE.Color): void {
  const d = BIOMES[biome];
  const ax = Math.abs(x);
  const patch = fbm(x * 0.06 + 4.7, vz * 0.06, 3);
  const patch2 = fbm(x * 0.008 + 9.2, vz * 0.008, 3);
  out.setHex(d.low);
  out.lerp(_c1.setHex(d.mid), smoothstep(1.5, 11, h));
  out.lerp(_c1.setHex(d.high), smoothstep(12, 40, h));
  out.lerp(_c1.setHex(d.accent), smoothstep(0.6, 0.8, patch) * 0.45);
  out.lerp(_c1.setHex(d.rockCol), smoothstep(0.55, 1.05, slope) * 0.85);

  if (biome === 'rural' && ax > 14) {
    // patchwork fields
    const cx = Math.floor((ax - 14) / 30);
    const cz = Math.floor(vz / 38);
    const idx = Math.floor(hash2(cx * 3 + (x < 0 ? 101 : 7), cz) * FIELD_COLORS.length) % FIELD_COLORS.length;
    out.lerp(FIELD_COLORS[idx], smoothstep(14, 21, ax) * 0.88);
    out.lerp(_c1.setHex(d.rockCol), smoothstep(0.7, 1.1, slope) * 0.5);
  } else if (biome === 'alpine') {
    const snow = Math.max(smoothstep(5, 15, h), smoothstep(0.55, 0.75, patch2) * 0.8)
      * (1 - smoothstep(0.7, 1.25, slope));
    out.lerp(_c1.setHex(0xf4f8fb), snow * 0.9);
  } else if (biome === 'desert') {
    // dune crest lightening + rocky strata on steeper ground
    out.lerp(_c1.setHex(0xf0d49a), smoothstep(0.55, 0.85, patch) * 0.4);
    const strata = 0.5 + 0.5 * Math.sin(h * 0.9 + patch2 * 4);
    out.lerp(_c1.setHex(d.rockCol), smoothstep(0.35, 0.8, slope) * (0.35 + strata * 0.4));
  } else if (biome === 'jungle') {
    out.lerp(_c1.setHex(0x173d22), smoothstep(0.55, 0.8, patch2) * 0.5); // deep shade patches
  }
  // gravel / dirt shoulder next to the asphalt
  out.lerp(_c1.setHex(d.shoulder), 1 - smoothstep(9.5, 14.5, ax));
  const v = 0.92 + patch * 0.16;
  out.r *= v; out.g *= v; out.b *= v;
}

// ------------------------------------------------------------ geometry kit
/** Fill a solid vertex-color attribute (two-tone comes from part colors). */
function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const col = new THREE.Color(hex);
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
interface Xform { x?: number; y?: number; z?: number; rx?: number; ry?: number; rz?: number; sx?: number; sy?: number; sz?: number }
function part(geo: THREE.BufferGeometry, hex: number, t: Xform = {}): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(t.x ?? 0, t.y ?? 0, t.z ?? 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(t.rx ?? 0, t.ry ?? 0, t.rz ?? 0)),
    new THREE.Vector3(t.sx ?? 1, t.sy ?? 1, t.sz ?? 1),
  );
  geo.applyMatrix4(m);
  return paint(geo, hex);
}
/** Cylinder between two points (trunks, branches). */
function tube(a: THREE.Vector3, b: THREE.Vector3, r1: number, r2: number, hex: number): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(r2, r1, len, 7);
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  geo.applyMatrix4(new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1)));
  return paint(geo, hex);
}
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(flat, false);
  if (!merged) throw new Error('environment: geometry merge failed');
  return merged;
}
/** Organic blob: displaced icosahedron, welded + smooth normals. */
function blob(radius: number, seed: number, squashY = 1, detail = 2): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = fbm(v.x * 2.2 + seed, v.y * 2.2 + v.z * 1.8 - seed, 3);
    v.multiplyScalar(0.78 + n * 0.5);
    v.y *= squashY;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo = mergeVertices(geo, 1e-4);
  geo.computeVertexNormals();
  return geo;
}

type Region = readonly [number, number, number, number];
/** Remap a geometry's 0..1 UVs into an atlas region (inset to avoid bleed). */
function atlasUV(geo: THREE.BufferGeometry, r: Region): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const i0 = 0.006;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, r[0] + i0 + uv.getX(i) * (r[2] - r[0] - 2 * i0), r[1] + i0 + uv.getY(i) * (r[3] - r[1] - 2 * i0));
  }
  return geo;
}
/** Crown lighting for foliage cards: normals radiate from an ellipsoid
 *  centre (soft volumetric shading instead of flat planes) and vertex colour
 *  darkens toward the inner/lower crown (baked ambient occlusion). */
function crownShade(geo: THREE.BufferGeometry, cx: number, cy: number, cz: number,
  ry: number, rr: number, y0: number, y1: number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  const col = geo.getAttribute('color') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) - cx, y = pos.getY(i) - cy, z = pos.getZ(i) - cz;
    v.set(x, y * ry, z).normalize();
    v.y += 0.3;
    v.normalize();
    nor.setXYZ(i, v.x, v.y, v.z);
    const radial = clamp(Math.hypot(x, z) / rr, 0, 1);
    const k = lerp(0.5, 1, clamp((pos.getY(i) - y0) / (y1 - y0), 0, 1)) * (0.72 + 0.28 * radial);
    col.setXYZ(i, col.getX(i) * k, col.getY(i) * k, col.getZ(i) * k);
  }
  return geo;
}
function card(w: number, h: number, r: Region, centered = false): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  if (!centered) g.translate(0, h / 2, 0); // base at origin, tip at +Y
  return paint(atlasUV(g, r), 0xffffff);
}
function bark(geo: THREE.BufferGeometry, hex?: number): THREE.BufferGeometry {
  if (hex !== undefined || !geo.getAttribute('color')) paint(geo, hex ?? 0xffffff);
  return atlasUV(geo, ATLAS.bark);
}

/** Conifer: tapering trunk + whorls of needle-branch cards drooping outward. */
function pineGeometry(): THREE.BufferGeometry {
  const rng = mulberry32(4242);
  const trunk = bark(new THREE.CylinderGeometry(0.08, 0.27, 7.6, 7, 1, true));
  trunk.translate(0, 3.8, 0);
  const leaves: THREE.BufferGeometry[] = [];
  const tiers = 12;
  for (let k = 0; k < tiers; k++) {
    const t = k / (tiers - 1);
    const y = 1.25 + t * 6.1;
    const len = lerp(2.35, 0.5, Math.pow(t, 0.85)) * (0.9 + rng() * 0.2);
    const n = k > tiers - 3 ? 4 : 6;
    for (let i = 0; i < n; i++) {
      const yaw = (i / n) * Math.PI * 2 + k * 0.93 + rng() * 0.45;
      const droop = lerp(0.5, 0.08, t) + rng() * 0.12;
      for (let c = 0; c < 2; c++) {
        const g = card(len * 0.9, len, ATLAS.pine);
        if (c === 1) g.rotateY(Math.PI / 2); // crossed card: vertical, adds volume from the side
        g.rotateX(-Math.PI / 2 - droop);       // lay outward (tip → -Z), droop down
        g.rotateY(yaw);
        g.translate(0, y, 0);
        leaves.push(g);
      }
    }
  }
  for (let c = 0; c < 2; c++) { // leader tip
    const g = card(0.8, 1.5, ATLAS.pine);
    g.rotateY(c * Math.PI / 2);
    g.translate(0, 6.9, 0);
    leaves.push(g);
  }
  const crown = crownShade(mergeParts(leaves), 0, 4.2, 0, 0.45, 2.2, 1.0, 7.6);
  return mergeParts([trunk, crown]);
}
/** Deciduous: forked trunk + clustered leaf cards on an ellipsoid crown. */
function broadleafGeometry(): THREE.BufferGeometry {
  const rng = mulberry32(777);
  const top = new THREE.Vector3(0.15, 2.5, 0);
  const wood: THREE.BufferGeometry[] = [bark(tube(new THREE.Vector3(0, 0, 0), top, 0.33, 0.18, 0xffffff))];
  const tips: THREE.Vector3[] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + rng();
    const tip = new THREE.Vector3(Math.cos(a) * (1.1 + rng() * 0.6), 3.6 + rng() * 1.1, Math.sin(a) * (1.1 + rng() * 0.6));
    tips.push(tip);
    wood.push(bark(tube(top, tip, 0.13, 0.06, 0xffffff)));
  }
  const cx = 0.1, cy = 4.55, rx = 2.35, ryy = 1.85;
  const leaves: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 22; i++) {
    // points biased to the crown shell (dense silhouette, open interior)
    const u = rng() * 2 - 1, th = rng() * Math.PI * 2, rad = 0.55 + 0.45 * Math.sqrt(rng());
    const s2 = Math.sqrt(1 - u * u);
    const px = cx + Math.cos(th) * s2 * rx * rad, py = cy + u * ryy * rad, pz = Math.sin(th) * s2 * rx * rad;
    const size = 1.7 + rng() * 0.8;
    for (let c = 0; c < 2; c++) {
      const g = card(size, size, ATLAS.leaf, true);
      g.rotateY(rng() * Math.PI);
      g.rotateX((rng() - 0.5) * 1.4);
      g.rotateZ((rng() - 0.5) * 0.8);
      g.translate(px, py, pz);
      leaves.push(g);
    }
  }
  const crown = crownShade(mergeParts(leaves), cx, cy, 0, 1.0, rx, 2.8, 6.4);
  return mergeParts([...wood, crown]);
}
function palmGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // curved trunk from stacked segments
  let prev = new THREE.Vector3(0, 0, 0);
  for (let i = 1; i <= 4; i++) {
    const p = new THREE.Vector3(i * i * 0.085, i * 1.42, 0);
    parts.push(bark(tube(prev, p, 0.23 - i * 0.025, 0.2 - i * 0.025, i % 2 ? 0xd8c8a8 : 0xc4b494)));
    prev = p;
  }
  const crown = prev.clone();
  // fronds: bent, tapered leaflet cards fanned around the crown
  const fronds: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 12; i++) {
    const frond = new THREE.PlaneGeometry(1.9, 3.3, 1, 5);
    atlasUV(frond, ATLAS.frond);
    const pos = frond.getAttribute('position');
    for (let j = 0; j < pos.count; j++) {
      const y = pos.getY(j) + 1.65; // 0..3.3 along frond
      const t = y / 3.3;
      pos.setY(j, y);
      pos.setZ(j, -t * t * 1.5);
    }
    frond.computeVertexNormals();
    frond.rotateX(-0.95 - (i % 3) * 0.16); // tilt outward first, then yaw around crown
    fronds.push(part(frond, 0xffffff, { x: crown.x, y: crown.y, z: crown.z, ry: (i / 12) * Math.PI * 2 }));
  }
  parts.push(crownShade(mergeParts(fronds), crown.x, crown.y + 0.4, crown.z, 1.4, 2.6, crown.y - 2, crown.y + 1));
  for (let i = 0; i < 3; i++) {
    parts.push(bark(part(new THREE.SphereGeometry(0.17, 8, 6), 0x9aa05a, {
      x: crown.x + Math.cos(i * 2.1) * 0.28, y: crown.y - 0.22, z: Math.sin(i * 2.1) * 0.28,
    })));
  }
  return mergeParts(parts);
}
function cactusGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.CylinderGeometry(0.34, 0.4, 3.1, 10), 0x3f7d44, { y: 1.55 }),
    part(new THREE.SphereGeometry(0.34, 10, 7), 0x478a4c, { y: 3.1 }),
    part(new THREE.CylinderGeometry(0.19, 0.19, 0.85, 8), 0x3a7440, { x: -0.62, y: 1.85, rz: Math.PI / 2 }),
    part(new THREE.CylinderGeometry(0.19, 0.21, 1.25, 8), 0x41824a, { x: -1.0, y: 2.35 }),
    part(new THREE.SphereGeometry(0.19, 8, 6), 0x478a4c, { x: -1.0, y: 2.97 }),
    part(new THREE.CylinderGeometry(0.17, 0.17, 0.75, 8), 0x3a7440, { x: 0.58, y: 2.25, rz: Math.PI / 2 }),
    part(new THREE.CylinderGeometry(0.17, 0.19, 1.05, 8), 0x41824a, { x: 0.92, y: 2.7 }),
    part(new THREE.SphereGeometry(0.17, 8, 6), 0x478a4c, { x: 0.92, y: 3.22 }),
  ]);
}
/** Bush: low dome of crossed leaf cards (same atlas/material as trees). */
function scrubGeometry(): THREE.BufferGeometry {
  const rng = mulberry32(2121);
  const leaves: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 14; i++) {
    const th = rng() * Math.PI * 2, rad = Math.sqrt(rng()) * 0.85;
    const px = Math.cos(th) * rad, pz = Math.sin(th) * rad;
    const py = 0.32 + (1 - rad / 0.85) * 0.38 + rng() * 0.12;
    const size = 0.85 + rng() * 0.45;
    for (let c = 0; c < 2; c++) {
      const g = card(size, size, ATLAS.leaf, true);
      g.rotateY(rng() * Math.PI + c * Math.PI / 2);
      g.rotateX((rng() - 0.5) * 0.9);
      g.translate(px, py, pz);
      leaves.push(g);
    }
  }
  return crownShade(mergeParts(leaves), 0, 0.4, 0, 1.6, 0.9, 0, 1.1);
}
function rockGeometry(): THREE.BufferGeometry {
  const geo = blob(1, 42.6, 0.74, 3);
  geo.translate(0, 0.42, 0);
  return paint(geo, 0x8a8d90);
}
function grassGeometry(): THREE.BufferGeometry {
  const a = new THREE.PlaneGeometry(0.9, 0.6);
  a.translate(0, 0.28, 0);
  const b = a.clone();
  b.rotateY(Math.PI / 2);
  return mergeParts([paint(a, 0xffffff), paint(b, 0xf2f2f2)]);
}
function fenceGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.BoxGeometry(0.13, 1.05, 0.13), 0x7d5f3d, { y: 0.52, z: -1.95 }),
    part(new THREE.BoxGeometry(0.13, 1.05, 0.13), 0x86663f, { y: 0.52, z: 1.95 }),
    part(new THREE.BoxGeometry(0.05, 0.1, 4), 0x9a7a52, { y: 0.88 }),
    part(new THREE.BoxGeometry(0.05, 0.1, 4), 0x8f7050, { y: 0.52 }),
  ]);
}
function hayGeometry(): THREE.BufferGeometry {
  const bale = new THREE.CylinderGeometry(0.85, 0.85, 1.35, 14);
  bale.rotateZ(Math.PI / 2);
  bale.translate(0, 0.85, 0);
  return paint(bale, 0xd9b95c);
}
function houseGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.BoxGeometry(6.4, 3.4, 5.2), 0xf2ead8, { y: 1.7 }),
    part(new THREE.ConeGeometry(4.9, 2.4, 4), 0x8a4a3a, { y: 4.6, ry: Math.PI / 4, sx: 1.02, sz: 0.84 }),
    part(new THREE.BoxGeometry(0.55, 1.5, 0.55), 0xa85a4a, { x: 1.9, y: 5.2, z: -0.8 }),
    part(new THREE.BoxGeometry(1.0, 2.1, 0.1), 0x5d4630, { y: 1.05, z: 2.63 }),
    part(new THREE.BoxGeometry(1.15, 1.15, 0.08), 0x2e4454, { x: -2.0, y: 2.0, z: 2.63 }),
    part(new THREE.BoxGeometry(1.15, 1.15, 0.08), 0x36505f, { x: 2.0, y: 2.0, z: 2.63 }),
    part(new THREE.BoxGeometry(0.08, 1.15, 1.15), 0x2e4454, { x: 3.23, y: 2.0 }),
    part(new THREE.BoxGeometry(0.08, 1.15, 1.15), 0x36505f, { x: -3.23, y: 2.0 }),
  ]);
}
function barnGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.BoxGeometry(7.2, 4.2, 9), 0xa83a30, { y: 2.1 }),
    part(new THREE.ConeGeometry(5.6, 2.8, 4), 0x5d5a58, { y: 5.6, ry: Math.PI / 4, sx: 0.95, sz: 1.22 }),
    part(new THREE.BoxGeometry(2.6, 3.1, 0.12), 0x8f3128, { y: 1.55, z: 4.55 }),
    part(new THREE.BoxGeometry(2.8, 0.18, 0.14), 0xf2ead8, { y: 3.15, z: 4.56 }),
    part(new THREE.BoxGeometry(0.18, 3.2, 0.14), 0xf2ead8, { x: -1.35, y: 1.6, z: 4.56 }),
    part(new THREE.BoxGeometry(0.18, 3.2, 0.14), 0xf2ead8, { x: 1.35, y: 1.6, z: 4.56 }),
    part(new THREE.CylinderGeometry(1.25, 1.25, 7.5, 12), 0xb9bec2, { x: 5.4, y: 3.75, z: -2.4 }),
    part(new THREE.SphereGeometry(1.25, 12, 7), 0x9aa0a5, { x: 5.4, y: 7.5, z: -2.4, sy: 0.62 }),
  ]);
}
/** Curve-warning chevron board on twin posts, facing oncoming traffic (+Z). */
function signGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    part(new THREE.CylinderGeometry(0.045, 0.045, 2.3, 6), 0x9aa0a6, { x: -0.55, y: 1.15 }),
    part(new THREE.CylinderGeometry(0.045, 0.045, 2.3, 6), 0x9aa0a6, { x: 0.55, y: 1.15 }),
    part(new THREE.BoxGeometry(1.62, 0.82, 0.035), 0xb8bcc2, { y: 1.95, z: 0.05 }),   // aluminium back + border
    part(new THREE.BoxGeometry(1.52, 0.72, 0.03), 0x173a8a, { y: 1.95, z: 0.07 }),    // blue face
  ];
  for (let i = 0; i < 3; i++) {
    const x = -0.42 + i * 0.42;
    parts.push(part(new THREE.BoxGeometry(0.36, 0.085, 0.02), 0xf4f6f8, { x: x - 0.02, y: 2.07, z: 0.09, rz: -0.72 }));
    parts.push(part(new THREE.BoxGeometry(0.36, 0.085, 0.02), 0xf4f6f8, { x: x - 0.02, y: 1.83, z: 0.09, rz: 0.72 }));
  }
  return mergeParts(parts);
}
/** Roadside delineator post (alpine instances become tall orange snow poles). */
function markerGeometry(): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.BoxGeometry(0.11, 1.1, 0.11), 0xf0f0ee, { y: 0.55 }),
    part(new THREE.BoxGeometry(0.115, 0.2, 0.115), 0x1b1b1d, { y: 0.86 }),
    part(new THREE.BoxGeometry(0.07, 0.11, 0.02), 0xffa21a, { y: 0.86, z: 0.065 }),
  ]);
}
/** Guardrails both sides for one 40 m segment: galvanised W-beam on I-section
 *  posts with spacer blocks and red/white delineators. */
function guardrailGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // W-beam profile (depth toward road, height), two ridges, 3 mm sheet
  const prof: Array<[number, number]> = [[0, 0], [0.07, 0.045], [0.075, 0.12], [0.022, 0.155], [0.075, 0.19], [0.07, 0.265], [0, 0.31]];
  for (const side of [-1, 1]) {
    const x = side * 8.55;
    const shape = new THREE.Shape();
    prof.forEach(([d, h], i) => (i ? shape.lineTo(-side * d, h) : shape.moveTo(-side * d, h)));
    for (let i = prof.length - 1; i >= 0; i--) shape.lineTo(-side * (prof[i][0] - 0.012), prof[i][1]);
    shape.closePath();
    const beam = new THREE.ExtrudeGeometry(shape, { depth: 40, bevelEnabled: false, steps: 1, curveSegments: 1 });
    beam.translate(x, 0.45, -40);
    parts.push(paint(beam, 0xc9ced4));
    for (let i = 0; i < 10; i++) {
      const z = -2 - i * 4;
      const px = x + side * 0.16;
      parts.push(part(new THREE.BoxGeometry(0.022, 0.8, 0.12), 0x80868c, { x: px, y: 0.36, z }));          // web
      parts.push(part(new THREE.BoxGeometry(0.1, 0.8, 0.016), 0x868c92, { x: px, y: 0.36, z: z - 0.06 })); // flanges
      parts.push(part(new THREE.BoxGeometry(0.1, 0.8, 0.016), 0x868c92, { x: px, y: 0.36, z: z + 0.06 }));
      parts.push(part(new THREE.BoxGeometry(0.12, 0.2, 0.08), 0x6e747a, { x: x + side * 0.06, y: 0.6, z })); // spacer
      if (i % 2 === 0) {
        parts.push(part(new THREE.BoxGeometry(0.05, 0.18, 0.2), i % 4 === 0 ? 0xd8342c : 0xf2f2f2,
          { x: x - side * 0.09, y: 0.86, z }));
      }
    }
  }
  return mergeParts(parts);
}
function cloudGeometry(): THREE.BufferGeometry {
  const puffs: Array<[number, number, number, number]> = [
    [0, 0, 0, 1], [-0.85, -0.12, 0.15, 0.72], [0.85, -0.1, -0.1, 0.78],
    [-0.35, 0.28, -0.25, 0.66], [0.42, 0.32, 0.28, 0.6], [0, -0.22, 0.55, 0.7],
  ];
  return mergeParts(puffs.map(([x, y, z, r], i) =>
    part(blob(r, 60 + i * 7.3, 0.72, 1), 0xffffff, { x, y, z })));
}

// ----------------------------------------------------------------- textures
function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
function grassTexture(): THREE.CanvasTexture {
  const rng = mulberry32(1234);
  return canvasTexture(128, 128, (ctx) => {
    ctx.clearRect(0, 0, 128, 128);
    ctx.lineCap = 'round';
    for (let i = 0; i < 140; i++) {
      const x = 6 + rng() * 116;
      const lean = (rng() - 0.5) * 46;
      const top = 8 + rng() * 52;
      const shade = 205 + Math.floor(rng() * 50);
      ctx.strokeStyle = `rgba(${shade - 25},${shade},${shade - 55},0.95)`;
      ctx.lineWidth = 1.6 + rng() * 1.8;
      ctx.beginPath();
      ctx.moveTo(x, 128);
      ctx.quadraticCurveTo(x + lean * 0.3, 78, x + lean, top);
      ctx.stroke();
    }
  });
}
function rainTexture(): THREE.CanvasTexture {
  return canvasTexture(16, 64, (ctx) => {
    const g = ctx.createLinearGradient(0, 0, 0, 64);
    g.addColorStop(0, 'rgba(200,220,240,0)');
    g.addColorStop(0.5, 'rgba(210,230,250,0.85)');
    g.addColorStop(1, 'rgba(200,220,240,0)');
    ctx.fillStyle = g;
    ctx.fillRect(6.5, 0, 3, 64);
  });
}
function waterTexture(): THREE.CanvasTexture {
  const rng = mulberry32(777);
  const tex = canvasTexture(64, 256, (ctx) => {
    ctx.fillStyle = '#33555e';
    ctx.fillRect(0, 0, 64, 256);
    for (let i = 0; i < 90; i++) {
      ctx.strokeStyle = `rgba(190,220,230,${0.08 + rng() * 0.22})`;
      ctx.lineWidth = 1 + rng() * 2;
      const x = rng() * 64;
      const y = rng() * 256;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rng() - 0.5) * 6, y + 18 + rng() * 42);
      ctx.stroke();
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 64);
  return tex;
}

// ------------------------------------------------------------------- shaders
const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
  }`;
function skyFragment(tonemap: boolean): string {
  return /* glsl */ `
  uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uHaze;
  uniform vec3 uSunDir; uniform vec3 uSunColor; uniform float uSunIntensity;
  uniform vec3 uCloudColor; uniform float uCloudCover; uniform float uTime;
  varying vec3 vDir;
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float cfbm(vec2 p) {
    float s = 0.0; float a = 0.5;
    for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
    return s;
  }
  void main() {
    vec3 dir = normalize(vDir);
    float h = dir.y;
    vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.34));
    col = mix(col, uHaze, exp(-abs(h) * 9.0) * 0.5);            // horizon haze band
    col = mix(col, uHaze * 0.92, smoothstep(0.0, -0.18, h));    // below-horizon ground haze
    float sunDot = max(dot(dir, uSunDir), 0.0);
    col += uSunColor * pow(sunDot, 6.0) * 0.16 * uSunIntensity; // wide glow
    col += uSunColor * pow(sunDot, 90.0) * 0.45 * uSunIntensity; // inner halo
    float disc = smoothstep(0.9993, 0.99975, sunDot);
    col += uSunColor * disc * 14.0 * uSunIntensity;              // sun disc
    if (h > 0.0) {                                               // cumulus/stratus layer on a virtual plane
      vec2 cp = dir.xz / (h + 0.09) * 0.85 + vec2(uTime * 0.006, uTime * 0.0022);
      float n = cfbm(cp) * 0.72 + cfbm(cp * 2.7 + 3.1) * 0.28;
      float cov = uCloudCover;
      float dens = smoothstep(1.0 - cov, 1.0 - cov + 0.3, n);
      vec2 toSun = normalize(uSunDir.xz + 1e-4) * 0.12;
      float nl = cfbm(cp + toSun) * 0.72 + cfbm((cp + toSun) * 2.7 + 3.1) * 0.28;
      float selfShadow = clamp((nl - n) * 4.0 + 0.45, 0.0, 1.0);
      vec3 cc = uCloudColor * mix(1.08, 0.62, selfShadow);
      cc += uSunColor * pow(sunDot, 7.0) * 0.6 * (1.0 - dens) * uSunIntensity; // silver lining
      float fade = smoothstep(0.0, 0.16, h);
      col = mix(col, cc, dens * fade * 0.95);
    }
    col += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;              // dither vs banding
    gl_FragColor = vec4(col, 1.0);
    ${tonemap ? '#include <tonemapping_fragment>\n#include <colorspace_fragment>' : ''}
  }`;
}
const CLOUD_VERT = /* glsl */ `
  varying vec3 vNormal; varying vec3 vViewDir; varying float vLocalY;
  void main() {
    vLocalY = position.y;
    vec4 wp = vec4(position, 1.0);
    vec3 n = normal;
    #ifdef USE_INSTANCING
      wp = instanceMatrix * wp;
      n = mat3(instanceMatrix) * n;
    #endif
    wp = modelMatrix * wp;
    vNormal = normalize(mat3(modelMatrix) * n);
    vViewDir = cameraPosition - wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;
const CLOUD_FRAG = /* glsl */ `
  uniform vec3 uColor; uniform vec3 uSunDir; uniform float uOpacity;
  varying vec3 vNormal; varying vec3 vViewDir; varying float vLocalY;
  void main() {
    vec3 n = normalize(vNormal);
    vec3 v = normalize(vViewDir);
    float facing = abs(dot(n, v));
    float alpha = uOpacity * pow(facing, 1.6);                 // soft silhouette
    float shade = 0.74 + 0.36 * max(dot(n, uSunDir), 0.0);
    shade *= 0.82 + 0.18 * smoothstep(-0.7, 0.8, vLocalY);      // darker bellies
    gl_FragColor = vec4(uColor * shade, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// ------------------------------------------------------------------ segments
const SEG_COUNT = 14;
const SEG_LEN = 40;
const WORLD_LEN = SEG_COUNT * SEG_LEN; // 560 m loop, z in [-520, +40]
const TRANSITION_M = 300;
const BIOME_CYCLE_M = 1400;
const TERRAIN_COLS = [7.2, 8.6, 10, 11.5, 14, 17.5, 22, 28, 36, 46, 58, 74, 94, 118, 145, 178];
const TERRAIN_ROWS = 11; // z = 0, -4, ..., -40

interface InstanceData {
  x: number; y: number; z: number;
  qx: number; qy: number; qz: number; qw: number;
  sx: number; sy: number; sz: number;
  r: number; g: number; b: number;
}
type Layout = Record<FoliageType, InstanceData[]>;
function emptyLayout(): Layout {
  return { pine: [], broadleaf: [], palm: [], cactus: [], scrub: [], rock: [], grass: [], fence: [], hay: [], sign: [], marker: [] };
}
interface PropData { x: number; y: number; z: number; ry: number; scale: number }
interface TerrainSide {
  mesh: THREE.Mesh;
  fromY: Float32Array; toY: Float32Array;
  fromCol: Float32Array; toCol: Float32Array;
}
interface Segment {
  group: THREE.Group;
  virtualZ: number; // continuous "world" z of segment origin for noise sampling
  terrain: [TerrainSide, TerrainSide];
  meshes: Record<FoliageType, THREE.InstancedMesh>;
  fromLayout: Layout;
  toLayout: Layout;
  house: THREE.Mesh; barn: THREE.Mesh;
  houseData: PropData | null; barnData: PropData | null;
}

export function createEnvironment(scene: THREE.Scene, renderer: THREE.WebGLRenderer): Environment {
  const group = new THREE.Group();
  group.name = 'environment';
  scene.add(group);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoft was removed in three r188

  const fog = new THREE.FogExp2(0xdfe4c8, 0.0014);
  scene.fog = fog;
  const background = new THREE.Color(0xf2e3bb);
  scene.background = background; // fallback if the sky dome is beyond camera far

  // ---- lights
  const sun = new THREE.DirectionalLight(0xffe8bc, 3.3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -50; sc.right = 50; sc.top = 50; sc.bottom = -50;
  sc.near = 40; sc.far = 340;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.6;
  group.add(sun);
  group.add(sun.target);
  const hemi = new THREE.HemisphereLight(0xc2dcf2, 0x8a9a58, 0.5);
  group.add(hemi);

  // ---- sky dome + PMREM environment
  const skyUniforms: Record<string, THREE.IUniform> = {
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uHaze: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color() },
    uSunIntensity: { value: 1 },
    uCloudColor: { value: new THREE.Color(0xffffff) },
    uCloudCover: { value: 0.4 },
    uTime: { value: 0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT, fragmentShader: skyFragment(true),
    uniforms: skyUniforms, side: THREE.BackSide, depthWrite: false, fog: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(820, 40, 24), skyMat);
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  group.add(sky);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const pmremScene = new THREE.Scene();
  const pmremMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT, fragmentShader: skyFragment(false),
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  pmremMat.uniforms = skyUniforms; // share live uniform values
  pmremScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 20), pmremMat));
  let envRT: THREE.WebGLRenderTarget | null = null;
  function regenEnvironment(): void {
    const rt = pmrem.fromScene(pmremScene, 0.04);
    if (envRT) envRT.dispose();
    envRT = rt;
    scene.environment = rt.texture;
  }

  // ---- distant ground disc (fills between terrain skirt and mountains)
  const groundMat = new THREE.MeshStandardMaterial({ color: 0x6d9a48, roughness: 1, metalness: 0 });
  const groundGeo = new THREE.CircleGeometry(800, 56);
  groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.y = -0.45;
  ground.frustumCulled = false;
  group.add(ground);

  // ---- mountain ring (gap along the road corridor, morphs per biome)
  const MTN_ANGLES = 180;
  const MTN_RADII = [640, 560, 505, 462, 428, 398];
  const MTN_PROFILE: Record<BiomeName, number[]> = {
    alpine: [-0.03, 0.34, 0.72, 1, 0.55, 0.14],
    desert: [-0.03, 0.55, 0.9, 1, 0.68, 0.22],
    forest: [-0.03, 0.4, 0.75, 1, 0.6, 0.18],
    jungle: [-0.03, 0.4, 0.75, 1, 0.6, 0.18],
    rural: [-0.03, 0.45, 0.8, 1, 0.62, 0.2],
  };
  const mtnVertCount = MTN_ANGLES * MTN_RADII.length;
  const mtnGeo = new THREE.BufferGeometry();
  {
    const pos = new Float32Array(mtnVertCount * 3);
    const col = new Float32Array(mtnVertCount * 3).fill(1);
    for (let i = 0; i < MTN_ANGLES; i++) {
      const a = (i / MTN_ANGLES) * Math.PI * 2;
      for (let j = 0; j < MTN_RADII.length; j++) {
        const k = (i * MTN_RADII.length + j) * 3;
        pos[k] = Math.sin(a) * MTN_RADII[j];
        pos[k + 1] = 0;
        pos[k + 2] = -Math.cos(a) * MTN_RADII[j];
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < MTN_ANGLES; i++) {
      const i2 = (i + 1) % MTN_ANGLES;
      for (let j = 0; j < MTN_RADII.length - 1; j++) {
        const a = i * MTN_RADII.length + j;
        const b = i2 * MTN_RADII.length + j;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    mtnGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    mtnGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    mtnGeo.setIndex(idx);
  }
  function genMountain(biome: BiomeName): { y: Float32Array; col: Float32Array } {
    const d = BIOMES[biome];
    const profile = MTN_PROFILE[biome];
    const y = new Float32Array(mtnVertCount);
    const col = new Float32Array(mtnVertCount * 3);
    const c = new THREE.Color();
    for (let i = 0; i < MTN_ANGLES; i++) {
      const a = (i / MTN_ANGLES) * Math.PI * 2;
      let hBase = d.mountainH * (0.52 + 0.62 * fbm(Math.cos(a) * 2.3 + BIOME_SEED[biome], Math.sin(a) * 2.3, 3));
      if (biome === 'desert') hBase = 16 + Math.round(hBase / 15) * 15; // flat mesa tops
      for (let j = 0; j < MTN_RADII.length; j++) {
        const k = i * MTN_RADII.length + j;
        const x = Math.sin(a) * MTN_RADII[j];
        // keep the road corridor (ahead/behind, small |x|) open: valley notch
        const corridor = smoothstep(55, 300, Math.abs(x));
        const h = j === 0 ? -7 : hBase * corridor * profile[j];
        y[k] = h;
        const frac = clamp(h / (d.mountainH * 1.05), 0, 1);
        c.setHex(d.low).lerp(_c1.setHex(d.mid), smoothstep(0.05, 0.45, frac));
        c.lerp(_c1.setHex(d.high), smoothstep(0.45, 0.85, frac));
        if (biome === 'alpine') c.lerp(_c1.setHex(0xf6fafc), smoothstep(0.4, 0.62, frac) * 0.95);
        if (biome === 'desert') {
          const strata = 0.5 + 0.5 * Math.sin(h * 0.32);
          c.lerp(_c1.setHex(d.rockCol), 0.25 + strata * 0.45);
          c.lerp(_c1.setHex(0xe8c48c), smoothstep(0.8, 1, frac) * 0.5);
        }
        if (j === MTN_RADII.length - 1) c.lerp(_c1.setHex(d.low), 0.55); // foothill row greener
        col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      }
    }
    return { y, col };
  }
  const mountainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  // near terrain: vertex-colour base + procedural splat detail (grass/rock/sand/snow
  // channels, two scales to break tiling), slope-driven rock, detail normal map.
  const tmaps = terrainMaps();
  const splatU = { value: new THREE.Vector4(1, 0, 0, 0) };
  const wetU = { value: 0 };
  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 1, metalness: 0,
    normalMap: tmaps.normalMap, normalScale: new THREE.Vector2(0.85, 0.85),
  });
  terrainMat.onBeforeCompile = (sh) => {
    sh.uniforms.uDetail = { value: tmaps.detail };
    sh.uniforms.uSplat = splatU;
    sh.uniforms.uWet = wetU;
    sh.vertexShader = 'varying vec3 vWN;\nvarying vec2 vTUv;\n' + sh.vertexShader
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n\tvWN = normalize( mat3( modelMatrix ) * objectNormal );')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvTUv = position.xz * 0.2;');
    sh.fragmentShader = 'uniform sampler2D uDetail;\nuniform vec4 uSplat;\nuniform float uWet;\nvarying vec3 vWN;\nvarying vec2 vTUv;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
      vec4 dd = texture2D(uDetail, vTUv) * 0.62 + texture2D(uDetail, vTUv * 0.23 + vec2(0.37, 0.71)) * 0.38;
      float slopeT = 1.0 - clamp(vWN.y, 0.0, 1.0);
      float rockW = smoothstep(0.16, 0.42, slopeT);
      float lumT = dot(diffuseColor.rgb, vec3(0.333));
      float snowW = uSplat.w * smoothstep(0.62, 0.8, lumT) * (1.0 - rockW);
      float det = dot(dd.rgb, uSplat.xyz) / max(uSplat.x + uSplat.y + uSplat.z, 1e-3);
      det = mix(det, dd.g, rockW);
      det = mix(det, dd.a, snowW);
      diffuseColor.rgb *= 0.68 + 0.64 * det;
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.85, 0.83, 0.8), rockW * 0.6);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor - snowW * 0.3 - uWet * 0.3 * (1.0 - rockW), 0.35, 1.0);`);
  };
  terrainMat.customProgramCacheKey = () => 'nv-terrain-splat';
  const mountains = new THREE.Mesh(mtnGeo, mountainMat);
  mountains.frustumCulled = false;
  group.add(mountains);
  let mtnFrom = genMountain('rural');
  let mtnTo = mtnFrom;
  function applyMountain(t: number): void {
    const pos = mtnGeo.getAttribute('position') as THREE.BufferAttribute;
    const col = mtnGeo.getAttribute('color') as THREE.BufferAttribute;
    const pa = pos.array as Float32Array;
    const ca = col.array as Float32Array;
    for (let k = 0; k < mtnVertCount; k++) {
      pa[k * 3 + 1] = lerp(mtnFrom.y[k], mtnTo.y[k], t);
      ca[k * 3] = lerp(mtnFrom.col[k * 3], mtnTo.col[k * 3], t);
      ca[k * 3 + 1] = lerp(mtnFrom.col[k * 3 + 1], mtnTo.col[k * 3 + 1], t);
      ca[k * 3 + 2] = lerp(mtnFrom.col[k * 3 + 2], mtnTo.col[k * 3 + 2], t);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    mtnGeo.computeVertexNormals();
  }

  const _col0 = new THREE.Color();
  // ---- low mist (soft-shader instanced blobs; sky clouds live in the sky shader)
  const cloudGeo = cloudGeometry();
  function cloudMaterial(opacity: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: CLOUD_VERT, fragmentShader: CLOUD_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color(0xffffff) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uOpacity: { value: opacity },
      },
      transparent: true, depthWrite: false, fog: false,
    });
  }
  const mistMat = cloudMaterial(0.1);
  const MIST_COUNT = 42;
  const mist = new THREE.InstancedMesh(cloudGeo, mistMat, MIST_COUNT);
  mist.frustumCulled = false;
  mist.renderOrder = 3;
  interface MistPuff { x: number; y: number; z: number; sx: number; sy: number; sz: number; phase: number }
  const mistPuffs: MistPuff[] = [];
  {
    const rng = mulberry32(9091);
    for (let i = 0; i < MIST_COUNT; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      mistPuffs.push({
        x: side * (18 + rng() * 85), y: 2.5 + rng() * 5, z: -rng() * 430,
        sx: 34 + rng() * 55, sy: 3.5 + rng() * 3, sz: 14 + rng() * 20,
        phase: rng() * Math.PI * 2,
      });
    }
  }
  group.add(mist);

  // ---- light shafts through the canopy (forest/jungle), leaning from the sun
  const shaftTex = canvasTexture(64, 256, (ctx) => {
    const v = ctx.createLinearGradient(0, 0, 0, 256);
    v.addColorStop(0, 'rgba(255,255,255,0)');
    v.addColorStop(0.18, 'rgba(255,255,255,0.9)');
    v.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, 64, 256);
    ctx.globalCompositeOperation = 'destination-in';
    const h = ctx.createLinearGradient(0, 0, 64, 0);
    h.addColorStop(0, 'rgba(0,0,0,0)'); h.addColorStop(0.5, 'rgba(0,0,0,1)'); h.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = h; ctx.fillRect(0, 0, 64, 256);
  });
  const shaftMat = new THREE.MeshBasicMaterial({
    map: shaftTex, color: 0xfff0c8, transparent: true, opacity: 0, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
  });
  const shaftGeo = new THREE.PlaneGeometry(1, 1);
  shaftGeo.translate(0, -0.5, 0); // pivot at the top (canopy), hangs down
  const SHAFT_COUNT = 34;
  const shafts = new THREE.InstancedMesh(shaftGeo, shaftMat, SHAFT_COUNT);
  shafts.frustumCulled = false;
  shafts.renderOrder = 5;
  interface Shaft { x: number; z: number; w: number; h: number; phase: number }
  const shaftData: Shaft[] = [];
  {
    const rng = mulberry32(3131);
    for (let i = 0; i < SHAFT_COUNT; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      shaftData.push({ x: side * (9 + Math.pow(rng(), 1.4) * 34), z: -40 - rng() * 260, w: 0.7 + rng() * 2.2, h: 15 + rng() * 9, phase: rng() * 6.28 });
      shafts.setColorAt(i, _col0.setScalar(0.55 + rng() * 0.45));
    }
  }
  group.add(shafts);

  // ---- rain (points with streak sprite; opacity follows wetness)
  const RAIN_COUNT = 3600;
  const rainPos = new Float32Array(RAIN_COUNT * 3);
  const rainSpeed = new Float32Array(RAIN_COUNT);
  {
    const rng = mulberry32(5150);
    for (let i = 0; i < RAIN_COUNT; i++) {
      rainPos[i * 3] = (rng() - 0.5) * 90;
      rainPos[i * 3 + 1] = rng() * 40;
      rainPos[i * 3 + 2] = 18 - rng() * 115;
      rainSpeed[i] = 24 + rng() * 14;
    }
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.PointsMaterial({
    size: 0.6, map: rainTexture(), transparent: true, opacity: 0,
    depthWrite: false, color: 0xdceaf5, sizeAttenuation: true,
  });
  const rain = new THREE.Points(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.renderOrder = 6;
  rain.visible = false;
  group.add(rain);

  // ---- ditch water strips outside the guardrails (wet biomes)
  const waterTex = waterTexture();
  const waterMat = new THREE.MeshStandardMaterial({
    map: waterTex, transparent: true, opacity: 0, roughness: 0.06,
    metalness: 0.1, envMapIntensity: 1.3, depthWrite: false,
  });
  for (const side of [-1, 1]) {
    const wg = new THREE.PlaneGeometry(1.3, 580);
    wg.rotateX(-Math.PI / 2);
    const water = new THREE.Mesh(wg, waterMat);
    water.position.set(side * 10.15, 0.04, -240);
    water.renderOrder = 2;
    water.frustumCulled = false;
    group.add(water);
  }

  // ---- shared materials / geometries
  const foliageMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide,
  });
  const grassMat = new THREE.MeshStandardMaterial({
    map: grassTexture(), vertexColors: true, alphaTest: 0.48,
    roughness: 1, metalness: 0, side: THREE.DoubleSide,
  });
  patchFoliage(grassMat, 'grass');
  // alpha-cut foliage cards (atlas) + matching alpha shadow caster → dappled shadows
  const atlas = foliageAtlas();
  const treeMat = new THREE.MeshStandardMaterial({
    map: atlas, vertexColors: true, alphaTest: 0.5, roughness: 0.82, metalness: 0,
    side: THREE.DoubleSide, envMapIntensity: 0.6,
  });
  patchFoliage(treeMat, 'tree');
  const treeDepthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking, map: atlas, alphaTest: 0.5, side: THREE.DoubleSide,
  });
  patchFoliage(treeDepthMat, 'tree', true);
  const propMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9, metalness: 0, transparent: true, opacity: 1,
  });
  const railMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.35, metalness: 0.65, envMapIntensity: 1.1,
  });
  const foliageGeo: Record<FoliageType, THREE.BufferGeometry> = {
    pine: pineGeometry(), broadleaf: broadleafGeometry(), palm: palmGeometry(),
    cactus: cactusGeometry(), scrub: scrubGeometry(), rock: rockGeometry(),
    grass: grassGeometry(), fence: fenceGeometry(), hay: hayGeometry(),
    sign: signGeometry(), marker: markerGeometry(),
  };
  const railGeo = guardrailGeometry();
  const houseGeo = houseGeometry();
  const barnGeo = barnGeometry();
  const CAST_SHADOW: Record<FoliageType, boolean> = {
    pine: true, broadleaf: true, palm: true, cactus: true,
    scrub: false, rock: true, grass: false, fence: false, hay: true, sign: true, marker: false,
  };
  // capacity covers outgoing + incoming sets during a morph
  const CAPACITY = {} as Record<FoliageType, number>;
  for (const t of FOLIAGE_TYPES) {
    CAPACITY[t] = Math.max(...BIOME_ORDER.map((b) => BIOMES[b].counts[t])) * 2;
  }

  // ---- state
  let currentBiome: BiomeName = 'rural'; // destination biome while morphing
  let fromBiome: BiomeName = 'rural';
  let morphing = false;
  let morphT = 1;
  let pmremMidDone = false;
  let quality = 2;
  let scroll = 0;          // total world travel (m)
  let distSinceBiome = 0;
  let lastDistance: number | null = null;
  let time = 0;
  let ruralFrom = 1;
  let ruralTo = 1;
  let ruralFactor = 1;
  const params = paramsOf('rural');
  let paramsFrom = cloneParams(params);
  let paramsTo = paramsOf('rural');
  let genCounter = 1;

  // ---- terrain generation
  function makeTerrainGeometry(side: number): THREE.BufferGeometry {
    const cols = TERRAIN_COLS.length;
    const pos = new Float32Array(cols * TERRAIN_ROWS * 3);
    const col = new Float32Array(cols * TERRAIN_ROWS * 3).fill(1);
    for (let r = 0; r < TERRAIN_ROWS; r++) {
      for (let cix = 0; cix < cols; cix++) {
        const k = (r * cols + cix) * 3;
        pos[k] = side * TERRAIN_COLS[cix];
        pos[k + 1] = 0;
        pos[k + 2] = -r * (SEG_LEN / (TERRAIN_ROWS - 1));
      }
    }
    const idx: number[] = [];
    for (let r = 0; r < TERRAIN_ROWS - 1; r++) {
      for (let cix = 0; cix < cols - 1; cix++) {
        const a = r * cols + cix;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        if (side > 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const uv = new Float32Array(cols * TERRAIN_ROWS * 2);
    for (let k = 0; k < cols * TERRAIN_ROWS; k++) { uv[k * 2] = pos[k * 3] * 0.2; uv[k * 2 + 1] = pos[k * 3 + 2] * 0.2; }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); // 40 m / 5 m: seamless across segments
    geo.setIndex(idx);
    return geo;
  }
  function genTerrainData(biome: BiomeName, side: number, virtualZ: number): { y: Float32Array; col: Float32Array } {
    const cols = TERRAIN_COLS.length;
    const y = new Float32Array(cols * TERRAIN_ROWS);
    const col = new Float32Array(cols * TERRAIN_ROWS * 3);
    const c = new THREE.Color();
    for (let r = 0; r < TERRAIN_ROWS; r++) {
      const vz = virtualZ - r * (SEG_LEN / (TERRAIN_ROWS - 1));
      for (let cix = 0; cix < cols; cix++) {
        const k = r * cols + cix;
        const x = side * TERRAIN_COLS[cix];
        if (cix === cols - 1) { // skirt dropping to the ground disc
          y[k] = -3;
          c.setHex(BIOMES[biome].ground).multiplyScalar(0.92);
        } else {
          const h = heightAt(biome, x, vz);
          y[k] = h;
          const slope = Math.abs(heightAt(biome, x + side * 2.5, vz) - h) / 2.5;
          terrainColor(biome, x, vz, h, slope, c);
        }
        col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      }
    }
    return { y, col };
  }
  function applyTerrainSide(ts: TerrainSide, t: number): void {
    const pos = ts.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const col = ts.mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const pa = pos.array as Float32Array;
    const ca = col.array as Float32Array;
    const n = ts.fromY.length;
    for (let k = 0; k < n; k++) {
      pa[k * 3 + 1] = lerp(ts.fromY[k], ts.toY[k], t);
      ca[k * 3] = lerp(ts.fromCol[k * 3], ts.toCol[k * 3], t);
      ca[k * 3 + 1] = lerp(ts.fromCol[k * 3 + 1], ts.toCol[k * 3 + 1], t);
      ca[k * 3 + 2] = lerp(ts.fromCol[k * 3 + 2], ts.toCol[k * 3 + 2], t);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    ts.mesh.geometry.computeVertexNormals();
  }

  // ---- foliage layout generation
  interface PlaceCfg { xMin: number; xMax: number; sMin: number; sMax: number; sink: number }
  const PLACE: Record<FoliageType, PlaceCfg> = {
    pine: { xMin: 12, xMax: 92, sMin: 0.85, sMax: 1.65, sink: 0.18 },
    broadleaf: { xMin: 12, xMax: 88, sMin: 0.8, sMax: 1.5, sink: 0.18 },
    palm: { xMin: 11.8, xMax: 80, sMin: 0.9, sMax: 1.6, sink: 0.15 },
    cactus: { xMin: 13, xMax: 85, sMin: 0.7, sMax: 1.5, sink: 0.1 },
    scrub: { xMin: 11.2, xMax: 65, sMin: 0.6, sMax: 1.4, sink: 0.12 },
    rock: { xMin: 11, xMax: 80, sMin: 0.4, sMax: 1.8, sink: 0.25 },
    grass: { xMin: 11.2, xMax: 30, sMin: 0.55, sMax: 1.05, sink: 0.03 },
    fence: { xMin: 13.5, xMax: 13.5, sMin: 1, sMax: 1, sink: 0.05 },
    hay: { xMin: 18, xMax: 70, sMin: 0.8, sMax: 1.3, sink: 0.05 },
    sign: { xMin: 11.3, xMax: 11.3, sMin: 1, sMax: 1, sink: 0.05 },
    marker: { xMin: 9.3, xMax: 9.3, sMin: 1, sMax: 1, sink: 0.05 },
  };
  function genLayout(biome: BiomeName, virtualZ: number, rng: () => number): Layout {
    const layout = emptyLayout();
    const def = BIOMES[biome];
    const tint = new THREE.Color();
    for (const type of FOLIAGE_TYPES) {
      const n = def.counts[type];
      if (n === 0) continue;
      const cfg = PLACE[type];
      tint.setHex(def.tints[type] ?? 0xffffff);
      const list: InstanceData[] = [];
      for (let i = 0; i < n; i++) {
        let x: number;
        let z: number;
        let scale = lerp(cfg.sMin, cfg.sMax, rng());
        if (type === 'fence') {
          const side = i < 10 ? -1 : 1;
          x = side * 13.5;
          z = -2 - (i % 10) * 4;
          scale = 1;
        } else if (type === 'marker') {
          const half = Math.ceil(n / 2);
          x = (i < half ? -1 : 1) * cfg.xMin;
          z = -5 - (i % half) * (SEG_LEN / half);
        } else if (type === 'sign') {
          if (rng() > 0.4) continue; // a chevron board in ~40% of segments
          x = (rng() < 0.5 ? -1 : 1) * cfg.xMin;
          z = -6 - rng() * 28;
        } else if (type === 'grass' && rng() < 0.38) {
          const side = rng() < 0.5 ? -1 : 1;
          x = side * (7.9 + rng() * 1.4); // verge weeds inside the rail
          z = -rng() * SEG_LEN;
        } else {
          const side = rng() < 0.5 ? -1 : 1;
          // pow distribution: dense near the road, thinning with distance
          x = side * (cfg.xMin + (cfg.xMax - cfg.xMin) * Math.pow(rng(), 1.6));
          z = -rng() * SEG_LEN;
        }
        if ((type === 'pine' || type === 'broadleaf' || type === 'palm') && Math.abs(x) > 45) scale *= 1.3;
        if (biome === 'alpine' && type === 'pine') scale *= 1.15;
        if (type === 'rock' && (biome === 'alpine' || biome === 'desert') && rng() < 0.12) scale *= 2.6;
        const y = heightAt(biome, x, virtualZ + z) - cfg.sink * scale;
        const ry = FIXED_TYPES.has(type) ? 0 : rng() * Math.PI * 2;
        const tilt = type === 'rock' ? 0.35 : 0.03;
        const q = new THREE.Quaternion().setFromEuler(
          new THREE.Euler((rng() - 0.5) * tilt, ry, (rng() - 0.5) * tilt));
        let squash = type === 'broadleaf' && biome === 'desert' ? 0.62 : 1; // acacia-like
        if (type === 'marker' && biome === 'alpine') squash = 1.9;        // tall snow poles
        const v = 0.82 + rng() * 0.36;
        list.push({
          x, y, z,
          qx: q.x, qy: q.y, qz: q.z, qw: q.w,
          sx: scale * (type === 'rock' ? 0.75 + rng() * 0.7 : 1),
          sy: scale * squash * (type === 'rock' ? 0.7 + rng() * 0.6 : 0.9 + rng() * 0.25),
          sz: scale * (type === 'rock' ? 0.75 + rng() * 0.7 : 1),
          r: tint.r * v * (0.94 + rng() * 0.12),
          g: tint.g * v * (0.94 + rng() * 0.12),
          b: tint.b * v * (0.94 + rng() * 0.12),
        });
      }
      // near-road first so quality cuts drop the far instances
      if (!FIXED_TYPES.has(type)) list.sort((a, b) => Math.abs(a.x) - Math.abs(b.x));
      layout[type] = list;
    }
    return layout;
  }
  function genProps(seg: Segment, forBiome: BiomeName, rng: () => number): void {
    seg.houseData = null;
    seg.barnData = null;
    if (forBiome !== 'rural') return;
    const place = (minX: number): PropData => {
      const side = rng() < 0.5 ? -1 : 1;
      const x = side * (minX + rng() * 32);
      const z = -7 - rng() * 27;
      return {
        x, z,
        y: heightAt('rural', x, seg.virtualZ + z) - 0.12,
        ry: (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (rng() - 0.5) * 0.4,
        scale: 0.9 + rng() * 0.35,
      };
    };
    if (rng() < 0.36) seg.houseData = place(25);
    if (rng() < 0.24) seg.barnData = place(29);
    if (seg.houseData && seg.barnData && Math.sign(seg.houseData.x) === Math.sign(seg.barnData.x)) {
      seg.barnData.x *= -1;
      seg.barnData.y = heightAt('rural', seg.barnData.x, seg.virtualZ + seg.barnData.z) - 0.12;
      seg.barnData.ry = (seg.barnData.x > 0 ? -Math.PI / 2 : Math.PI / 2);
    }
  }
  function applyProps(seg: Segment): void {
    const show = ruralFactor > 0.02;
    const set = (mesh: THREE.Mesh, data: PropData | null): void => {
      mesh.visible = show && data !== null;
      if (data) {
        mesh.position.set(data.x, data.y, data.z);
        mesh.rotation.y = data.ry;
        mesh.scale.setScalar(data.scale);
      }
    };
    set(seg.house, seg.houseData);
    set(seg.barn, seg.barnData);
  }

  // ---- instance writing (morph = outgoing shrink + incoming grow)
  const _m = new THREE.Matrix4();
  const _p = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  const _s = new THREE.Vector3();
  const _col = new THREE.Color();
  function typeFactor(type: FoliageType): number {
    if (FIXED_TYPES.has(type)) return 1;
    if (type === 'grass') return [0, 0.55, 1][quality];
    return [0.4, 0.65, 1][quality];
  }
  function writeInstances(seg: Segment, t: number): void {
    const e = easeInOut(clamp(t, 0, 1));
    const outScale = morphing ? Math.pow(Math.cos(e * Math.PI * 0.5), 0.7) : 0;
    const inScale = morphing ? Math.pow(Math.sin(e * Math.PI * 0.5), 0.7) : 1;
    for (const type of FOLIAGE_TYPES) {
      const mesh = seg.meshes[type];
      const f = typeFactor(type);
      let idx = 0;
      const writeSet = (list: InstanceData[], scaleF: number): void => {
        if (scaleF <= 0.001) return;
        const n = Math.floor(list.length * f);
        const xz = 0.35 + 0.65 * scaleF;
        for (let i = 0; i < n; i++) {
          const d = list[i];
          _p.set(d.x, d.y, d.z);
          _q.set(d.qx, d.qy, d.qz, d.qw);
          _s.set(d.sx * xz, d.sy * scaleF, d.sz * xz);
          _m.compose(_p, _q, _s);
          mesh.setMatrixAt(idx, _m);
          mesh.setColorAt(idx, _col.setRGB(d.r, d.g, d.b));
          idx++;
        }
      };
      if (morphing) {
        writeSet(seg.fromLayout[type], outScale);
        writeSet(seg.toLayout[type], inScale);
      } else {
        writeSet(seg.toLayout[type], 1);
      }
      mesh.count = idx;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  function genSegment(seg: Segment, fromB: BiomeName, toB: BiomeName): void {
    const rng = mulberry32(1000 + genCounter++ * 7919);
    seg.fromLayout = genLayout(fromB, seg.virtualZ, rng);
    seg.toLayout = fromB === toB ? seg.fromLayout : genLayout(toB, seg.virtualZ, rng);
    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? -1 : 1;
      const from = genTerrainData(fromB, side, seg.virtualZ);
      const to = fromB === toB ? from : genTerrainData(toB, side, seg.virtualZ);
      seg.terrain[s].fromY = from.y; seg.terrain[s].toY = to.y;
      seg.terrain[s].fromCol = from.col; seg.terrain[s].toCol = to.col;
      applyTerrainSide(seg.terrain[s], morphing ? morphT : 1);
    }
    genProps(seg, toB, rng);
    applyProps(seg);
    writeInstances(seg, morphing ? morphT : 1);
  }

  // ---- build segments
  const segments: Segment[] = [];
  for (let i = 0; i < SEG_COUNT; i++) {
    const segGroup = new THREE.Group();
    const z = SEG_LEN - i * SEG_LEN; // origins 40, 0, -40, ..., -480
    segGroup.position.z = z;
    group.add(segGroup);

    const terrain = ([-1, 1] as const).map((side): TerrainSide => {
      const geo = makeTerrainGeometry(side);
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(side * 60, 8, -20), 108);
      const mesh = new THREE.Mesh(geo, terrainMat);
      mesh.receiveShadow = true;
      segGroup.add(mesh);
      return {
        mesh,
        fromY: new Float32Array(0), toY: new Float32Array(0),
        fromCol: new Float32Array(0), toCol: new Float32Array(0),
      };
    }) as [TerrainSide, TerrainSide];

    const rail = new THREE.Mesh(railGeo, railMat);
    rail.castShadow = true;
    rail.receiveShadow = true;
    segGroup.add(rail);

    const meshes = {} as Record<FoliageType, THREE.InstancedMesh>;
    for (const type of FOLIAGE_TYPES) {
      const isTree = TREE_TYPES.has(type);
      const mesh = new THREE.InstancedMesh(
        foliageGeo[type], isTree ? treeMat : type === 'grass' ? grassMat : foliageMat, CAPACITY[type]);
      if (isTree) mesh.customDepthMaterial = treeDepthMat;
      mesh.count = 0;
      mesh.castShadow = CAST_SHADOW[type];
      mesh.receiveShadow = type !== 'grass';
      const boundR = type === 'grass' ? 38 : FIXED_TYPES.has(type) ? 25 : type === 'scrub' ? 72 : 102;
      mesh.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(0, boundR > 50 ? 6 : 1, -20), boundR);
      for (let k = 0; k < CAPACITY[type]; k++) mesh.setColorAt(k, _col.setRGB(1, 1, 1));
      segGroup.add(mesh);
      meshes[type] = mesh;
    }

    const house = new THREE.Mesh(houseGeo, propMat);
    const barn = new THREE.Mesh(barnGeo, propMat);
    house.castShadow = true; barn.castShadow = true;
    house.receiveShadow = true; barn.receiveShadow = true;
    segGroup.add(house);
    segGroup.add(barn);

    const seg: Segment = {
      group: segGroup, virtualZ: z, terrain, meshes,
      fromLayout: emptyLayout(), toLayout: emptyLayout(),
      house, barn, houseData: null, barnData: null,
    };
    segments.push(seg);
    genSegment(seg, 'rural', 'rural');
  }

  // ---- parameter application
  const _sunDir = new THREE.Vector3();
  function applyParams(p: Params): void {
    fog.color.copy(p.fog);
    fog.density = p.fogDensity;
    background.copy(p.horizon);
    (skyUniforms.uZenith.value as THREE.Color).copy(p.zenith);
    (skyUniforms.uHorizon.value as THREE.Color).copy(p.horizon);
    (skyUniforms.uHaze.value as THREE.Color).copy(p.haze);
    (skyUniforms.uSunColor.value as THREE.Color).copy(p.sunColor);
    skyUniforms.uSunIntensity.value = p.sunIntensity / 3.2;
    const az = THREE.MathUtils.degToRad(p.sunAz);
    const el = THREE.MathUtils.degToRad(p.sunEl);
    _sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    (skyUniforms.uSunDir.value as THREE.Vector3).copy(_sunDir);
    sun.position.copy(_sunDir).multiplyScalar(170);
    sun.color.copy(p.sunColor);
    sun.intensity = p.sunIntensity;
    hemi.color.copy(p.hemiSky);
    hemi.groundColor.copy(p.hemiGround);
    hemi.intensity = p.hemiIntensity;
    (skyUniforms.uCloudColor.value as THREE.Color).copy(p.cloud);
    skyUniforms.uCloudCover.value = 0.18 + p.cloudOpacity * 0.5;
    splatU.value.copy(p.splat);
    wetU.value = p.wetness;
    shaftMat.opacity = p.shafts * 0.075;
    shafts.visible = p.shafts > 0.02 && quality > 0;
    (mistMat.uniforms.uColor.value as THREE.Color).copy(p.haze);
    (mistMat.uniforms.uSunDir.value as THREE.Vector3).copy(_sunDir);
    mistMat.uniforms.uOpacity.value = p.mist * 0.5;
    mist.visible = p.mist > 0.03;
    waterMat.opacity = p.waterOpacity;
    waterMat.color.copy(p.water).lerp(_c2.setHex(0xffffff), 0.5);
    groundMat.color.copy(p.ground);
    grassMat.color.copy(p.grassTint);
    rainMat.opacity = p.wetness * 0.5;
    rain.visible = p.wetness > 0.03 && quality > 0;
    scene.environmentIntensity = [0.25, 0.45, 0.65][quality];
    propMat.opacity = ruralFactor;
  }
  function applyMorph(t: number): void {
    const e = easeInOut(clamp(t, 0, 1));
    lerpParams(params, paramsFrom, paramsTo, e);
    ruralFactor = lerp(ruralFrom, ruralTo, e);
    applyParams(params);
    applyMountain(e);
    for (const seg of segments) {
      applyTerrainSide(seg.terrain[0], e);
      applyTerrainSide(seg.terrain[1], e);
      writeInstances(seg, t);
      applyProps(seg);
    }
  }
  function finishMorph(): void {
    morphing = false;
    morphT = 1;
    lerpParams(params, paramsFrom, paramsTo, 1);
    ruralFactor = ruralTo;
    mtnFrom = mtnTo;
    applyParams(params);
    applyMountain(1);
    for (const seg of segments) {
      seg.fromLayout = seg.toLayout;
      for (const ts of seg.terrain) {
        ts.fromY = ts.toY;
        ts.fromCol = ts.toCol;
        applyTerrainSide(ts, 1);
      }
      writeInstances(seg, 1);
      applyProps(seg);
    }
    regenEnvironment();
  }
  function startTransition(target: BiomeName): void {
    if (target === currentBiome) return; // already there / already heading there
    const e = easeInOut(clamp(morphT, 0, 1));
    // snapshot current blended state as the new "from"
    paramsFrom = cloneParams(params);
    paramsTo = paramsOf(target);
    ruralFrom = ruralFactor;
    ruralTo = target === 'rural' ? 1 : 0;
    const mtnSnapY = new Float32Array(mtnVertCount);
    const mtnSnapCol = new Float32Array(mtnVertCount * 3);
    for (let k = 0; k < mtnVertCount; k++) {
      mtnSnapY[k] = lerp(mtnFrom.y[k], mtnTo.y[k], e);
      for (let j = 0; j < 3; j++) {
        mtnSnapCol[k * 3 + j] = lerp(mtnFrom.col[k * 3 + j], mtnTo.col[k * 3 + j], e);
      }
    }
    mtnFrom = { y: mtnSnapY, col: mtnSnapCol };
    mtnTo = genMountain(target);
    for (const seg of segments) {
      const rng = mulberry32(5000 + genCounter++ * 104729);
      seg.fromLayout = morphing && morphT < 0.5 ? seg.fromLayout : seg.toLayout;
      seg.toLayout = genLayout(target, seg.virtualZ, rng);
      for (let s = 0; s < 2; s++) {
        const ts = seg.terrain[s];
        const snapY = new Float32Array(ts.fromY.length);
        const snapCol = new Float32Array(ts.fromCol.length);
        for (let k = 0; k < snapY.length; k++) snapY[k] = lerp(ts.fromY[k], ts.toY[k], e);
        for (let k = 0; k < snapCol.length; k++) snapCol[k] = lerp(ts.fromCol[k], ts.toCol[k], e);
        const to = genTerrainData(target, s === 0 ? -1 : 1, seg.virtualZ);
        ts.fromY = snapY; ts.fromCol = snapCol;
        ts.toY = to.y; ts.toCol = to.col;
      }
      if (target === 'rural' && !seg.houseData && !seg.barnData) genProps(seg, 'rural', rng);
    }
    fromBiome = currentBiome;
    currentBiome = target;
    morphing = true;
    morphT = 0;
    pmremMidDone = false;
    distSinceBiome = 0;
    applyMorph(0);
  }

  // ---- public API
  function setBiome(name: BiomeName, instant = false): void {
    if (!instant) {
      startTransition(name);
      return;
    }
    morphing = false;
    morphT = 1;
    fromBiome = name;
    currentBiome = name;
    paramsTo = paramsOf(name);
    paramsFrom = cloneParams(paramsTo);
    lerpParams(params, paramsTo, paramsTo, 0);
    ruralFrom = ruralTo = ruralFactor = name === 'rural' ? 1 : 0;
    mtnFrom = mtnTo = genMountain(name);
    applyMountain(1);
    for (const seg of segments) genSegment(seg, name, name);
    applyParams(params);
    regenEnvironment();
    distSinceBiome = 0;
  }
  function setQuality(tier: number): void {
    quality = clamp(Math.round(tier), 0, 2);
    sun.castShadow = quality > 0;
    const shadowSize = [512, 1024, 2048][quality];
    if (sun.shadow.mapSize.x !== shadowSize) {
      sun.shadow.mapSize.set(shadowSize, shadowSize);
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
    }
    rainGeo.setDrawRange(0, Math.floor(RAIN_COUNT * [0, 0.6, 1][quality]));
    railMat.envMapIntensity = [0.3, 0.7, 1.1][quality];
    waterMat.envMapIntensity = [0.5, 0.9, 1.3][quality];
    for (const seg of segments) writeInstances(seg, morphing ? morphT : 1);
    applyParams(params);
  }
  function updateMist(): void {
    if (!mist.visible) return;
    for (let i = 0; i < MIST_COUNT; i++) {
      const puff = mistPuffs[i];
      let z = puff.z + scroll;
      z = (((z + 430) % 460) + 460) % 460 - 430;
      _p.set(puff.x + Math.sin(time * 0.07 + puff.phase) * 3, puff.y, z);
      _q.identity();
      _s.set(puff.sx, puff.sy, puff.sz);
      _m.compose(_p, _q, _s);
      mist.setMatrixAt(i, _m);
    }
    mist.instanceMatrix.needsUpdate = true;
  }
  function updateShafts(): void {
    if (!shafts.visible) return;
    const sd = skyUniforms.uSunDir.value as THREE.Vector3;
    const lean = clamp(1 - sd.y, 0.15, 0.75);
    const hl = Math.hypot(sd.x, sd.z) || 1;
    for (let i = 0; i < SHAFT_COUNT; i++) {
      const d = shaftData[i];
      let z = d.z + scroll;
      z = (((z + 300) % 320) + 320) % 320 - 300;
      _p.set(d.x, d.h + 2, z);
      _q.setFromEuler(_e0.set((sd.z / hl) * lean, 0, -(sd.x / hl) * lean)); // foot drifts away from the sun
      const breathe = 0.85 + 0.15 * Math.sin(time * 0.4 + d.phase);
      _s.set(d.w * breathe, d.h * 1.25, 1);
      _m.compose(_p, _q, _s);
      shafts.setMatrixAt(i, _m);
    }
    shafts.instanceMatrix.needsUpdate = true;
  }
  const _e0 = new THREE.Euler();
  function update(dt: number, speed: number, distance: number): void {
    const dtC = clamp(dt, 0, 0.1);
    time += dtC;
    const dz = speed * dtC;
    scroll += dz;
    let dd = Math.max(0, dz);
    if (lastDistance !== null && Number.isFinite(distance)) {
      dd = distance - lastDistance;
      if (dd < 0 || dd > 400) dd = Math.max(0, dz); // race restart / teleport
    }
    if (Number.isFinite(distance)) lastDistance = distance;
    distSinceBiome += dd;

    for (const seg of segments) {
      seg.group.position.z += dz;
      while (seg.group.position.z > 80) {
        seg.group.position.z -= WORLD_LEN;
        seg.virtualZ -= WORLD_LEN;
        genSegment(seg, morphing ? fromBiome : currentBiome, currentBiome);
      }
      while (seg.group.position.z < -520) {
        seg.group.position.z += WORLD_LEN;
        seg.virtualZ += WORLD_LEN;
        genSegment(seg, morphing ? fromBiome : currentBiome, currentBiome);
      }
    }

    if (morphing) {
      morphT += Math.max(dd / TRANSITION_M, dtC / 7);
      if (morphT >= 1) {
        finishMorph();
      } else {
        applyMorph(morphT);
        if (morphT >= 0.5 && !pmremMidDone) {
          pmremMidDone = true;
          if (quality === 2) regenEnvironment();
        }
      }
    } else if (distSinceBiome >= BIOME_CYCLE_M) {
      const next = BIOME_ORDER[(BIOME_ORDER.indexOf(currentBiome) + 1) % BIOME_ORDER.length];
      startTransition(next);
    }

    windUniforms.uTime.value = time;
    skyUniforms.uTime.value = time;
    updateShafts();
    updateMist();
    if (rain.visible) {
      const fall = dtC * (1 + Math.abs(speed) * 0.004);
      for (let i = 0; i < RAIN_COUNT; i++) {
        let x = rainPos[i * 3] - dtC * 1.5;
        let y = rainPos[i * 3 + 1] - rainSpeed[i] * fall;
        let z = rainPos[i * 3 + 2] + dz * 0.92;
        if (y < 0) y += 40;
        if (z > 18) z -= 115; else if (z < -97) z += 115;
        if (x < -48) x += 96; else if (x > 48) x -= 96;
        rainPos[i * 3] = x;
        rainPos[i * 3 + 1] = y;
        rainPos[i * 3 + 2] = z;
      }
      (rainGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }
    waterTex.offset.y = -((scroll / 9.06) % 1);
  }

  // ---- initial state: rural, ready to render before the first update
  applyMountain(1);
  applyParams(params);
  updateMist();
  regenEnvironment();

  return {
    group,
    update,
    setBiome,
    setQuality,
    get biome(): BiomeName { return currentBiome; },
    get wetness(): number { return params.wetness; },
    sun,
  };
}
