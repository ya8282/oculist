// Cross-effect QA for the Winter pack (oculist-3eed.9). Iterates every registry entry with
// pack 'winter' (parsed from content.js), so effects promoted later join automatically. The
// promotion beads rely on this file for RENDERED checks, not recomputed geometry:
//   1. protected rect at Beacon Size S/M/L/XL, Full and Lite, on a page scrolled to y=500:
//      every rendered effect element (bounding rect, or the dense outline of an SVG shape through
//      getScreenCTM) is kept out of the match glyph box in sampled frames, and the match rect's
//      screenshot is byte-identical to the effect-free baseline;
//   2. nothing .oc-beacon-transient survives natural completion;
//   3. rapid switching between effects and matches leaves no orphan and no console errors;
//   4. determinism: the same effect played twice renders the same frames;
//   5. pack wiring: settings picker, pack-discovery notice, popup pack row;
//   6. a white and a dark page (no throw, no overlap).
// Modeled on test/hollow_cross_effect_qa.test.js, test/skijump_effect.test.js and
// test/penguin_effect.test.js.

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { scrollPageTo, POLL_TIMEOUT, waitForCondition, waitForPopupReady } = require('./helpers/wait');

const EXTENSION = path.resolve(__dirname, '../extension');
const CONTENT = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
const WINTER = Array.from(CONTENT.matchAll(/^\s+(\w+): \{ label: [^}]*pack: 'winter' \}/gm), (m) => m[1]);
const KNOWN_PACKS = Array.from(new Set(Array.from(CONTENT.matchAll(/\bpack: '(\w+)'/g), (m) => m[1])));
const SIZES = ['s', 'm', 'l', 'xl'];
const VIEWPORT = { width: 1200, height: 800 };
const INPUT = '#oc-wrap >> .oc-input';
const SCROLL_Y = 500;
// Sampled frame positions as fractions of the effect's own duration, denser early where
// travelling figures are closest to the match.
const FRACTIONS = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.97];
const PIXEL_FRACTIONS = [0.1, 0.25, 0.4, 0.55, 0.75, 0.95];

// #target sits at document y=900 (viewport y=400 once scrolled to 500). .multi words drive rapid Enter.
const PAGE = `<!doctype html><meta charset="utf-8">
<style>body { margin: 0; font: 16px/1.6 system-ui, sans-serif; background: #fff; color: #111; }
.at { position: absolute; }</style>
<span class="at" id="target" style="left:300px;top:900px">glacierword</span>
${[600, 700, 800, 1000, 1100, 1200].map((y, i) => `<span class="at multi" style="left:${200 + i * 120}px;top:${y}px">driftword</span>`).join('\n')}
<div style="height:3000px"></div>`;

assert.ok(WINTER.length >= 3, `registry parse found only ${JSON.stringify(WINTER)}`);
assert.strictEqual(WINTER.length, (CONTENT.match(/pack: 'winter'/g) || []).length, 'a winter registry entry is not in the one-line form the QA parse expects');

describe(`Winter cross-effect QA (${WINTER.join(', ')})`, () => {
  let server, ctx, page, client, isolatedContextId, origin, extId;
  const errors = [];

  before(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}/`;
    ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
      viewport: VIEWPORT,
    });
    const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: POLL_TIMEOUT * 3 }));
    extId = sw.url().split('/')[2];
    page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    client = await ctx.newCDPSession(page);
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    client.on('Runtime.exceptionThrown', (e) => errors.push('exception: ' + JSON.stringify(e.exceptionDetails.exception && e.exceptionDetails.exception.description)));
    client.on('Runtime.executionContextCreated', (event) => {
      const c = event.context;
      if (c.auxData && c.auxData.type === 'isolated' && c.origin && c.origin.indexOf('chrome-extension://') === 0) isolatedContextId = c.id;
    });
    await page.goto(origin);
    await waitForCondition(() => isolatedContextId, Boolean, { timeout: POLL_TIMEOUT, message: 'no isolated context' });
  });

  after(async () => {
    if (ctx) await ctx.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  function evalCS(expression) {
    return client.send('Runtime.evaluate', { expression, contextId: isolatedContextId, awaitPromise: true, returnByValue: true })
      .then((res) => {
        if (res.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(res.exceptionDetails));
        return res.result.value;
      });
  }

  async function setSettings(patch, vision) {
    await evalCS('new Promise(function (resolve) {' +
      "chrome.storage.sync.get('oc-settings', function (data) {" +
      "var cur = (data && data['oc-settings']) || {};" +
      'var next = Object.assign({}, cur, ' + JSON.stringify(patch) + ');' +
      (vision ? 'next.visionSettings = Object.assign({}, cur.visionSettings || {}, ' + JSON.stringify(vision) + ');' : '') +
      "chrome.storage.sync.set({ 'oc-settings': next }, resolve); }); })");
    await page.waitForTimeout(200);
  }

  async function openFinder() {
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Control+f');
      try { await page.waitForSelector(INPUT, { timeout: 250 }); return; } catch (e) { /* retry */ }
    }
    await page.waitForSelector(INPUT, { timeout: POLL_TIMEOUT });
  }

  async function search(term) {
    await openFinder();
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type(term, { delay: 20 });
    await page.waitForFunction(() => {
      const root = document.getElementById('oc-wrap');
      const count = root && root.shadowRoot ? root.shadowRoot.querySelector('.oc-count') : null;
      return !!count && /of \d+/.test(count.textContent);
    }, null, { timeout: POLL_TIMEOUT });
    await page.evaluate(() => new Promise((resolve) => {
      window.addEventListener('scrollend', resolve, { once: true });
      setTimeout(resolve, 750);
    }));
    await drain('search ' + term, 5000);
  }

  const transients = () => page.evaluate(() => document.querySelectorAll('.oc-beacon-transient').length);
  async function drain(label, timeout = 15000) {
    await waitForCondition(transients, (n) => n === 0, { timeout, message: `${label}: transient beacons never drained` });
  }
  const cancel = async () => { await evalCS('window.__ocTest.cancelBeacons()'); await drain('cancel', POLL_TIMEOUT); };

  // A main-world MutationObserver armed before Enter pauses every animation at t=0 the moment
  // the effect mounts, so frames can be seeked until cancelBeacons().
  async function replayFrozen() {
    await evalCS('window.__ocTest.cancelBeacons()');
    await page.evaluate(() => {
      if (window.__otFreeze) window.__otFreeze.disconnect();
      window.__otFreeze = new MutationObserver(() => {
        document.querySelectorAll('.oc-beacon-transient').forEach((root) => {
          root.getAnimations({ subtree: true }).forEach((a) => { a.pause(); a.currentTime = 0; });
        });
      });
      window.__otFreeze.observe(document.documentElement, { childList: true, subtree: true });
    });
    try {
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !!document.querySelector('.oc-beacon-transient'), null, { timeout: POLL_TIMEOUT });
    } finally {
      await page.evaluate(() => { window.__otFreeze.disconnect(); delete window.__otFreeze; });
    }
    return page.evaluate(() => {
      let end = 0;
      document.querySelectorAll('.oc-beacon-transient').forEach((root) => {
        root.getAnimations({ subtree: true }).forEach((a) => { end = Math.max(end, a.effect.getComputedTiming().endTime); });
      });
      return end;
    });
  }

  const seek = (t) => page.evaluate((tt) => {
    document.querySelectorAll('.oc-beacon-transient').forEach((el) => {
      el.getAnimations({ subtree: true }).forEach((a) => { a.pause(); a.currentTime = tt; });
    });
  }, t);

  const measure = () => page.evaluate(() => {
    const r = document.getElementById('target').getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  });

  // Every rendered effect element against the glyph box `m`: SVG shapes by their dense outline
  // through getScreenCTM (padded by half the stroke), every other leaf by its bounding rect.
  // Paint under a cut-out clip-path is left to the pixel check. Returns hit labels and how many
  // elements were actually visible, so an empty frame cannot pass for a clean one.
  function paintHits(m) {
    const hits = [];
    let rendered = 0;
    const inside = (x, y, pad) => x > m.left - pad && x < m.right + pad && y > m.top - pad && y < m.bottom + pad;
    document.querySelectorAll('.oc-beacon-transient').forEach((root) => {
      const clipped = !!root.style.clipPath;
      root.querySelectorAll('*').forEach((el) => {
        let o = 1;
        for (let n = el; n && n !== root.parentNode; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
        if (!(o > 0)) return;
        const name = el.tagName + (el.getAttribute('class') ? '.' + el.getAttribute('class') : '');
        if (typeof el.getTotalLength === 'function') {
          rendered++;
          if (clipped) return;
          const mat = el.getScreenCTM(), len = el.getTotalLength();
          const pad = (parseFloat(el.getAttribute('stroke-width')) || 0) / 2;
          for (let k = 0; k <= 80; k++) {
            const pt = el.getPointAtLength(len * k / 80);
            const q = new DOMPoint(pt.x, pt.y).matrixTransform(mat);
            if (inside(q.x, q.y, pad)) { hits.push(`<${name}> outline at ${q.x.toFixed(1)},${q.y.toFixed(1)}`); break; }
          }
        } else if (!el.children.length && !(el instanceof SVGElement)) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) return;
          rendered++;
          if (!clipped && r.left < m.right && r.right > m.left && r.top < m.bottom && r.bottom > m.top) hits.push(`<${name}> bbox ${[r.left, r.top, r.right, r.bottom].map((v) => v.toFixed(0))}`);
        }
      });
    });
    return { hits, rendered };
  }

  async function protectedRun(label, key) {
    const dur = await replayFrozen();
    assert.ok(dur > 0, `${label}: no animations mounted`);
    const m = await measure();
    assert.strictEqual(await page.evaluate(() => window.scrollY), SCROLL_Y, `${label}: page stays scrolled to ${SCROLL_Y}`);
    const hits = [];
    let sawPaint = false;
    for (const f of FRACTIONS) {
      await seek(dur * f);
      const res = await page.evaluate(paintHits, m);
      if (res.rendered) sawPaint = true;
      res.hits.forEach((h) => hits.push(`t=${Math.round(dur * f)} ${h}`));
    }
    assert.ok(sawPaint, `${label}: the effect rendered nothing in any sampled frame`);
    assert.deepStrictEqual(hits.slice(0, 8), [], `${label}: effect paint entered the glyph box ${JSON.stringify(m)}`);
    return { dur, m };
  }

  async function pixelRun(label, dur, m) {
    const clip = { x: Math.round(m.left), y: Math.round(m.top), width: Math.round(m.width), height: Math.round(m.height) };
    await cancel();
    const base = await page.screenshot({ clip });
    assert.strictEqual(await replayFrozen() > 0, true);
    for (const f of PIXEL_FRACTIONS) {
      await seek(dur * f);
      const shot = await page.screenshot({ clip });
      assert.ok(base.equals(shot), `${label}: match rect pixels changed at t=${Math.round(dur * f)}ms`);
    }
  }

  async function prepare(key, size, lite) {
    await setSettings({ effect: key, enabledPacks: ['winter'], scrollBehavior: 'instant', performanceMode: lite },
      { motionSensitivity: 'full', beaconSize: size, animationSpeed: 'normal' });
    await scrollPageTo(page, 0);
    await search('glacierword');
    await scrollPageTo(page, SCROLL_Y);
  }

  describe('protected rect and cleanup, rendered, scrolled to y=500', () => {
    for (const key of WINTER) {
      for (const lite of [false, true]) {
        for (const size of SIZES) {
          // Known open defects: the case still runs and reports, but does not fail the run. Remove the entry when its bead is fixed.
          const todo = {}[`${key}/${lite ? 'lite' : 'full'}/${size}`];
          test(`${key} ${lite ? 'Lite' : 'Full'} Beacon Size ${size.toUpperCase()}: never enters the match glyph box, match pixels unchanged, drains after completion`, { todo }, async () => {
            errors.length = 0;
            const label = `${key}/${lite ? 'lite' : 'full'}/${size}`;
            await prepare(key, size, lite);
            const { dur, m } = await protectedRun(label, key);
            await pixelRun(label, dur, m);
            await cancel();
            // Natural completion: no freeze, no cancel.
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => !!document.querySelector('.oc-beacon-transient'), null, { timeout: POLL_TIMEOUT });
            await drain(label + ' natural completion');
            assert.deepStrictEqual(errors, [], `${label}: errors`);
          });
        }
      }
    }
  });

  describe('light and dark pages', () => {
    for (const key of WINTER) {
      test(`${key}: runs without overlap on a white and on a dark page`, async () => {
        errors.length = 0;
        try {
          await prepare(key, 'm', false);
          for (const [bg, fg] of [['#ffffff', '#111111'], ['#101418', '#e8e8e8']]) {
            await page.evaluate(([b, f]) => { document.body.style.background = b; document.body.style.color = f; }, [bg, fg]);
            await protectedRun(`${key}/${bg}`, key);
            await cancel();
          }
        } finally {
          await page.evaluate(() => { document.body.style.background = '#fff'; document.body.style.color = '#111'; });
        }
        assert.deepStrictEqual(errors, [], `${key}: errors`);
      });
    }
  });

  describe('determinism', () => {
    for (const key of WINTER) {
      test(`${key}: the same effect played twice on the same match renders the same frames`, async () => {
        await prepare(key, 'm', false);
        const frames = async () => {
          const dur = await replayFrozen();
          const out = [];
          for (const f of [0.15, 0.4, 0.8]) {
            await seek(dur * f);
            out.push(await page.evaluate(() => Array.from(document.querySelectorAll('.oc-beacon-transient *')).map((el) => {
              const r = el.getBoundingClientRect();
              return [el.tagName, getComputedStyle(el).opacity, r.left.toFixed(2), r.top.toFixed(2), r.width.toFixed(2), r.height.toFixed(2)].join(' ');
            })));
          }
          await cancel();
          return { dur, out };
        };
        const a = await frames();
        const b = await frames();
        assert.strictEqual(a.dur, b.dur, `${key}: duration differs between plays`);
        assert.deepStrictEqual(b.out, a.out, `${key}: sampled frames differ between two plays`);
      });
    }
  });

  test('rapid switching: every Winter effect in turn, Enter on successive matches mid-animation, leaves no orphan and no errors', async () => {
    errors.length = 0;
    await scrollPageTo(page, 0);
    await setSettings({ enabledPacks: ['winter'], scrollBehavior: 'instant', performanceMode: false }, { motionSensitivity: 'full', beaconSize: 'm' });
    await search('driftword');
    for (let round = 0; round < 2; round++) {
      for (const key of WINTER) {
        await setSettings({ effect: key });
        for (let i = 0; i < 3; i++) {
          await page.keyboard.press('Enter');
          await page.waitForTimeout(150);
        }
      }
    }
    await drain('rapid switching');
    assert.deepStrictEqual(errors, [], 'errors');
  });

  describe('pack wiring', () => {
    const rowSel = (k) => `#oc-wrap >> [data-oc-key="effect:${k}"]`;
    const openSettings = async () => {
      await page.locator('#oc-wrap >> button[title="Options"]').click();
      await page.waitForSelector('#oc-wrap >> #oc-settings-panel', { timeout: POLL_TIMEOUT });
    };
    const closeFinder = async () => {
      // The first Escape closes an open settings panel, the next closes the find bar.
      for (let i = 0; i < 3 && await page.evaluate(() => !!document.getElementById('oc-wrap')); i++) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
      }
      await page.waitForFunction(() => !document.getElementById('oc-wrap'), null, { timeout: POLL_TIMEOUT });
    };

    test('settings picker lists no Winter effect with packs off, and every Winter effect with winter on', async () => {
      await setSettings({ enabledPacks: [] });
      await scrollPageTo(page, 0);
      await openFinder();
      await openSettings();
      for (const key of WINTER) assert.strictEqual(await page.locator(rowSel(key)).count(), 0, `${key} listed with packs off`);
      await closeFinder();
      await setSettings({ enabledPacks: ['winter'] });
      await openFinder();
      await openSettings();
      for (const key of WINTER) assert.strictEqual(await page.locator(rowSel(key)).count(), 1, `${key} not selectable with winter on`);
      await closeFinder();
    });

    test('pack-discovery notice appears while Winter is the undiscovered pack, and is not shown once every pack is on or it was dismissed', async () => {
      const notice = '#oc-wrap >> .oc-pack-notice';
      const others = KNOWN_PACKS.filter((p) => p !== 'winter');
      const cases = [
        [[], false, 1], [others, false, 1], [KNOWN_PACKS, false, 0], [[], true, 0],
      ];
      try {
        for (const [packs, dismissed, expected] of cases) {
          await setSettings({ enabledPacks: packs, packsNoticeDismissed: dismissed });
          await openFinder();
          assert.strictEqual(await page.locator(notice).count(), expected,
            `packs=${JSON.stringify(packs)} dismissed=${dismissed}: notice count`);
          await closeFinder();
        }
      } finally {
        await setSettings({ enabledPacks: ['winter'], packsNoticeDismissed: true });
      }
    });

    test('popup Load effect packs list has a Winter row whose count equals the number of winter registry entries', async () => {
      const popup = await ctx.newPage();
      try {
        await popup.goto(`chrome-extension://${extId}/popup.html`);
        await popup.waitForSelector('#pack-picker-toggle');
        await waitForPopupReady(popup);
        await popup.click('#pack-picker-toggle');
        const row = popup.locator('.pack-row', { has: popup.locator('input[data-pack="winter"]') });
        assert.strictEqual(await row.count(), 1, 'one Winter row');
        assert.match(await row.innerText(), /Winter/);
        assert.strictEqual((await row.locator('.pack-count').innerText()).trim(), `${WINTER.length} effects`);
      } finally {
        await popup.close();
      }
    });
  });
});
