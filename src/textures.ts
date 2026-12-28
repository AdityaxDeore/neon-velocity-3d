import * as THREE from 'three';

// Procedural daylight asphalt PBR maps (canvas): albedo with lane markings
// and red/white rumble strips, aggregate normal map, roughness variation.
function canvas(w: number, h: number) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return [c, c.getContext('2d')!] as const;
}
function tex(c: HTMLCanvasElement, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
let seed = 1234567;
function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }

export interface RoadMaps { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture; }

/** Texture spans full road width (15m, 4 lanes) and 24m of length. */
export function roadMaps(): RoadMaps {
  const S = 1024;
  const [c, x] = canvas(S, S);
  x.fillStyle = '#3b3f46'; x.fillRect(0, 0, S, S);
  // large tonal patches / repairs
  for (let i = 0; i < 70; i++) {
    const px = rnd() * S, py = rnd() * S, r = 60 + rnd() * 220;
    const g = x.createRadialGradient(px, py, 0, px, py, r);
    const dark = rnd() < 0.6;
    g.addColorStop(0, dark ? 'rgba(18,20,24,0.35)' : 'rgba(96,102,112,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.beginPath(); x.arc(px, py, r, 0, 7); x.fill();
  }
  // aggregate speckle
  for (let i = 0; i < 34000; i++) {
    const g = 44 + rnd() * 62;
    x.fillStyle = `rgb(${g},${g + 2},${g + 6})`;
    x.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2.2, 1 + rnd() * 2.2);
  }
  // tire-polished dark bands in each lane
  for (const u of [0.14, 0.38, 0.62, 0.86]) {
    for (const off of [-0.055, 0.055]) {
      const px = (u + off) * S;
      const g = x.createLinearGradient(px - 26, 0, px + 26, 0);
      g.addColorStop(0, 'rgba(10,11,14,0)');
      g.addColorStop(0.5, 'rgba(10,11,14,0.34)');
      g.addColorStop(1, 'rgba(10,11,14,0)');
      x.fillStyle = g; x.fillRect(px - 26, 0, 52, S);
    }
  }
  // cracks + tar snakes
  x.strokeStyle = 'rgba(12,13,16,0.55)'; x.lineWidth = 2;
  for (let i = 0; i < 22; i++) {
    x.beginPath(); let px = rnd() * S, py = rnd() * S; x.moveTo(px, py);
    for (let j = 0; j < 6; j++) { px += (rnd() - .5) * 110; py += (rnd() - .5) * 110; x.lineTo(px, py); }
    x.stroke();
  }
  // rumble strips at both edges (red/white)
  for (const edgeX of [0, S - 34]) {
    for (let y = 0; y < S; y += 64) {
      x.fillStyle = (y / 64) % 2 ? '#c8ccd2' : '#b3232a';
      x.fillRect(edgeX, y, 34, 64);
      x.fillStyle = 'rgba(0,0,0,0.18)';
      x.fillRect(edgeX, y, 34, 5);
    }
  }
  // edge lines + dashed lane lines (4 lanes)
  x.fillStyle = 'rgba(240,244,248,0.95)';
  x.fillRect(44, 0, 9, S); x.fillRect(S - 53, 0, 9, S);
  for (const u of [0.26, 0.5, 0.74]) {
    const px = u * S;
    for (let y = 0; y < S; y += 256) x.fillRect(px - 5, y + 24, 10, 128);
  }
  // worn paint speckle
  x.fillStyle = 'rgba(40,43,49,0.5)';
  for (let i = 0; i < 2400; i++) x.fillRect(rnd() * S, rnd() * S, 2, 2);

  // normal map from aggregate height noise
  const N = 512;
  const [nc, nx] = canvas(N, N);
  const img = nx.createImageData(N, N);
  // multi-scale aggregate height: coarse stones + fine grit (tileable)
  const hgt = fbmTile(N, 64, 4, 7);
  for (let i = 0; i < hgt.length; i++) hgt[i] = hgt[i] * 0.7 + rnd() * 0.3;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const dx = hgt[j * N + ((i + 1) & (N - 1))] - hgt[j * N + ((i + N - 1) & (N - 1))];
    const dy = hgt[((j + 1) & (N - 1)) * N + i] - hgt[((j + N - 1) & (N - 1)) * N + i];
    const o = (j * N + i) * 4;
    img.data[o] = 128 - dx * 160; img.data[o + 1] = 128 - dy * 160; img.data[o + 2] = 255; img.data[o + 3] = 255;
  }
  nx.putImageData(img, 0, 0);
  // roughness: mostly rough, smoother polished wheel tracks
  const [rc, rx] = canvas(N, N);
  rx.fillStyle = '#c9c9c9'; rx.fillRect(0, 0, N, N);
  for (const u of [0.14, 0.38, 0.62, 0.86]) for (const off of [-0.055, 0.055]) {
    const px = (u + off) * N;
    const g = rx.createLinearGradient(px - 16, 0, px + 16, 0);
    g.addColorStop(0, 'rgba(120,120,120,0)');
    g.addColorStop(0.5, 'rgba(120,120,120,0.55)');
    g.addColorStop(1, 'rgba(120,120,120,0)');
    rx.fillStyle = g; rx.fillRect(px - 16, 0, 32, N);
  }
  for (let i = 0; i < 2600; i++) {
    const g = 150 + rnd() * 90;
    rx.fillStyle = `rgb(${g},${g},${g})`;
    rx.fillRect(rnd() * N, rnd() * N, 3, 3);
  }
  return { map: tex(c), normalMap: tex(nc, false), roughnessMap: tex(rc, false) };
}

export function glowSprite(color: string) {
  const [c, x] = canvas(128, 128);
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, color); g.addColorStop(0.35, color + '55'); g.addColorStop(1, color + '00');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------ world v3
// Tileable value noise on an N×N grid (lattice period must divide N).
function hashI(x: number, y: number, s: number) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function tileNoise(N: number, period: number, s: number, out: Float32Array, amp: number) {
  const cell = N / period;
  for (let j = 0; j < N; j++) {
    const fy = j / cell, iy = Math.floor(fy); let ty = fy - iy; ty = ty * ty * (3 - 2 * ty);
    for (let i = 0; i < N; i++) {
      const fx = i / cell, ix = Math.floor(fx); let tx = fx - ix; tx = tx * tx * (3 - 2 * tx);
      const x0 = ix % period, x1 = (ix + 1) % period, y0 = iy % period, y1 = (iy + 1) % period;
      const a = hashI(x0, y0, s), b = hashI(x1, y0, s), c = hashI(x0, y1, s), d = hashI(x1, y1, s);
      out[j * N + i] += amp * ((a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * ty);
    }
  }
}
function fbmTile(N: number, period: number, octaves: number, s: number) {
  const out = new Float32Array(N * N);
  let amp = 0.5, norm = 0;
  for (let o = 0; o < octaves && period <= N; o++) { tileNoise(N, period, s + o * 17, out, amp); norm += amp; amp *= 0.5; period *= 2; }
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}
function dataTex(data: Uint8Array, N: number) {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}
function normalFromHeight(h: Float32Array, N: number, strength: number) {
  const d = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const dx = h[j * N + ((i + 1) % N)] - h[j * N + ((i + N - 1) % N)];
    const dy = h[((j + 1) % N) * N + i] - h[((j + N - 1) % N) * N + i];
    const nx = -dx * strength, ny = -dy * strength, l = Math.hypot(nx, ny, 1);
    const o = (j * N + i) * 4;
    d[o] = (nx / l * 0.5 + 0.5) * 255; d[o + 1] = (ny / l * 0.5 + 0.5) * 255; d[o + 2] = (1 / l * 0.5 + 0.5) * 255; d[o + 3] = 255;
  }
  return d;
}

export interface TerrainMaps { detail: THREE.DataTexture; normalMap: THREE.DataTexture; }
/** Splat detail: R grass blades, G rock cracks/strata, B sand ripples, A snow/soft. Mean ≈ 0.5 each. */
export function terrainMaps(): TerrainMaps {
  const N = 256;
  const grassA = fbmTile(N, 64, 3, 11), grassB = fbmTile(N, 16, 3, 23);
  const rockA = fbmTile(N, 8, 5, 31), rockB = fbmTile(N, 32, 3, 37);
  const warp = fbmTile(N, 4, 3, 41), soft = fbmTile(N, 8, 4, 53);
  const data = new Uint8Array(N * N * 4);
  const height = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const k = j * N + i;
    const blade = Math.abs(Math.sin((i / N) * Math.PI * 2 * 48 + grassB[k] * 9)) ;
    const g = 0.25 + grassA[k] * 0.55 + blade * 0.22 * grassB[k];
    const ridge = 1 - Math.abs(2 * rockA[k] - 1);
    const r = 0.18 + Math.pow(ridge, 3) * 0.55 + rockB[k] * 0.35 - (ridge > 0.93 ? 0.3 : 0);
    const ripple = 0.5 + 0.5 * Math.sin(((i + j * 0.35) / N) * Math.PI * 2 * 14 + warp[k] * 7);
    const s = 0.3 + ripple * 0.3 + soft[k] * 0.25;
    const sn = 0.42 + soft[k] * 0.2 + grassA[k] * 0.06;
    data[k * 4] = Math.min(255, g * 255); data[k * 4 + 1] = Math.min(255, Math.max(0, r) * 255);
    data[k * 4 + 2] = Math.min(255, s * 255); data[k * 4 + 3] = Math.min(255, sn * 255);
    height[k] = g * 0.35 + r * 0.45 + ripple * 0.2;
  }
  return { detail: dataTex(data, N), normalMap: dataTex(normalFromHeight(height, N, 3.2), N) };
}

/**
 * Foliage card atlas (1024², transparent). Quadrants in UV space:
 * pine needle branch [0,.5]×[.5,1], broadleaf cluster [.5,1]×[.5,1],
 * palm frond [0,.5]×[0,.5], bark (opaque) [.5,1]×[0,.5].
 * Card base (trunk side) is at the bottom of each quadrant, tip at top.
 */
export const ATLAS = {
  pine: [0, 0.5, 0.5, 1], leaf: [0.5, 0.5, 1, 1], frond: [0, 0, 0.5, 0.5], bark: [0.5, 0, 1, 0.5],
} as const;
export function foliageAtlas(): THREE.CanvasTexture {
  const S = 1024, H = 512;
  const [c, x] = canvas(S, S);
  let s = 98765;
  const r = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
  // translucent leaf-colored underlay (below alphaTest) keeps mip edges green, not black
  x.fillStyle = 'rgba(52,82,40,0.12)'; x.fillRect(0, 0, S, H); x.fillRect(0, H, H, H);
  // --- pine branch (top-left): 3 twigs bottom→top, needles along each
  x.lineCap = 'round';
  for (let b = 0; b < 3; b++) {
    const p0x = 256, p0y = 505, p1x = 256 + (b - 1) * 60, p1y = 300, p2x = 256 + (b - 1) * 120, p2y = 30 + Math.abs(b - 1) * 60;
    x.strokeStyle = '#4a3a28'; x.lineWidth = b === 1 ? 5 : 3;
    x.beginPath(); x.moveTo(p0x, p0y); x.quadraticCurveTo(p1x, p1y, p2x, p2y); x.stroke();
    for (let t = 0.03; t < 1; t += 0.011) {
      const u = 1 - t;
      const px = u * u * p0x + 2 * u * t * p1x + t * t * p2x, py = u * u * p0y + 2 * u * t * p1y + t * t * p2y;
      const tx = 2 * u * (p1x - p0x) + 2 * t * (p2x - p1x), ty = 2 * u * (p1y - p0y) + 2 * t * (p2y - p1y);
      const ang = Math.atan2(ty, tx);
      const len = (1 - t * 0.6) * (52 + r() * 26) * (b === 1 ? 1 : 0.8);
      for (const side of [-1, 1]) {
        const g = 38 + r() * 50;
        x.strokeStyle = `rgb(${g * 0.55 | 0},${g + 32 | 0},${g * 0.62 | 0})`;
        x.lineWidth = 1.8 + r() * 1.6;
        const a = ang + side * (0.55 + r() * 0.5);
        x.beginPath(); x.moveTo(px, py); x.lineTo(px + Math.cos(a) * len, py + Math.sin(a) * len); x.stroke();
      }
    }
  }
  // --- broadleaf cluster (top-right): overlapping elliptical leaves in a round clump
  x.save(); x.translate(H, 0);
  x.strokeStyle = '#4a3826'; x.lineWidth = 4;
  for (let i = 0; i < 6; i++) { x.beginPath(); x.moveTo(256, 510); x.lineTo(256 + (r() - 0.5) * 300, 120 + r() * 200); x.stroke(); }
  for (let i = 0; i < 420; i++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 215;
    const px = 256 + Math.cos(a) * d, py = 250 + Math.sin(a) * d * 0.92;
    const light = 1 - d / 260 * 0.35 + (py < 250 ? 0.12 : -0.08);
    const g = (70 + r() * 70) * light;
    x.fillStyle = `rgb(${g * 0.5 | 0},${g + 25 | 0},${g * 0.38 | 0})`;
    x.save(); x.translate(px, py); x.rotate(r() * Math.PI * 2);
    x.beginPath(); x.ellipse(0, 0, 15 + r() * 9, 7 + r() * 4, 0, 0, 7); x.fill();
    x.strokeStyle = 'rgba(20,40,15,0.35)'; x.lineWidth = 1; x.beginPath(); x.moveTo(-14, 0); x.lineTo(14, 0); x.stroke();
    x.restore();
  }
  x.restore();
  // --- palm frond (bottom-left): rib + drooping leaflets
  x.save(); x.translate(0, H);
  x.strokeStyle = '#6b6a35'; x.lineWidth = 6;
  x.beginPath(); x.moveTo(256, 510); x.quadraticCurveTo(262, 250, 250, 8); x.stroke();
  for (let t = 0.05; t < 0.98; t += 0.022) {
    const py = 510 - t * 500, len = Math.sin(t * Math.PI) * 220 + 20;
    for (const side of [-1, 1]) {
      const g = 60 + r() * 50;
      x.strokeStyle = `rgb(${g * 0.45 | 0},${g + 40 | 0},${g * 0.4 | 0})`;
      x.lineWidth = 6 + r() * 3;
      x.beginPath(); x.moveTo(256, py);
      x.quadraticCurveTo(256 + side * len * 0.5, py - 30, 256 + side * len, py + 40 + r() * 25); x.stroke();
    }
  }
  x.restore();
  // --- bark (bottom-right, opaque)
  x.save(); x.translate(H, H);
  x.fillStyle = '#5a4532'; x.fillRect(0, 0, H, H);
  for (let i = 0; i < 900; i++) {
    const g = 40 + r() * 60;
    x.strokeStyle = `rgba(${g + 20 | 0},${g | 0},${g * 0.7 | 0},0.6)`;
    x.lineWidth = 1 + r() * 4;
    const px = r() * H, py = r() * H;
    x.beginPath(); x.moveTo(px, py); x.lineTo(px + (r() - 0.5) * 8, py + 20 + r() * 70); x.stroke();
  }
  x.restore();
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 4;
  return t;
}
