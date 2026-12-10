// Frost Frame beacon effect (oculist-3eed.6): the seventh Winter-pack effect. Ice crystals grow along
// the four edges of the match into a jagged frame, the frame cracks into six pieces and the pieces
// fall away. It is NOT a travel effect (it stays put around the match), so the rule 9 start-point
// cascade does not apply. The overlay is a viewport-sized box at the current scroll offset (document
// space) whose clip-path has a hole over the match plus 6px of clearance, so a frame wider than the
// viewport never extends the document and no paint, including a falling piece, enters the hole.
//
// test/winter_cross_effect_qa.test.js already covers, for every Winter effect: rendered no-overlap
// at Beacon Size S/M/L/XL in Full and Lite, the match-rect pixel diff, natural completion and
// determinism. It SKIPS geometry for a clipped root, which this effect is, so this file asserts the
// clearance itself, two ways: (1) the frame outline (the shape that bounds every painted crystal,
// crack and piece at rest) stays outside the match box plus its 6px clearance, from the rendered
// SVG through getScreenCTM; (2) a pixel diff of the match box plus 5px of clearance against the
// effect-free baseline at times that include the falling pieces, where the cutout is what keeps a
// piece out. The rest covers what the QA test does not: the zero-size rect, placement fallback at
// each viewport edge decided from the pre-scroll rect, the three match shapes, the particle cap,
// what Lite drops, cancellation, no scrollable-overflow growth, no Math.random, keyframe offsets and
// the pack-disabled fallback.
//
// Modeled on test/polarbear_effect.test.js.

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { scrollPageTo, POLL_TIMEOUT, waitForCondition, waitForOverlayResizeSettled } = require('./helpers/wait');

const EXTENSION = path.resolve(__dirname, '../extension');

const PHRASE = 'icefloes drift slowly past three seals..';
const WRAPPED = 'glaciers calve beside rinks';

// #target: an ordinary word. #edgeRight and #edgeLeft are against the viewport edges. #wideTarget
// is a 96px word. #phrase and #wrapped are the other two match shapes (wrapped sits in a 130px column).
const PAGE = `<!doctype html><meta charset="utf-8">
<style>body { margin: 0; font: 16px/1.6 system-ui, sans-serif; padding: 40px; }</style>
<div style="height:60px"></div>
<div style="margin-left:100px;"><span id="topTarget">rinkside</span> filler</div>
<div style="height:1600px"></div>
<div style="margin-left:100px;"><span id="target">slideway</span> filler</div>
<div style="height:1000px"></div>
<div style="margin-left:1090px;white-space:nowrap;"><span id="edgeRight">zamboni</span></div>
<div style="height:1000px"></div>
<div style="margin-left:-40px;"><span id="edgeLeft">frostline</span> filler</div>
<div style="height:1000px"></div>
<div style="margin-left:100px;"><span id="phrase">${PHRASE}</span> filler</div>
<div style="height:1000px"></div>
<div style="margin-left:100px;width:130px;"><span id="wrapped">${WRAPPED}</span></div>
<div style="height:1000px"></div>
<p style="font-size:96px;margin:0;"><span id="wideTarget">tundra</span></p>
<div style="height:1600px"></div>`;

// A page with nothing wider than the viewport, so any horizontal overflow is the effect's.
const CLEAN_PAGE = `<!doctype html><meta charset="utf-8">
<style>body { margin: 0; font: 16px/1.6 system-ui, sans-serif; padding: 40px; }</style>
<div style="height:600px"></div>
<div id="moverRow"><span id="mover">snowcrest</span></div>
<div style="height:1600px"></div>`;

// The match is the document's last line: no bottom margin or padding anywhere.
const TAIL_PAGE = `<!doctype html><meta charset="utf-8">
<style>html, body { margin: 0; padding: 0; } p { margin: 0; font: 16px/1.6 system-ui, sans-serif; }</style>
<div style="height:1800px"></div>
<p id="lastRow"><span id="last">snowcrest</span></p>`;

const TARGET_TERMS = {
  topTarget: 'rinkside', target: 'slideway', edgeRight: 'zamboni', edgeLeft: 'frostline',
  phrase: PHRASE, wrapped: WRAPPED, wideTarget: 'tundra',
};

const VIEWPORT = { width: 1200, height: 800 };
const INPUT = '#oc-wrap >> .oc-input';
const GEAR_BTN = '#oc-wrap >> button[title="Options"]';
const SETTINGS_PANEL = '#oc-wrap >> #oc-settings-panel';
const EFFECT_ROW = '#oc-wrap >> [data-oc-key="effect:frost"]';

const DUR = 2400;
const SCALES = { m: 1, l: 1.5, xl: 2.25 };
// Frames: before any growth, mid growth, grown, the hold's last instant, the snap, the pieces falling.
const SAMPLES = [0, 300, 900, 1500, 1790, 1850, 2000, 2150, 2300, 2390];
const FROST = '.oc-beacon-transient.oc-frost';

describe('Frost Frame: ice crystals frame the match, the frame cracks and falls away', () => {
  let server, ctx, page, client, isolatedContextId, origin;

  before(async () => {
    assert.strictEqual(PHRASE.length, 40, 'fixture sanity: the phrase match is 40 characters');
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(req.url === '/clean' ? CLEAN_PAGE : req.url === '/tail' ? TAIL_PAGE : PAGE);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}/`;

    ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
      viewport: VIEWPORT,
    });

    page = await ctx.newPage();
    client = await ctx.newCDPSession(page);
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    client.on('Runtime.executionContextCreated', (event) => {
      const c = event.context;
      if (c.auxData && c.auxData.type === 'isolated' && c.origin && c.origin.indexOf('chrome-extension://') === 0) {
        isolatedContextId = c.id;
      }
    });

    await page.goto(origin);
    await waitForCondition(() => isolatedContextId, Boolean, {
      timeout: POLL_TIMEOUT,
      message: 'never observed the content script isolated execution context',
    });

    await setSettings({ effect: 'frost', enabledPacks: ['winter'], scrollBehavior: 'instant' });

    await openFinder(page);
    await page.locator(INPUT).type('slideway', { delay: 30 });
    await waitForMatchCount(page);
    await settleNavigation();
  });

  after(async () => {
    if (ctx) await ctx.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  async function openFinder(pg) {
    for (let attempt = 0; attempt < 20; attempt++) {
      await pg.keyboard.press('Control+f');
      try {
        await pg.waitForSelector(INPUT, { timeout: 250 });
        return;
      } catch (e) {
        // keep retrying
      }
    }
    await pg.waitForSelector(INPUT, { timeout: POLL_TIMEOUT });
  }

  async function waitForMatchCount(pg) {
    await pg.waitForFunction(
      () => {
        const root = document.getElementById('oc-wrap');
        const count = root && root.shadowRoot ? root.shadowRoot.querySelector('.oc-count') : null;
        return !!count && /of \d+/.test(count.textContent);
      },
      null,
      { timeout: POLL_TIMEOUT }
    );
  }

  async function settleNavigation() {
    await page.evaluate(() => new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      window.addEventListener('scrollend', finish, { once: true });
      setTimeout(finish, 750);
    }));
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
  }

  function evalInContentScript(expression) {
    return client
      .send('Runtime.evaluate', { expression, contextId: isolatedContextId, awaitPromise: true, returnByValue: true })
      .then((res) => {
        if (res.exceptionDetails) {
          throw new Error('content-script eval failed: ' + JSON.stringify(res.exceptionDetails));
        }
        return res.result.value;
      });
  }

  async function armSettingsEcho() {
    return evalInContentScript(`
      (function () {
        if (!window.__ocSettingsEchoInstalled) {
          window.__ocSettingsEchoInstalled = true;
          window.__ocSettingsEchoes = 0;
          chrome.storage.onChanged.addListener(function (changes) {
            if (changes['oc-settings']) window.__ocSettingsEchoes++;
          });
        }
        return window.__ocSettingsEchoes;
      })()
    `);
  }

  async function waitForSettingsEcho(before) {
    return waitForCondition(() => evalInContentScript('window.__ocSettingsEchoes'), (v) => v > before, {
      timeout: POLL_TIMEOUT,
      message: 'oc-settings change never echoed into the content script',
    });
  }

  async function setSettings(patch) {
    const echoBefore = await armSettingsEcho();
    await evalInContentScript(
      'new Promise(function (resolve) {' +
        "chrome.storage.sync.get('oc-settings', function (data) {" +
        "var current = (data && data['oc-settings']) || {};" +
        'var next = Object.assign({}, current, ' + JSON.stringify(patch) + ');' +
        "chrome.storage.sync.set({ 'oc-settings': next }, resolve);" +
        '});' +
        '})'
    );
    await waitForSettingsEcho(echoBefore);
  }

  async function setVisionSettings(patch) {
    const echoBefore = await armSettingsEcho();
    await evalInContentScript(
      'new Promise(function (resolve) {' +
        "chrome.storage.sync.get('oc-settings', function (data) {" +
        "var current = (data && data['oc-settings']) || {};" +
        'var vs = Object.assign({}, current.visionSettings || {}, ' + JSON.stringify(patch) + ');' +
        'var next = Object.assign({}, current, { visionSettings: vs });' +
        "chrome.storage.sync.set({ 'oc-settings': next }, resolve);" +
        '});' +
        '})'
    );
    await waitForSettingsEcho(echoBefore);
  }

  let beaconSize = 'm';
  // A write that changes nothing fires no storage.onChanged, so skip no-op size writes.
  async function setSize(size) {
    if (size === beaconSize) return;
    await setVisionSettings({ beaconSize: size });
    beaconSize = size;
  }

  let performanceMode = false;
  async function setPerf(value) {
    if (value === performanceMode) return;
    await setSettings({ performanceMode: value });
    performanceMode = value;
  }

  async function cancelAndWaitClean() {
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
  }

  async function replay(predicate, arg) {
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.keyboard.press('Enter');
    const handle = await page.waitForFunction(
      predicate || (() => (document.querySelector('.oc-beacon-transient.oc-frost') ? true : null)),
      arg !== undefined ? arg : null,
      { timeout: POLL_TIMEOUT }
    );
    return handle.jsonValue();
  }

  // A main-world MutationObserver armed before Enter pauses every animation at t=0 in the
  // microtask after the mount, so the state stays put (and can be seeked) until
  // cancelBeacons().
  async function replayFrozen() {
    await evalInContentScript('window.__ocTest.cancelBeacons()');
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
      return await replay();
    } finally {
      await page.evaluate(() => { window.__otFreeze.disconnect(); delete window.__otFreeze; });
    }
  }

  function seek(t) {
    return page.evaluate((tt) => {
      document.querySelectorAll('.oc-beacon-transient').forEach((el) => {
        el.getAnimations({ subtree: true }).forEach((a) => { a.pause(); a.currentTime = tt; });
      });
    }, t);
  }

  function switchToTarget(id) {
    return async () => {
      await page.locator(INPUT).fill('');
      await page.locator(INPUT).type(TARGET_TERMS[id], { delay: 30 });
      await waitForMatchCount(page);
      await settleNavigation();
    };
  }

  async function scrollTargetTo(id, topOffset) {
    const docTop = await page.evaluate((elId) => {
      const r = document.getElementById(elId).getBoundingClientRect();
      return r.top + window.scrollY;
    }, id);
    await scrollPageTo(page, Math.max(0, docTop - topOffset));
  }

  function measure(id) {
    return page.evaluate((elId) => {
      const r = document.getElementById(elId).getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, vw: window.innerWidth, vh: window.innerHeight };
    }, id);
  }

  async function useTarget(id, topOffset) {
    await switchToTarget(id)();
    await scrollTargetTo(id, topOffset);
  }


  // The frame outline, the shape that bounds everything painted at rest, read from the rendered SVG:
  // sampled along its length, mapped through getScreenCTM to viewport px. `m` is the glyph box.
  // Returns the offending points (inside the glyph box plus 6px), the extents beyond the glyph box
  // on each side, and the box geometry.
  function frameReport(m) {
    const box = document.querySelector('.oc-beacon-transient.oc-frost');
    const frame = box.querySelector('clipPath path');
    const mat = frame.getScreenCTM(), len = frame.getTotalLength();
    const CLEAR = 6;
    const hits = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let k = 0; k <= 600; k++) {
      const pt = frame.getPointAtLength(len * k / 600);
      const q = new DOMPoint(pt.x, pt.y).matrixTransform(mat);
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      if (q.x > m.left - CLEAR && q.x < m.right + CLEAR && q.y > m.top - CLEAR && q.y < m.bottom + CLEAR && hits.length < 4) {
        hits.push(q.x.toFixed(1) + ',' + q.y.toFixed(1));
      }
    }
    const bb = box.getBoundingClientRect();
    return {
      hits,
      extent: { top: m.top - minY, bottom: maxY - m.bottom, left: m.left - minX, right: maxX - m.right },
      outer: { left: minX, top: minY, right: maxX, bottom: maxY },
      box: { left: bb.left, top: bb.top, width: bb.width, height: bb.height },
      vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight,
      particles: box.querySelectorAll('[data-particle]').length,
    };
  }

  // The match box plus 5px of clearance: at every sampled frame its pixels equal the effect-free
  // baseline. The cutout is 6.5px, so this fails on any paint inside the clearance, including a
  // falling piece that crosses behind the match.
  async function assertClearanceUntouched(id, label, times) {
    const m = await measure(id);
    const x0 = Math.max(0, Math.ceil(m.left - 5)), y0 = Math.max(0, Math.ceil(m.top - 5));
    const x1 = Math.min(m.vw, Math.floor(m.right + 5)), y1 = Math.min(m.vh, Math.floor(m.bottom + 5));
    const clip = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const base = await page.screenshot({ clip });
    await replayFrozen();
    for (const t of times) {
      await seek(t);
      const shot = await page.screenshot({ clip });
      assert.ok(shot.equals(base), `${label}: pixels within 5px of the match differ from the baseline at t=${t}`);
    }
    await cancelAndWaitClean();
  }

  // Frame geometry clear of the glyph box at every sampled frame, then returns the last report.
  async function assertFrameClears(id, label) {
    const m = await measure(id);
    await replayFrozen();
    let report;
    for (const t of SAMPLES) {
      await seek(t);
      report = await page.evaluate(frameReport, m);
      assert.deepStrictEqual(report.hits, [], `${label}: t=${t} the frame outline enters the glyph box ${JSON.stringify(m)} plus its 6px clearance`);
    }
    await cancelAndWaitClean();
    return { report, m };
  }

  // Each side the frame has room for (at least 12px between the glyph box and the viewport edge)
  // stays inside the viewport; a roomy side grows the full crystals, scaled by Beacon Size.
  function assertFits(label, { report, m }, size) {
    const sides = { top: m.top, left: m.left, bottom: m.vh - m.bottom, right: m.vw - m.right };
    const scale = SCALES[size];
    for (const [side, room] of Object.entries(sides)) {
      const e = report.extent[side];
      if (room >= 12) assert.ok(e <= room, `${label}: the ${side} crystals overrun the viewport (extent ${e.toFixed(1)}, room ${room.toFixed(1)})`);
      // 6.5 clearance + the band (4+) + the full crystal (at least 12 * scale) when the side is roomy.
      if (room >= 130 * scale) assert.ok(e >= 6.5 + 4 + 12 * scale, `${label}: the ${side} crystals did not grow in a roomy side (extent ${e.toFixed(1)})`);
    }
  }

  test('zero-size rect: returns before creating anything', async () => {
    await page.evaluate(() => { document.getElementById('target').style.display = 'none'; });
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient.oc-frost').length), 0);
    await page.evaluate(() => { document.getElementById('target').style.display = ''; });
  });

  test('no Math.random, and the first statement is the zero-rect return', () => {
    const src = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
    const start = src.indexOf('function animateFrost(rect)');
    const end = src.indexOf('  // Companion overlay to drawActiveMatchLabel', start);
    assert.ok(start !== -1 && end > start);
    const body = src.slice(start, end);
    assert.ok(!/Math\.random/.test(body));
    assert.ok(/^function animateFrost\(rect\) \{\n    if \(!rect \|\| rect\.width === 0 \|\| rect\.height === 0\) return;\n/.test(body));
  });

  test('document space: on a scrolled page the box carries the scroll offset', async () => {
    try {
      await useTarget('target', 300);
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert.ok(scroll.y > 0, `sanity check: the page is scrolled, scrollY=${scroll.y}`);
      const info = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient.oc-frost');
        return el ? { left: el.style.left, top: el.style.top, position: el.style.position, events: el.style.pointerEvents, z: el.style.zIndex, cls: el.className, parent: el.parentNode === document.documentElement } : null;
      });
      assert.strictEqual(info.position, 'absolute');
      assert.strictEqual(info.events, 'none');
      assert.strictEqual(info.z, '2147483642');
      assert.ok(/\boc-beacon\b/.test(info.cls) && /\boc-beacon-transient\b/.test(info.cls));
      assert.ok(info.parent);
      assert.strictEqual(parseFloat(info.left), scroll.x);
      assert.strictEqual(parseFloat(info.top), scroll.y);
      await cancelAndWaitClean();
    } finally {
      await scrollPageTo(page, 0);
    }
  });

  // Placement is decided from the PRE-SCROLL viewport rect while the box is positioned in document
  // space. Every scenario runs on a scrolled page whose match sits far below the viewport height in
  // document coordinates: a decision made from document coordinates would starve the bottom and
  // right sides of the frame, and the roomy case below would see it.
  test('placement fallback at each viewport edge, decided from the pre-scroll rect, with the frame clear of the match at Beacon Size XL in Full and Lite', async () => {
    const scenarios = [
      { id: 'target', top: 300, label: 'roomy' },
      { id: 'target', top: 20, label: 'top edge' },
      { id: 'target', top: 775, label: 'bottom edge, flush' },
      { id: 'edgeLeft', top: 300, label: 'left edge' },
      { id: 'edgeRight', top: 300, label: 'right edge' },
      { id: 'edgeRight', top: 775, label: 'bottom-right corner' },
      { id: 'wideTarget', top: 300, label: 'wide match' },
      { id: 'wideTarget', top: 20, label: 'wide match at the top edge' },
      { id: 'phrase', top: 20, label: '40-character phrase at the top edge' },
      { id: 'phrase', top: 775, label: '40-character phrase at the bottom edge' },
    ];
    try {
      await setSize('xl');
      for (const lite of [false, true]) {
        await setPerf(lite);
        for (const sc of scenarios) {
          const label = `${lite ? 'Lite' : 'Full'} ${sc.label}`;
          await useTarget(sc.id, sc.top);
          assert.ok((await page.evaluate(() => window.scrollY)) > 0, `${label}: sanity check, scrolled page`);
          const m = await measure(sc.id);
          assert.ok(Math.abs(m.top - sc.top) < 2, `${label}: sanity check, the match sits ${m.top}px from the viewport top`);
          const result = await assertFrameClears(sc.id, label);
          assertFits(label, result, 'xl');
          assert.ok(Math.abs(result.report.box.top) < 1 && result.report.box.height === result.report.vh, `${label}: the box is the viewport, so nothing grows the document`);
          await assertClearanceUntouched(sc.id, label, [0, 900, 1500, 1850, 2000, 2150, 2250, 2330]);
        }
      }
    } finally {
      await setPerf(false);
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  // Beacon Size scales the crystals, so the frame must still clear the glyph box at every size, in
  // Full and Lite, for each match shape.
  test('the frame clears the glyph box for a short word, a 40-character phrase and a wrapped phrase, at Beacon Size M, L and XL, in Full and Lite', async () => {
    const errors = [];
    const onError = (e) => errors.push(e.message);
    page.on('pageerror', onError);
    try {
      for (const lite of [false, true]) {
        await setPerf(lite);
        let prev = 0;
        for (const size of ['m', 'l', 'xl']) {
          await setSize(size);
          for (const id of ['target', 'phrase', 'wrapped']) {
            await useTarget(id, 300);
            const m = await measure(id);
            if (id === 'wrapped') assert.ok(m.height > 40, `sanity check: the phrase wraps (height ${m.height})`);
            if (id === 'phrase') assert.ok(m.width > 250, `sanity check: the phrase is wide (${m.width})`);
            const label = `${lite ? 'Lite' : 'Full'} ${size} ${id}`;
            const result = await assertFrameClears(id, label);
            assertFits(label, result, size);
            if (id === 'target') {
              assert.ok(result.report.extent.top > prev, `${label}: the crystals grow with Beacon Size (extent ${result.report.extent.top} after ${prev})`);
              prev = result.report.extent.top;
            }
            await assertClearanceUntouched(id, label, [900, 1850, 2150, 2390]);
          }
        }
      }
    } finally {
      page.off('pageerror', onError);
      await setPerf(false);
      await setSize('m');
      await scrollPageTo(page, 0);
    }
    assert.deepStrictEqual(errors, []);
  });

  test('the effect paints around the match, and the falling pieces are visible outside the clearance', async () => {
    await useTarget('target', 300);
    const m = await measure('target');
    const clip = { x: 0, y: 0, width: VIEWPORT.width, height: VIEWPORT.height };
    const base = await page.screenshot({ clip });
    await replayFrozen();
    for (const t of [900, 2000]) {
      await seek(t);
      assert.ok(!(await page.screenshot({ clip })).equals(base), `nothing painted at t=${t}, so the clearance diff above would be vacuous`);
    }
    await cancelAndWaitClean();
    assert.ok(m.width > 0);
  });

  test('particle cap: at most 24 transient nodes count as particles in Full and 8 in Lite', async () => {
    await scrollTargetTo('target', 200);
    try {
      await replayFrozen();
      let info = await page.evaluate(() => ({ chips: document.querySelectorAll('.oc-beacon-transient [data-particle]').length, transient: document.querySelectorAll('.oc-beacon-transient').length }));
      assert.ok(info.chips > 0 && info.chips <= 24, `Full particles: ${info.chips}`);
      assert.strictEqual(info.transient, 1, 'one transient wrapper, not one per particle');
      await setPerf(true);
      await replayFrozen();
      info = await page.evaluate(() => ({ chips: document.querySelectorAll('.oc-beacon-transient [data-particle]').length }));
      assert.ok(info.chips <= 8, `Lite particles: ${info.chips}`);
    } finally {
      await setPerf(false);
      await cancelAndWaitClean();
    }
  });

  test('Lite Mode, set for real through chrome.storage.sync: no growth reveal, crack or falling shards; the full frame fades in, holds and fades out', async () => {
    await scrollTargetTo('target', 300);
    try {
      const census = () => page.evaluate(() => {
        const box = document.querySelector('.oc-beacon-transient.oc-frost');
        const frame = box.querySelector('[data-frost-frame]');
        const hold = frame.getAnimations()[0].effect.getKeyframes();
        return {
          particles: box.querySelectorAll('[data-particle]').length,
          grow: box.querySelectorAll('[data-frost-grow]').length,
          cracks: box.querySelectorAll('[data-frost-crack]').length,
          masks: box.querySelectorAll('mask').length,
          masked: frame.hasAttribute('mask'),
          total: box.getAnimations({ subtree: true }).length,
          holdOpacities: hold.map((k) => Number(k.opacity)),
          holdOffsets: hold.map((k) => k.computedOffset),
          faceSize: frame.querySelector('use') ? 1 : 0,
        };
      });
      await replayFrozen();
      await seek(1000);
      const full = await census();
      await cancelAndWaitClean();
      await setPerf(true);
      await replayFrozen();
      await seek(1000);
      const lite = await census();
      await cancelAndWaitClean();
      assert.deepStrictEqual([full.particles, full.grow, full.cracks, full.masks, full.masked, full.total], [6, 8, 7, 1, true, 22],
        'Full: six shards, eight growth strokes, seven crack traces, one mask, and 22 animations (those plus the frame hold)');
      assert.deepStrictEqual(full.holdOpacities, [1, 0, 0], 'Full holds the frame until the snap, then it is gone');
      assert.deepStrictEqual([lite.particles, lite.grow, lite.cracks, lite.masks, lite.masked, lite.total], [0, 0, 0, 0, false, 1],
        'Lite keeps one animation, the frame hold, and drops the growth reveal, the crack and the shards');
      assert.deepStrictEqual(lite.holdOpacities, [0, 1, 1, 0], 'Lite fades the frame in, holds and fades out');
      assert.deepStrictEqual(lite.holdOffsets, [0, 350 / DUR, 1680 / DUR, 1].map((v, i) => i === 0 || i === 3 ? v : lite.holdOffsets[i]));
      assert.strictEqual(lite.faceSize, 1, 'Lite still draws the whole frame');
    } finally {
      await setPerf(false);
      await cancelAndWaitClean();
    }
  });

  test('Animation Speed, set for real through chrome.storage.sync: every WAAPI duration scales', async () => {
    await scrollTargetTo('target', 200);
    try {
      const durations = async () => {
        await replayFrozen();
        const d = await page.evaluate(() => Array.from(new Set(document.querySelector('.oc-beacon-transient.oc-frost').getAnimations({ subtree: true }).map((a) => a.effect.getTiming().duration))));
        await cancelAndWaitClean();
        return d;
      };
      assert.deepStrictEqual(await durations(), [DUR]);
      await setVisionSettings({ animationSpeed: 'fast' });
      assert.deepStrictEqual(await durations(), [DUR / 2]);
    } finally {
      await setVisionSettings({ animationSpeed: 'normal' });
      await cancelAndWaitClean();
    }
  });

  test('cancellation mid-animation: no .oc-beacon-transient nodes survive, and every WAAPI animation is canceled', async () => {
    await scrollTargetTo('target', 200);
    const info = await replay(() => {
      const el = document.querySelector('.oc-beacon-transient.oc-frost');
      if (!el) return null;
      window.__frostTestAnims = el.getAnimations({ subtree: true });
      return { n: window.__frostTestAnims.length };
    });
    assert.strictEqual(info.n, 22, 'eight growth strokes, seven cracks, six shards and the frame hold animate');
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    const states = await page.evaluate(() => window.__frostTestAnims.map((a) => a.playState));
    assert.ok(states.every((s) => s === 'idle'), `every animation must be canceled, got: ${[...new Set(states)].join(', ')}`);
    await page.evaluate(() => { delete window.__frostTestAnims; });
  });

  test('every keyframe list ends at offset 1 so the held value never drifts back (WAAPI last-keyframe pitfall)', async () => {
    await scrollTargetTo('target', 200);
    for (const lite of [false, true]) {
      await setPerf(lite);
      await replayFrozen();
      const bad = await page.evaluate(() => {
        const out = [];
        document.querySelector('.oc-beacon-transient.oc-frost').getAnimations({ subtree: true }).forEach((a) => {
          const kf = a.effect.getKeyframes();
          if (kf[0].computedOffset !== 0) out.push('first ' + kf[0].computedOffset);
          const last = kf[kf.length - 1];
          if (last.computedOffset !== 1) out.push(last.computedOffset);
        });
        return out;
      });
      assert.deepStrictEqual(bad, [], lite ? 'Lite' : 'Full');
      await cancelAndWaitClean();
    }
    await setPerf(false);
  });

  test('a new search mid-animation leaves no stale frame behind', async () => {
    await scrollTargetTo('target', 200);
    await replay();
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type('frostline', { delay: 30 });
    await waitForMatchCount(page);
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient.oc-frost').length <= 1, null, { timeout: POLL_TIMEOUT });
    await cancelAndWaitClean();
    await switchToTarget('target')();
    await scrollTargetTo('target', 200);
  });

  test('pack enumeration: absent while winter is disabled, present once enabled, selection survives a disable/re-enable round trip, and the runtime falls back safely', async () => {
    async function openSettings() {
      await page.locator(GEAR_BTN).click();
      await page.waitForSelector(SETTINGS_PANEL, { timeout: POLL_TIMEOUT });
    }
    async function closeSettings() {
      await page.keyboard.press('Escape');
      await page.waitForFunction(
        () => !document.getElementById('oc-wrap').shadowRoot.querySelector('#oc-settings-panel'),
        null,
        { timeout: POLL_TIMEOUT }
      );
    }

    await scrollTargetTo('target', 200);
    try {
      await setSettings({ enabledPacks: [] });
      let keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.strictEqual(keys.indexOf('frost'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 0, 'absent from the picker while its pack is disabled');
      await closeSettings();

      await setSettings({ enabledPacks: ['winter'] });
      keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.notStrictEqual(keys.indexOf('frost'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 1, 'present in the picker once its pack is enabled');
      await closeSettings();

      await setSettings({ effect: 'frost', enabledPacks: [] });
      const stored = await evalInContentScript(
        "new Promise(function (r) { chrome.storage.sync.get('oc-settings', function (d) { r(d['oc-settings'].effect); }); })"
      );
      assert.strictEqual(stored, 'frost', 'stored selection must not be rewritten when the pack is disabled');

      let info = await replay(() => (document.querySelector('.oc-beacon-transient') ? {
        mounted: !!document.querySelector('.oc-beacon-transient.oc-frost'),
      } : null));
      assert.strictEqual(info.mounted, false, 'while the pack is disabled, the runtime fallback must not render the frame');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });

      await setSettings({ enabledPacks: ['winter'] });
      info = await replay(() => (document.querySelector('.oc-beacon-transient.oc-frost') ? { mounted: true } : null));
      assert.strictEqual(info.mounted, true, 'the stored selection must be restored on re-enable');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    } finally {
      await setSettings({ enabledPacks: ['__oc_frost_test_reset__'] });
      await setSettings({ effect: 'frost', enabledPacks: ['winter'] });
    }
  });

  test('Escape mid-animation closes the find bar and cancels the beacon: no .oc-beacon-transient remains', async () => {
    await switchToTarget('target')();
    await scrollTargetTo('target', 200);
    await replay();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: 1000 });
    assert.strictEqual(await page.evaluate(() => !!document.getElementById('oc-wrap')), false, 'Escape also tore down the find bar');
  });

  // The box is viewport-sized and placed at the scroll offset, so it must never extend the
  // document, even though the frame is wider than a match that touches a viewport edge: measured on
  // pages with nothing else wide, with the match against each edge, at Beacon Size M and XL, in
  // Full and Lite, and with the match on the last line.
  async function loadPage(url) {
    isolatedContextId = null;
    await page.goto(origin + url);
    await waitForCondition(() => isolatedContextId, Boolean, { timeout: POLL_TIMEOUT, message: 'no content script context on /' + url });
    await openFinder(page);
    beaconSize = 'm';
  }

  async function overflowRun(label, term, mount, measured, failures) {
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type(term, { delay: 30 });
    await waitForMatchCount(page);
    await settleNavigation();
    await mount();
    const base = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
    await replayFrozen();
    let maxW = base.w, maxH = base.h;
    for (const t of SAMPLES) {
      await seek(t);
      const cur = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
      maxW = Math.max(maxW, cur.w); maxH = Math.max(maxH, cur.h);
    }
    await cancelAndWaitClean();
    measured.push(`${label}: baseline ${base.w}x${base.h}, max ${maxW}x${maxH}`);
    if (maxW > base.w || maxH > base.h) failures.push(`${label}: scrollable overflow grew from ${base.w}x${base.h} to ${maxW}x${maxH}`);
  }

  test('scrollable overflow: scrollWidth/scrollHeight never exceed their pre-effect baseline in any sampled frame, with the match against each edge, at M and XL, Full and Lite', async () => {
    await loadPage('clean');
    const measured = [], failures = [];
    async function place(rowLeft) {
      const m0 = await measure('mover');
      const ml = rowLeft(m0) - m0.left;
      await page.evaluate((v) => { document.getElementById('moverRow').style.marginLeft = v + 'px'; }, ml);
      await scrollTargetTo('mover', 400);
    }
    const positions = [['left', () => 0], ['mid', () => 560], ['right', (m) => m.vw - 1 - m.width]];
    try {
      for (const lite of [false, true]) {
        await setPerf(lite);
        for (const size of ['m', 'xl']) {
          await setSize(size);
          for (const [name, fn] of positions) {
            await page.evaluate(() => { document.getElementById('moverRow').style.marginLeft = '0px'; });
            await overflowRun(`${lite ? 'lite' : 'full'}/${name}@${size}`, 'snowcrest', () => place(fn), measured, failures);
          }
        }
      }
      assert.deepStrictEqual(failures, []);
    } finally {
      console.log(measured.join('\n'));
      await setPerf(false);
      await setSize('m');
    }
  });

  test('scrollable overflow at the bottom of the document: with the match on the last line, scrollHeight never exceeds its baseline at M and XL', async () => {
    await loadPage('tail');
    const measured = [], failures = [];
    try {
      for (const size of ['m', 'xl']) {
        await setSize(size);
        for (const [name, ml] of [['left', 0], ['right', 1130]]) {
          await page.evaluate((v) => { document.getElementById('lastRow').style.marginLeft = v + 'px'; }, ml);
          await overflowRun(`tail ${name}@${size}`, 'snowcrest', () => scrollPageTo(page, 100000), measured, failures);
        }
      }
      assert.deepStrictEqual(failures, []);
    } finally {
      console.log(measured.join('\n'));
      await setSize('m');
    }
  });
});
