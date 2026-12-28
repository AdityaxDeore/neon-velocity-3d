// Headless QA: screenshots garage + race per biome/car, reports FPS/tris/errors.
// QA_SHOTS='[{"name":"forest-gt3","query":"shot=1&biome=forest&car=0"}]' node scripts/qa.mjs
import { chromium } from 'playwright-core';
const exe = process.env.CHROME_EXE || `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell`;
const base = process.env.QA_URL || 'http://127.0.0.1:8931/';
const shots = process.env.QA_SHOTS ? JSON.parse(process.env.QA_SHOTS) : [
  { name: 'garage', query: 'pr=0.65' },
  { name: 'race-forest', query: 'shot=1&biome=forest&car=0&pr=0.65' },
];
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--use-angle=swiftshader', '--disable-gpu-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); console.log('[console]', m.type(), m.text()); });
page.on('pageerror', e => errors.push(String(e)));
for (const s of shots) {
  await page.goto(`${base}?${s.query}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForTimeout(+(process.env.QA_WAIT || 9000));
  await page.screenshot({ path: `docs/shot-${s.name}.png`, timeout: 120000 });
  const info = await page.evaluate(() => {
    const nv = window.__nv;
    return {
      fpsHud: document.getElementById('fps')?.textContent,
      speed: document.getElementById('speed')?.textContent,
      biome: nv?.env?.biome, wetness: nv?.env?.wetness,
      heroTris: nv?.player?.tris, traffic: nv?.traffic?.length,
      drawCalls: nv?.renderer?.info?.render?.calls, trisRendered: nv?.renderer?.info?.render?.triangles,
    };
  });
  console.log(s.name, JSON.stringify(info));
}
console.log(JSON.stringify({ errors }, null, 2));
await browser.close();
process.exit(errors.length ? 1 : 0);
