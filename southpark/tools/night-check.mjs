// Browser check: sleep through the night, reload the save at 06:30 (sun down, the sun has never cast a shadow on
// this page), let the quality governor rebuild the post chain, then run into the morning. Fails on any page or
// console error (the old failure was three.js "Cannot read properties of null (reading 'depthTexture')" from the
// god-rays pass built before the sun's shadow map existed), and checks the god rays come back once the sun is up.
// Usage (after npm run build): node tools/night-check.mjs [--no-governor]  (the governor drops god rays on slow
// software GL; with --no-governor it is off, so the god rays' return after sunrise is checked too)
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const { server, url } = await serve(new URL('../dist/', import.meta.url).pathname);
const browser = await chromium.launch();
const errs = [], Q = process.argv.includes('--no-governor') ? '&off=qm' : '';
let ok = false;
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('pageerror', e => errs.push('pageerror ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console ' + m.text().slice(0, 300)); });
  const ev = (f, a) => page.evaluate(f, a);
  const ready = () => page.waitForFunction(() => window.__ready, null, { timeout: 240000 });
  await page.goto(url + '?newgame=1&lifeseed=7&gl=1' + Q); await ready();
  await ev(() => window.__game.debugEnter('place:delgado-flat'));
  await page.waitForTimeout(1000);
  await ev(() => { window.__game.key({ code: 'KeyF', preventDefault() {} }); [...document.querySelectorAll('#g-panel li[data-i]')].find(li => /Sleep until/.test(li.innerText)).click(); });
  await page.waitForTimeout(3000);
  const t = await ev(() => { window.__game.save(); return window.__life().state.t; });
  await page.goto(url + '?gl=1' + Q); await ready();
  await page.waitForTimeout(3000);
  const after = await ev(() => ({ t: window.__life().state.t, passes: window.__finStats.passes.join(' ') }));
  console.log('slept to', t, '· reloaded at', after.t, '· passes:', after.passes);
  if (!Q) { await ev(() => window.__finDegrade()); await page.waitForTimeout(3000); } // a step down rebuilds the chain at night
  await ev(() => dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT', key: 't' }))); // fast time, into the morning
  let god = false;
  for (let k = 0; k < 30 && !god; k++) {
    await page.waitForTimeout(3000);
    const s = await ev(() => ({ el: window.__finStats.sunEl, passes: window.__finStats.passes.join(' ') }));
    god = s.el > 2 && s.passes.includes('godrays');
    if (k % 5 === 0 || god) console.log('sun', s.el.toFixed(1) + '°', '· passes:', s.passes);
  }
  // god rays are wanted at high quality unless the governor dropped them for speed (slow software GL does)
  const high = await ev(() => window.__finStats.quality === 'high' && window.__finStats.qm?.god !== false);
  ok = errs.length === 0 && after.t === t && (god || !high);
  console.log(ok ? 'PASS' : 'FAIL', '· errors', errs.length, [...new Set(errs)].slice(0, 4), high ? (god ? '· god rays back after sunrise' : '· god rays missing after sunrise') : '');
} finally { await browser.close(); server.close(); }
process.exit(ok ? 0 : 1);
