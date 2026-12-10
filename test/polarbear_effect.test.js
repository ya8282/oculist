// Polar Bear Peek beacon effect (oculist-3eed.5): the sixth Winter-pack effect. A polar bear rises
// from an ice floe below the match, hooks its paws on the floe, looks at the match and sinks back.
// It is NOT a travel effect (it stays put under the match), so the rule 9 start-point cascade does
// not apply. The overlay is a viewport-sized box at the current scroll offset (document space)
// holding a floe-sized root that clips its own paint, so a floe wider than the match never extends
// the document and the bear's hidden body never leaves the root.
//
// test/winter_cross_effect_qa.test.js already covers, for every Winter effect: rendered no-overlap
// at Beacon Size S/M/L/XL in Full and Lite, the match-rect pixel diff, natural completion and
// determinism. This file covers only what that one does not: the zero-size rect, placement fallback
// at each viewport edge decided from the pre-scroll rect (with a rendered no-overlap check at
// Beacon Size XL), the three match shapes, the particle cap, what Lite drops, cancellation, no
// scrollable-overflow growth, no Math.random, keyframe offsets, and the pack-disabled fallback.
//
// The root clips the body below the ice lip, so "rendered no-overlap" here means each leaf
// element's PAINTED box: its bounding rect intersected with every clipping ancestor (the lip clip,
// the root and the viewport box). The root's own box is asserted to sit clear of the glyph box too,
// since it bounds all paint.
//
// Modeled on test/skater_effect.test.js.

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
const EFFECT_ROW = '#oc-wrap >> [data-oc-key="effect:polarbear"]';

const DUR = 2600;
// Frames: the rise, the paw hook, the peek, the ear twitch, the sink.
const SAMPLES = [0, 300, 650, 1000, 1500, 1900, 2300, 2550];
const BEAR = '.oc-beacon-transient.oc-polarbear';

describe('Polar Bear Peek: a bear rises from an ice floe below the match, looks at it, sinks back', () => {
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

    await setSettings({ effect: 'polarbear', enabledPacks: ['winter'], scrollBehavior: 'instant' });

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
      predicate || (() => (document.querySelector('.oc-beacon-transient.oc-polarbear') ? true : null)),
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

  // Rendered paint against the glyph box `m` at the current (seeked) time. Every leaf element's
  // painted box is its bounding rect intersected with each clipping ancestor up to the viewport
  // box, so the bear's hidden body below the ice lip does not count but anything visible does.
  // The root box (which bounds all paint) must also sit clear of the glyph box, on the side the
  // effect reports. Returns the offending elements, how many painted, and the geometry.
  function paintReport(m) {
    const box = document.querySelector('.oc-beacon-transient.oc-polarbear');
    const root = box.firstElementChild;
    const PAD = 3;
    const clips = (el) => { const cs = getComputedStyle(el); return cs.overflow !== 'visible' || /^inset\(/.test(cs.clipPath); };
    const hits = [];
    let painted = 0;
    box.querySelectorAll('*').forEach((el) => {
      if (el.children.length) return;
      const r = el.getBoundingClientRect();
      let l = r.left, t = r.top, rt = r.right, b = r.bottom;
      for (let a = el.parentElement; a && a !== box.parentNode; a = a.parentElement) {
        if (a !== box && !clips(a)) continue;
        const c = a.getBoundingClientRect();
        l = Math.max(l, c.left); t = Math.max(t, c.top); rt = Math.min(rt, c.right); b = Math.min(b, c.bottom);
      }
      if (rt <= l || b <= t) return;
      painted++;
      if (l - PAD < m.right && rt + PAD > m.left && t - PAD < m.bottom && b + PAD > m.top) {
        const name = el.tagName + (el.getAttribute('class') ? '.' + el.getAttribute('class') : '');
        hits.push(`<${name}> painted box ${[l, t, rt, b].map((v) => v.toFixed(1))}`);
      }
    });
    const rr = root.getBoundingClientRect();
    const side = box.getAttribute('data-polarbear');
    const rootClear = side === 'above' ? rr.bottom <= m.top - 5 : rr.top >= m.bottom + 5;
    const bb = box.getBoundingClientRect();
    return {
      hits, painted, side, rootClear,
      root: { left: rr.left, top: rr.top, right: rr.right, bottom: rr.bottom },
      box: { left: bb.left, top: bb.top, width: bb.width, height: bb.height },
      vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight,
    };
  }

  // Rendered no-overlap at every sampled frame, then returns the last report.
  async function assertClearsMatch(id, label, expectedSide) {
    const m = await measure(id);
    await replayFrozen();
    let report;
    let sawPaint = false;
    for (const t of SAMPLES) {
      await seek(t);
      report = await page.evaluate(paintReport, m);
      if (report.painted) sawPaint = true;
      assert.deepStrictEqual(report.hits.slice(0, 4), [], `${label}: t=${t} painted box entered the glyph box ${JSON.stringify(m)}`);
      assert.ok(report.rootClear, `${label}: t=${t} the ${report.side} root ${JSON.stringify(report.root)} is not clear of the glyph box ${JSON.stringify(m)}`);
    }
    assert.ok(sawPaint, `${label}: nothing painted in any sampled frame`);
    if (expectedSide) assert.strictEqual(report.side, expectedSide, `${label}: placement side`);
    await cancelAndWaitClean();
    return report;
  }

  // The match rect's pixels at sampled frames equal the effect-free baseline.
  async function assertMatchPixelsUntouched(id, label) {
    const m = await measure(id);
    const x = Math.max(0, m.left);
    const clip = { x, y: m.top, width: Math.min(m.width, m.vw - x), height: m.height };
    const base = await page.screenshot({ clip });
    await replayFrozen();
    for (const t of [300, 800, 1500, 1900, 2300]) {
      await seek(t);
      const shot = await page.screenshot({ clip });
      assert.ok(shot.equals(base), `${label}: the match rect differs from the baseline at t=${t}`);
    }
    await cancelAndWaitClean();
  }

  test('zero-size rect: returns before creating anything', async () => {
    await page.evaluate(() => { document.getElementById('target').style.display = 'none'; });
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient.oc-polarbear').length), 0);
    await page.evaluate(() => { document.getElementById('target').style.display = ''; });
  });

  test('no Math.random, and the first statement is the zero-rect return', () => {
    const src = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
    const start = src.indexOf('function animatePolarBear(rect)');
    const end = src.indexOf('  // Companion overlay to drawActiveMatchLabel', start);
    assert.ok(start !== -1 && end > start);
    const body = src.slice(start, end);
    assert.ok(!/Math\.random/.test(body));
    assert.ok(/^function animatePolarBear\(rect\) \{\n    if \(!rect \|\| rect\.width === 0 \|\| rect\.height === 0\) return;\n/.test(body));
  });

  test('document space: on a scrolled page the box carries the scroll offset and the bear sits below the match', async () => {
    try {
      await useTarget('target', 300);
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert.ok(scroll.y > 0, `sanity check: the page is scrolled, scrollY=${scroll.y}`);
      const info = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient.oc-polarbear');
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
      await assertClearsMatch('target', 'scrolled page', 'below');
    } finally {
      await scrollPageTo(page, 0);
    }
  });

  // Placement is decided from the PRE-SCROLL viewport rect while the box is positioned in document
  // space. A match whose document top is far past the viewport height must still go below when it
  // is near the top of the viewport, and above when it is near the bottom.
  test('placement fallback at each viewport edge, decided from the pre-scroll rect, with no overlap at Beacon Size XL', async () => {
    const scenarios = [
      { id: 'target', top: 300, side: 'below', label: 'roomy' },
      { id: 'target', top: 20, side: 'below', label: 'top edge' },
      { id: 'target', top: 700, side: 'above', label: 'bottom edge' },
      { id: 'target', top: 775, side: 'above', label: 'bottom edge, flush', size: 'm' },
      { id: 'edgeLeft', top: 300, side: 'below', label: 'left edge' },
      { id: 'edgeRight', top: 300, side: 'below', label: 'right edge' },
      { id: 'edgeRight', top: 700, side: 'above', label: 'bottom-right corner' },
      { id: 'wideTarget', top: 300, side: 'below', label: 'wide match' },
      { id: 'phrase', top: 700, side: 'above', label: '40-character phrase at the bottom edge' },
    ];
    try {
      for (const lite of [false, true]) {
        await setPerf(lite);
        for (const sc of scenarios) {
          await setSize(sc.size || 'xl');
          const label = `${lite ? 'Lite' : 'Full'} ${sc.label}`;
          await useTarget(sc.id, sc.top);
          assert.ok((await page.evaluate(() => window.scrollY)) > 0, `${label}: sanity check, scrolled page`);
          const m = await measure(sc.id);
          assert.ok(Math.abs(m.top - sc.top) < 2, `${label}: sanity check, the match sits ${m.top}px from the viewport top`);
          const r = await assertClearsMatch(sc.id, label, sc.side);
          assert.ok(Math.abs(r.box.top) < 1 && r.box.height === r.vh, `${label}: the box is the viewport, so nothing grows the document`);
          assert.ok(r.root.top >= -1 && r.root.bottom <= r.vh + 1, `${label}: the figure fits the viewport vertically ${JSON.stringify(r.root)}`);
          await assertMatchPixelsUntouched(sc.id, label);
        }
      }
    } finally {
      await setPerf(false);
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  // A viewport too short for the figure on either side: the bear goes on the roomier side, shrinks to
  // fit that room, and still clears the match and the document.
  test('a viewport too short for the figure on either side: the roomier side wins, the figure shrinks, nothing overlaps or grows the document', async () => {
    const short = { width: VIEWPORT.width, height: 150 };
    try {
      await setSize('xl');
      await useTarget('target', 300);
      await waitForOverlayResizeSettled(page, evalInContentScript, short);
      for (const [top, side] of [[45, 'below'], [85, 'above']]) {
        await scrollTargetTo('target', top);
        const m = await measure('target');
        const before = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
        assert.ok(Math.abs(m.top - top) < 2, `sanity check: the match sits ${m.top}px from the top of a ${m.vh}px viewport`);
        const r = await assertClearsMatch('target', `short viewport, match at ${top}px`, side);
        await replayFrozen();
        await seek(1500);
        const after = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
        await cancelAndWaitClean();
        assert.deepStrictEqual(after, before, 'the document does not grow');
        assert.ok(r.root.top >= -1 && r.root.bottom <= r.vh + 1, `the figure shrank to fit the room ${JSON.stringify(r.root)}`);
      }
    } finally {
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  // The figure scales with Beacon Size, so every offset must grow with it, in Lite as well as Full.
  test('the figure clears the glyph box for a short word, a 40-character phrase and a wrapped phrase, at Beacon Size M, L and XL, in Full and Lite', async () => {
    const errors = [];
    const onError = (e) => errors.push(e.message);
    page.on('pageerror', onError);
    try {
      for (const lite of [false, true]) {
        await setPerf(lite);
        for (const size of ['m', 'l', 'xl']) {
          await setSize(size);
          for (const id of ['target', 'phrase', 'wrapped']) {
            await useTarget(id, 300);
            const m = await measure(id);
            if (id === 'wrapped') assert.ok(m.height > 40, `sanity check: the phrase wraps (height ${m.height})`);
            if (id === 'phrase') assert.ok(m.width > 250, `sanity check: the phrase is wide (${m.width})`);
            await assertClearsMatch(id, `${lite ? 'Lite' : 'Full'} ${size} ${id}`, 'below');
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

  test('Lite Mode, set for real through chrome.storage.sync: no rise, paw reach, gaze shift, ear twitch or drops; one held peek pose that fades in and out', async () => {
    await scrollTargetTo('target', 300);
    try {
      const census = () => page.evaluate(() => {
        const box = document.querySelector('.oc-beacon-transient.oc-polarbear');
        const root = box.firstElementChild;
        const behind = root.firstElementChild;
        const head = behind.firstElementChild;
        const fade = root.getAnimations()[0].effect.getKeyframes();
        return {
          drops: box.querySelectorAll('[data-particle]').length,
          total: box.getAnimations({ subtree: true }).length,
          headAnims: head.getAnimations({ subtree: true }).length,
          pawClip: root.children[2].style.clipPath,
          pawAnims: root.children[2].getAnimations({ subtree: true }).length,
          headTransform: head.style.transform,
          fadeOpacities: fade.map((k) => Number(k.opacity)),
          children: root.children.length,
        };
      });
      await replayFrozen();
      await seek(1500);
      const full = await census();
      await cancelAndWaitClean();
      await setPerf(true);
      await replayFrozen();
      await seek(1000);
      const lite = await census();
      await cancelAndWaitClean();
      assert.deepStrictEqual([full.drops, full.total], [4, 14], 'Full: four drops, floe, head, gaze, muzzle, two ears, paw window, two paws, four drops and the root fade');
      assert.deepStrictEqual([lite.drops, lite.total, lite.headAnims, lite.pawAnims], [0, 1, 0, 0], 'Lite keeps one animation, the root fade, and drops the rise, reach, gaze, ears and drops');
      assert.strictEqual(lite.pawClip, '', 'Lite has no paw window clip: the paws are simply on the floe');
      assert.notStrictEqual(lite.headTransform, '', 'Lite holds the head in the peek pose');
      assert.deepStrictEqual(lite.fadeOpacities, [0, 1, 1, 0], 'Lite fades in, holds and fades out');
      assert.strictEqual(lite.children, full.children - 4, 'Lite creates no drop elements');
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
        const d = await page.evaluate(() => Array.from(new Set(document.querySelector('.oc-beacon-transient.oc-polarbear').getAnimations({ subtree: true }).map((a) => a.effect.getTiming().duration))));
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
      const el = document.querySelector('.oc-beacon-transient.oc-polarbear');
      if (!el) return null;
      window.__bearTestAnims = el.getAnimations({ subtree: true });
      return { n: window.__bearTestAnims.length };
    });
    assert.strictEqual(info.n, 14, 'floe, head, gaze, muzzle, two ears, paw window, two paws, four drops and the root animate');
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    const states = await page.evaluate(() => window.__bearTestAnims.map((a) => a.playState));
    assert.ok(states.every((s) => s === 'idle'), `every animation must be canceled, got: ${[...new Set(states)].join(', ')}`);
    await page.evaluate(() => { delete window.__bearTestAnims; });
  });

  test('every keyframe list ends at offset 1 so the held value never drifts back (WAAPI last-keyframe pitfall)', async () => {
    await scrollTargetTo('target', 200);
    for (const lite of [false, true]) {
      await setPerf(lite);
      await replayFrozen();
      const bad = await page.evaluate(() => {
        const out = [];
        document.querySelector('.oc-beacon-transient.oc-polarbear').getAnimations({ subtree: true }).forEach((a) => {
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

  test('a new search mid-animation leaves no stale bear behind', async () => {
    await scrollTargetTo('target', 200);
    await replay();
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type('frostline', { delay: 30 });
    await waitForMatchCount(page);
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient.oc-polarbear').length <= 1, null, { timeout: POLL_TIMEOUT });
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
      assert.strictEqual(keys.indexOf('polarbear'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 0, 'absent from the picker while its pack is disabled');
      await closeSettings();

      await setSettings({ enabledPacks: ['winter'] });
      keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.notStrictEqual(keys.indexOf('polarbear'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 1, 'present in the picker once its pack is enabled');
      await closeSettings();

      await setSettings({ effect: 'polarbear', enabledPacks: [] });
      const stored = await evalInContentScript(
        "new Promise(function (r) { chrome.storage.sync.get('oc-settings', function (d) { r(d['oc-settings'].effect); }); })"
      );
      assert.strictEqual(stored, 'polarbear', 'stored selection must not be rewritten when the pack is disabled');

      let info = await replay(() => (document.querySelector('.oc-beacon-transient') ? {
        mounted: !!document.querySelector('.oc-beacon-transient.oc-polarbear'),
      } : null));
      assert.strictEqual(info.mounted, false, 'while the pack is disabled, the runtime fallback must not render the bear');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });

      await setSettings({ enabledPacks: ['winter'] });
      info = await replay(() => (document.querySelector('.oc-beacon-transient.oc-polarbear') ? { mounted: true } : null));
      assert.strictEqual(info.mounted, true, 'the stored selection must be restored on re-enable');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    } finally {
      await setSettings({ enabledPacks: ['__oc_polarbear_test_reset__'] });
      await setSettings({ effect: 'polarbear', enabledPacks: ['winter'] });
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
  // document, even though the floe is wider than a match that touches a viewport edge: measured on
  // pages with nothing else wide, with the match against each edge, at Beacon Size M and XL, in
  // Full and Lite, on a viewport narrower than the floe, and with the match on the last line.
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
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: 160, height: 800 });
      await setSize('xl');
      await page.evaluate(() => { document.getElementById('moverRow').style.marginLeft = '0px'; });
      await overflowRun('narrow160@xl', 'snowcrest', () => place(() => 40), measured, failures);
      assert.deepStrictEqual(failures, []);
    } finally {
      console.log(measured.join('\n'));
      await setPerf(false);
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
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
