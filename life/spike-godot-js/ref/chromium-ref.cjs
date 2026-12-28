// Runs the classic bundle in headless Chromium (about:blank page) and prints the result.
const { chromium } = require('playwright');
const fs = require('fs'); const path = require('path');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  await p.addScriptTag({ content: fs.readFileSync(path.join(__dirname, '../core/core.bundle.js'), 'utf8') });
  const r = await p.evaluate(() => { const t0 = performance.now(); const r = SpikeCore.runTest(42, 10000); return { r, ms: performance.now() - t0, ua: navigator.userAgent }; });
  console.log('chromium', r.r, r.ms.toFixed(1) + 'ms', r.ua);
  await b.close();
})();
