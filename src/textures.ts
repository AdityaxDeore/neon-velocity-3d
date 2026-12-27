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
  const hgt = new Float32Array(N * N);
  for (let i = 0; i < hgt.length; i++) hgt[i] = rnd();
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const dx = hgt[j * N + ((i + 1) & (N - 1))] - hgt[j * N + ((i + N - 1) & (N - 1))];
    const dy = hgt[((j + 1) & (N - 1)) * N + i] - hgt[((j + N - 1) & (N - 1)) * N + i];
    const o = (j * N + i) * 4;
    img.data[o] = 128 - dx * 70; img.data[o + 1] = 128 - dy * 70; img.data[o + 2] = 255; img.data[o + 3] = 255;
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
