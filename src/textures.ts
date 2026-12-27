import * as THREE from 'three';

// Procedural PBR texture generation (canvas) — asphalt albedo/normal/roughness,
// building facades with emissive windows, neon signs, glow sprites.
// In the Blender pipeline these maps are baked from the high-poly scene
// (see blender/build_assets.py); the runtime procedural versions keep the
// download tiny and resolution-independent.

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
let seed = 7;
function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }

export interface RoadMaps { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture; }

export function roadMaps(): RoadMaps {
  const S = 1024;
  const [c, x] = canvas(S, S);
  // wet asphalt base
  x.fillStyle = '#14161c'; x.fillRect(0, 0, S, S);
  for (let i = 0; i < 26000; i++) {
    const g = 18 + rnd() * 55;
    x.fillStyle = `rgb(${g},${g + 2},${g + 8})`;
    x.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2.4, 1 + rnd() * 2.4);
  }
  // darker wet patches / puddle sheen
  for (let i = 0; i < 90; i++) {
    const px = rnd() * S, py = rnd() * S, r = 30 + rnd() * 130;
    const gr = x.createRadialGradient(px, py, 0, px, py, r);
    gr.addColorStop(0, 'rgba(8,10,16,0.55)'); gr.addColorStop(1, 'rgba(8,10,16,0)');
    x.fillStyle = gr; x.beginPath(); x.arc(px, py, r, 0, 7); x.fill();
  }
  // cracks
  x.strokeStyle = 'rgba(0,0,0,0.5)'; x.lineWidth = 1.4;
  for (let i = 0; i < 26; i++) {
    x.beginPath(); let px = rnd() * S, py = rnd() * S; x.moveTo(px, py);
    for (let j = 0; j < 7; j++) { px += (rnd() - .5) * 90; py += (rnd() - .5) * 90; x.lineTo(px, py); }
    x.stroke();
  }
  // lane markings: texture spans full road width (5 lanes), repeats along length.
  // dashes at lane boundaries, solid edge lines.
  const laneX = [0.04, 0.235, 0.432, 0.568, 0.765, 0.96];
  laneX.forEach((u, i) => {
    const px = u * S;
    if (i === 0 || i === laneX.length - 1) {
      x.fillStyle = 'rgba(255,214,64,0.92)'; x.fillRect(px - 5, 0, 10, S);
    } else {
      x.fillStyle = 'rgba(235,242,255,0.92)';
      for (let y = 0; y < S; y += 256) x.fillRect(px - 5, y + 20, 10, 130);
    }
    // worn paint speckle
    x.fillStyle = 'rgba(20,22,28,0.55)';
    for (let i2 = 0; i2 < 260; i2++) x.fillRect(px - 6 + rnd() * 12, rnd() * S, 2, 2);
  });
  // normal map from noise height
  const [nc, nx] = canvas(512, 512);
  const img = nx.createImageData(512, 512);
  const hgt = new Float32Array(512 * 512);
  for (let i = 0; i < hgt.length; i++) hgt[i] = rnd();
  for (let j = 0; j < 512; j++) for (let i = 0; i < 512; i++) {
    const dx = hgt[j * 512 + ((i + 1) & 511)] - hgt[j * 512 + ((i + 511) & 511)];
    const dy = hgt[((j + 1) & 511) * 512 + i] - hgt[((j + 511) & 511) * 512 + i];
    const o = (j * 512 + i) * 4;
    img.data[o] = 128 - dx * 90; img.data[o + 1] = 128 - dy * 90; img.data[o + 2] = 255; img.data[o + 3] = 255;
  }
  nx.putImageData(img, 0, 0);
  // roughness: low (mirror-wet) in puddles, higher on dry aggregate
  const [rc, rx] = canvas(512, 512);
  rx.fillStyle = '#5a5a5a'; rx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 120; i++) {
    const px = rnd() * 512, py = rnd() * 512, r = 24 + rnd() * 110;
    const gr = rx.createRadialGradient(px, py, 0, px, py, r);
    gr.addColorStop(0, 'rgba(10,10,10,0.95)'); gr.addColorStop(1, 'rgba(10,10,10,0)');
    rx.fillStyle = gr; rx.beginPath(); rx.arc(px, py, r, 0, 7); rx.fill();
  }
  for (let i = 0; i < 9000; i++) { const g = 70 + rnd() * 90; rx.fillStyle = `rgb(${g},${g},${g})`; rx.fillRect(rnd() * 512, rnd() * 512, 2, 2); }
  return { map: tex(c), normalMap: tex(nc, false), roughnessMap: tex(rc, false) };
}

export interface FacadeMaps { map: THREE.Texture; emissiveMap: THREE.Texture; }
export function facadeMaps(hue: number): FacadeMaps {
  const W = 256, H = 512;
  const [c, x] = canvas(W, H);
  const base = `hsl(${hue},18%,${7 + rnd() * 6}%)`;
  x.fillStyle = base; x.fillRect(0, 0, W, H);
  for (let i = 0; i < 5000; i++) { x.fillStyle = `rgba(255,255,255,${rnd() * .04})`; x.fillRect(rnd() * W, rnd() * H, 2, 2); }
  const [ec, ex] = canvas(W, H);
  ex.fillStyle = '#000'; ex.fillRect(0, 0, W, H);
  const cols = 14, rows = 36, cw = W / cols, ch = H / rows;
  for (let r = 0; r < rows; r++) for (let col = 0; col < cols; col++) {
    const px = col * cw + 4, py = r * ch + 4, w = cw - 8, h = ch - 9;
    x.fillStyle = 'rgba(10,16,28,0.95)'; x.fillRect(px, py, w, h);
    if (rnd() < 0.33) {
      const warm = rnd() < 0.62;
      const colr = warm ? `hsl(${36 + rnd() * 14},100%,${58 + rnd() * 22}%)` : `hsl(${195 + rnd() * 25},100%,${62 + rnd() * 24}%)`;
      ex.fillStyle = colr; ex.fillRect(px, py, w, h);
      if (rnd() < .5) { ex.fillStyle = 'rgba(0,0,0,0.45)'; ex.fillRect(px, py + h * .55, w, h * .45); } // blinds
      x.fillStyle = colr; x.globalAlpha = .25; x.fillRect(px, py, w, h); x.globalAlpha = 1;
    }
  }
  // rooftop edge light strip on emissive
  ex.fillStyle = 'rgba(0,229,255,0.9)'; ex.fillRect(0, 0, W, 3);
  return { map: tex(c), emissiveMap: tex(ec) };
}

export function neonSign(text: string, color: string): THREE.Texture {
  const [c, x] = canvas(512, 160);
  x.fillStyle = 'rgba(4,6,14,0.92)'; x.fillRect(0, 0, 512, 160);
  x.strokeStyle = color; x.lineWidth = 5; x.shadowColor = color; x.shadowBlur = 22;
  x.strokeRect(14, 14, 484, 132);
  x.fillStyle = '#ffffff'; x.shadowBlur = 30;
  x.font = '900 74px "Segoe UI", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, 256, 84);
  x.fillStyle = color; x.shadowBlur = 18; x.fillText(text, 256, 84);
  const t = tex(c); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t;
}

export function glowSprite(color = '#ffffff'): THREE.Texture {
  const [c, x] = canvas(128, 128);
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, color); g.addColorStop(0.25, color + 'cc'); g.addColorStop(1, 'transparent');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const t = tex(c); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t;
}

export function carbonTexture(): THREE.Texture {
  const [c, x] = canvas(128, 128);
  x.fillStyle = '#0a0a0c'; x.fillRect(0, 0, 128, 128);
  for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
    x.fillStyle = (i + j) % 2 ? '#1c1e24' : '#101216';
    x.fillRect(i * 8, j * 8, 8, 4);
  }
  const t = tex(c); t.repeat.set(6, 6); return t;
}
