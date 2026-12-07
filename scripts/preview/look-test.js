// The HD-2D look test: renders the new bears, a sample room and every piece of furniture with the real media/*.js art
// in headless Edge (no window), next to today's art, and saves the pictures in out/preview/look-test-*.png. Used while
// designing; see docs/design/hd2d-look-test.md.
//
//   node scripts/preview/look-test.js            all pictures
//   node scripts/preview/look-test.js bears      just the bear sheet (or room, close, furniture)
'use strict';

const fs = require('fs');
const path = require('path');
const { sleep, findBrowser, launch, openTab } = require('./cdp');

const root = path.resolve(__dirname, '..', '..');
const outDir = path.join(root, 'out', 'preview');
const url = (p) => `file:///${p.replace(/\\/g, '/')}`;
const SCENES = { bears: [1600, 1180], room: [1840, 1240], close: [1700, 960], furniture: [2040, 3100] };

(async () => {
  const browser = findBrowser();
  if (!browser) {
    console.log('No Edge or Chrome found (set TEDDY_BROWSER).');
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const scripts = ['media/art.js', 'media/bears.js', 'media/fine.js', 'media/world.js', 'scripts/preview/look-test-scenes.js'].map((s) => `<script src="${url(path.join(root, s))}"></script>`).join('\n');
  const watchdog = setTimeout(() => {
    console.log('FAIL the look test took too long');
    process.exit(1);
  }, 240000);
  const cdp = await launch(browser);
  const problems = [];
  let failed = false;
  try {
    const only = process.argv[2];
    for (const [scene, [w, h]] of Object.entries(SCENES)) {
      if (only && only !== scene) continue;
      const html = path.join(outDir, `look-test-${scene}.html`);
      fs.writeFileSync(
        html,
        `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#1d1a24;overflow:hidden}canvas{display:block}</style>
<body>${scripts}<script>Teddy.lookTest(${JSON.stringify(scene)}, ${w}, ${h}); requestAnimationFrame(() => requestAnimationFrame(() => { window.__done = true; }));</script></body>`,
      );
      const tab = await openTab(cdp, url(html), { width: w, height: h }, problems);
      await tab.waitFor('window.__done', 60000);
      await sleep(400);
      console.log(`screenshot: ${await tab.screenshot(path.join(outDir, `look-test-${scene}.png`))}`);
      await tab.close();
    }
  } catch (err) {
    failed = true;
    console.log(`FAIL ${err && err.message}`);
  } finally {
    await cdp.close();
    clearTimeout(watchdog);
  }
  for (const p of problems) console.log(`problem: ${p}`);
  process.exit(failed || problems.length ? 1 : 0);
})();
