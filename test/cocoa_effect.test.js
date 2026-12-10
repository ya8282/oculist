// Cocoa Steam beacon effect (oculist-3eed.7): the eighth Winter-pack effect. A mug of cocoa slides in
// beside the match and staggered, translucent wisps of steam rise from it, curl, widen and soften.
// It is NOT a travel effect (the mug stays put), so the rule 9 start-point cascade does not apply.
// The overlay is a viewport-sized box at the current scroll offset (document space) with a cutout
// over the match plus an 8px gap, so it never extends the document.
//
// test/winter_cross_effect_qa.test.js already covers, for every Winter effect: rendered no-overlap
// at Beacon Size S/M/L/XL in Full and Lite, the match-rect pixel diff, natural completion and
// determinism. This file covers only what that one does not: the zero-size rect, placement fallback
// at each viewport edge decided from the pre-scroll rect, the three match shapes, the particle cap,
// what Lite drops, cancellation, no scrollable-overflow growth, no Math.random, keyframe offsets and
// the pack-disabled fallback.
//
// The box carries a clip-path cutout over the match, and that cutout hides any overlap from a pixel
// diff and makes the QA test skip geometry for a clipped root. So "no overlap" here is asserted on the
// UNCLIPPED geometry: the bounding box of the mug and of every wisp (transforms applied) must clear
// the glyph box, in Full and Lite, at Beacon Size M, L and XL, at several times through the animation
// including the late frames. The cutout itself is not credited. No filter is used anywhere (rule 6).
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
const WIDE_FULL = 'warm cocoa beside a frosted window';

// #target: an ordinary word. #edgeRight and #edgeLeft are against the viewport edges. #wideTarget
// is a 96px word. #phrase and #wrapped are the other two match shapes (wrapped sits in a 130px
// column). #wideFull is a nowrap phrase that spans nearly the whole viewport, so neither side of it
// has room for the mug.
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
<div style="height:1000px"></div>
<p style="font-size:60px;margin:0 0 0 -20px;white-space:nowrap;"><span id="wideFull" style="letter-spacing:6px">${WIDE_FULL}</span></p>
<div style="height:1000px"></div>
<div style="margin-left:100px;"><span id="tiny11" style="font-size:11px">driftwood</span> <span id="tiny10" style="font-size:10px">hearthside</span></div>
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
  phrase: PHRASE, wrapped: WRAPPED, wideTarget: 'tundra', wideFull: WIDE_FULL, tiny11: 'driftwood', tiny10: 'hearthside',
};

const VIEWPORT = { width: 1200, height: 800 };
const INPUT = '#oc-wrap >> .oc-input';
const GEAR_BTN = '#oc-wrap >> button[title="Options"]';
const SETTINGS_PANEL = '#oc-wrap >> #oc-settings-panel';
const EFFECT_ROW = '#oc-wrap >> [data-oc-key="effect:cocoa"]';

const DUR = 2800;
// Frames: the mug slide, the first wisps, the plume at full height, the late wisps and fragments, the fade.
const SAMPLES = [0, 150, 400, 800, 1200, 1700, 2100, 2500, 2790];
const COCOA = '.oc-beacon-transient.oc-cocoa';
// 13 wisps and 5 fragments in Full, 7 wisps in Lite, plus the mug slide and the box fade.
const FULL_ANIMS = 18 + 2, LITE_ANIMS = 7 + 1;

describe('Cocoa Steam: a mug slides in beside the match and its steam rises, curls and fades', () => {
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

    await setSettings({ effect: 'cocoa', enabledPacks: ['winter'], scrollBehavior: 'instant' });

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
      predicate || (() => (document.querySelector('.oc-beacon-transient.oc-cocoa') ? true : null)),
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

  // The mug's and every wisp's bounding box (transforms applied, unclipped) against the glyph box `m`
  // at the current (seeked) time. Returns the offenders, every box measured, the mug's box and the
  // placement the effect reports.
  function paintReport(m) {
    const box = document.querySelector('.oc-beacon-transient.oc-cocoa');
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    const hits = [];
    const boxes = [];
    box.querySelectorAll('.cocoa-mug, [data-particle]').forEach((el, i) => {
      const r = el.getBoundingClientRect();
      boxes.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      if (r.right > m.left && r.left < m.right && r.bottom > m.top && r.top < m.bottom) {
        hits.push(`${el.getAttribute('class') || 'wisp ' + i} box ${[r.left, r.top, r.right, r.bottom].map((v) => v.toFixed(1))}`);
      }
    });
    const mug = box.querySelector('.cocoa-mug').getBoundingClientRect();
    const bb = box.getBoundingClientRect();
    return {
      hits, boxes, kind: box.getAttribute('data-cocoa'),
      mug: { left: mug.left, top: mug.top, right: mug.right, bottom: mug.bottom },
      box: { left: bb.left, top: bb.top, width: bb.width, height: bb.height },
      vw, vh,
    };
  }

  // Rendered no-overlap at every sampled frame; returns the last report. `region` says where every
  // painted box must sit: 'above' (all bottoms at or over the glyph top), 'below' (all tops at or
  // under the glyph bottom), 'left' / 'right' (the mug wholly on that side of the glyph box).
  async function assertClearsMatch(id, label, expectedKind, region) {
    const m = await measure(id);
    await replayFrozen();
    let report;
    for (const t of SAMPLES) {
      await seek(t);
      report = await page.evaluate(paintReport, m);
      assert.ok(report.boxes.length > 1, `${label}: t=${t} nothing was measured`);
      assert.deepStrictEqual(report.hits.slice(0, 4), [], `${label}: t=${t} a painted box entered the glyph box ${JSON.stringify(m)}`);
      if (region === 'above') assert.ok(report.boxes.every((b) => b.bottom <= m.top), `${label}: t=${t} a painted box is not above the match`);
      if (region === 'below') assert.ok(report.boxes.every((b) => b.top >= m.bottom), `${label}: t=${t} a painted box is not below the match`);
      if (region === 'left') assert.ok(report.mug.right <= m.left, `${label}: t=${t} the mug is not left of the match`);
      if (region === 'right') assert.ok(report.mug.left >= m.right, `${label}: t=${t} the mug is not right of the match`);
    }
    if (expectedKind) assert.strictEqual(report.kind, expectedKind, `${label}: placement`);
    await cancelAndWaitClean();
    return report;
  }

  test('zero-size rect: returns before creating anything', async () => {
    await page.evaluate(() => { document.getElementById('target').style.display = 'none'; });
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient.oc-cocoa').length), 0);
    await page.evaluate(() => { document.getElementById('target').style.display = ''; });
  });

  test('no Math.random, and the first statement is the zero-rect return', () => {
    const src = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
    const start = src.indexOf('function animateCocoa(rect)');
    const end = src.indexOf('  // Companion overlay to drawActiveMatchLabel', start);
    assert.ok(start !== -1 && end > start);
    const body = src.slice(start, end);
    assert.ok(!/Math\.random/.test(body));
    assert.ok(/^function animateCocoa\(rect\) \{\n    if \(!rect \|\| rect\.width === 0 \|\| rect\.height === 0\) return;\n/.test(body));
  });

  test('document space: on a scrolled page the box carries the scroll offset, and no id, def, mask or clip is left in the page', async () => {
    try {
      await useTarget('target', 300);
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert.ok(scroll.y > 0, `sanity check: the page is scrolled, scrollY=${scroll.y}`);
      const info = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient.oc-cocoa');
        return el ? {
          left: el.style.left, top: el.style.top, position: el.style.position, events: el.style.pointerEvents,
          z: el.style.zIndex, cls: el.className, parent: el.parentNode === document.documentElement,
          defs: el.querySelectorAll('[id], defs, mask, clipPath, use').length,
        } : null;
      });
      assert.strictEqual(info.position, 'absolute');
      assert.strictEqual(info.events, 'none');
      assert.strictEqual(info.z, '2147483642');
      assert.ok(/\boc-beacon\b/.test(info.cls) && /\boc-beacon-transient\b/.test(info.cls));
      assert.ok(info.parent);
      assert.strictEqual(info.defs, 0, 'the effect uses no ids, defs, masks, clip paths or use references');
      assert.strictEqual(parseFloat(info.left), scroll.x);
      assert.strictEqual(parseFloat(info.top), scroll.y);
      await cancelAndWaitClean();
      assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient, defs, mask').length), 0);
      await assertClearsMatch('target', 'scrolled page', 'side', 'left');
    } finally {
      await scrollPageTo(page, 0);
    }
  });

  // Placement is decided from the PRE-SCROLL viewport rect while the box is positioned in document
  // space. A match whose document top is far past the viewport height must still go below when it is
  // near the top of the viewport (r.top < 31) and above when the match is wide and has room above.
  // Every scenario is at Beacon Size XL unless it says otherwise, in Full and Lite.
  test('placement fallback at each viewport edge, decided from the pre-scroll rect, with no overlap at Beacon Size XL', async () => {
    const scenarios = [
      { id: 'target', top: 300, kind: 'side', region: 'left', label: 'roomy' },
      { id: 'target', top: 20, kind: 'below', region: 'below', label: 'top edge' },
      { id: 'target', top: 700, kind: 'side', region: 'left', label: 'bottom edge' },
      { id: 'target', top: 775, kind: 'side', region: 'left', label: 'bottom edge, flush', size: 'm' },
      { id: 'edgeLeft', top: 300, kind: 'side', region: 'right', label: 'left edge, mirrored to the right' },
      { id: 'edgeRight', top: 300, kind: 'side', region: 'left', label: 'right edge' },
      { id: 'edgeRight', top: 700, kind: 'side', region: 'left', label: 'bottom-right corner' },
      { id: 'wideTarget', top: 300, kind: 'side', region: 'right', label: 'wide match, mirrored to the right' },
      { id: 'phrase', top: 700, kind: 'side', region: 'left', label: '40-character phrase at the bottom edge' },
      { id: 'wideFull', top: 300, kind: 'above', region: 'above', label: 'full-width match, gutter above' },
      { id: 'wideFull', top: 700, kind: 'above', region: 'above', label: 'full-width match at the bottom edge' },
      { id: 'wideFull', top: 20, kind: 'below', region: 'below', label: 'full-width match at the top edge' },
      { id: 'wideFull', top: 60, kind: 'below', region: 'below', label: 'full-width match, too little room above' },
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
          if (sc.id === 'wideFull') assert.ok(m.left < 40 && m.vw - m.right < 80, `${label}: sanity check, the match spans the viewport ${JSON.stringify(m)}`);
          const r = await assertClearsMatch(sc.id, label, sc.kind, sc.region);
          assert.ok(Math.abs(r.box.top) < 1 && r.box.height === r.vh, `${label}: the box is the viewport, so nothing grows the document`);
          assert.ok(r.mug.top >= -1 && r.mug.bottom <= r.vh + 1 && r.mug.left >= -1 && r.mug.right <= r.vw + 1,
            `${label}: the mug fits the viewport ${JSON.stringify(r.mug)}`);
        }
      }
    } finally {
      await setPerf(false);
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  // A viewport too short for the figure at its full size: it shrinks to the room, still clears the
  // match and never grows the document.
  test('a short viewport: the figure shrinks to the room, nothing overlaps or grows the document', async () => {
    const short = { width: VIEWPORT.width, height: 150 };
    try {
      await setSize('xl');
      await useTarget('target', 300);
      await waitForOverlayResizeSettled(page, evalInContentScript, short);
      for (const [id, top] of [['target', 45], ['target', 85], ['wideFull', 60]]) {
        if (id !== 'target') await useTarget(id, top);
        else await scrollTargetTo(id, top);
        const m = await measure(id);
        const before = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
        assert.ok(Math.abs(m.top - top) < 2, `sanity check: the match sits ${m.top}px from the top of a ${m.vh}px viewport`);
        const r = await assertClearsMatch(id, `short viewport, ${id} at ${top}px`);
        await replayFrozen();
        await seek(1500);
        const after = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
        await cancelAndWaitClean();
        assert.deepStrictEqual(after, before, 'the document does not grow');
        assert.ok(r.mug.top >= -1 && r.mug.bottom <= r.vh + 1, `the mug shrank to the room ${JSON.stringify(r.mug)}`);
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
          for (const id of ['target', 'phrase', 'wrapped', 'wideTarget']) {
            await useTarget(id, 300);
            const m = await measure(id);
            if (id === 'wrapped') assert.ok(m.height > 40, `sanity check: the phrase wraps (height ${m.height})`);
            if (id === 'phrase') assert.ok(m.width > 250, `sanity check: the phrase is wide (${m.width})`);
            await assertClearsMatch(id, `${lite ? 'Lite' : 'Full'} ${size} ${id}`, 'side', id === 'wideTarget' ? 'right' : 'left');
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

  // The small-size fallback: at Beacon Size S the requested size would fall under the 16px bail, so
  // the effect asks for at least 16px and mounts a reduced mug instead of nothing.
  test('Beacon Size S with 11px and 10px match text still mounts a reduced mug that clears the match, in Full and Lite', async () => {
    try {
      await setSize('s');
      for (const lite of [false, true]) {
        await setPerf(lite);
        for (const id of ['tiny11', 'tiny10']) {
          const label = `${lite ? 'Lite' : 'Full'} S ${id}`;
          await useTarget(id, 300);
          const m = await measure(id);
          assert.ok(m.height < 15, `sanity check: the match is small text (height ${m.height})`);
          const r = await assertClearsMatch(id, label, 'side', 'left');
          assert.ok(r.mug.bottom - r.mug.top >= 14, `${label}: the mug is a real figure (16px figure, about 15px of mug) ${JSON.stringify(r.mug)}`);
        }
      }
    } finally {
      await setPerf(false);
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  // Rule 6: no filters, in any mode. Checked on the rendered box (inline and computed styles) and on
  // every animation's keyframes, at several frames.
  test('no element in the box carries a filter, inline, computed or animated, in Full and Lite', async () => {
    await scrollTargetTo('target', 300);
    try {
      for (const lite of [false, true]) {
        await setPerf(lite);
        await replayFrozen();
        for (const t of [0, 800, 1700, 2500]) {
          await seek(t);
          const bad = await page.evaluate(() => {
            const box = document.querySelector('.oc-beacon-transient.oc-cocoa');
            const out = [];
            [box].concat(Array.from(box.querySelectorAll('*'))).forEach((el) => {
              if (el.style.filter || getComputedStyle(el).filter !== 'none') out.push(el.tagName + ' ' + (el.style.filter || getComputedStyle(el).filter));
              if (el.hasAttribute('filter')) out.push(el.tagName + ' filter attribute');
            });
            box.getAnimations({ subtree: true }).forEach((a) => {
              a.effect.getKeyframes().forEach((k) => { if (k.filter !== undefined) out.push('keyframe filter ' + k.filter); });
            });
            return out.slice(0, 4);
          });
          assert.deepStrictEqual(bad, [], `${lite ? 'Lite' : 'Full'} t=${t}`);
        }
        await cancelAndWaitClean();
      }
    } finally {
      await setPerf(false);
      await cancelAndWaitClean();
    }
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
      assert.ok(info.chips > 0 && info.chips <= 8, `Lite particles: ${info.chips}`);
    } finally {
      await setPerf(false);
      await cancelAndWaitClean();
    }
  });

  // What Lite drops: the mug slide, the five outer fragments and the fuller drift. It keeps the
  // seven wisps and the whole-box fade in and out.
  test('Lite Mode, set for real through chrome.storage.sync: no mug slide, no outer fragments, a narrower drift; seven wisps and the box fade remain', async () => {
    await scrollTargetTo('target', 300);
    try {
      const census = () => page.evaluate(() => {
        const box = document.querySelector('.oc-beacon-transient.oc-cocoa');
        const wisps = Array.from(box.querySelectorAll('[data-particle]'));
        const x = (kf) => parseFloat(/translate\(([-\d.]+)px/.exec(kf.transform)[1]);
        const kf = wisps[0].getAnimations()[0].effect.getKeyframes();
        return {
          particles: wisps.length,
          fragments: wisps.filter((w) => w.children.length === 1).length,
          total: box.getAnimations({ subtree: true }).length,
          mugAnims: box.querySelector('.cocoa-mug').getAnimations().length,
          drift: Math.abs(x(kf[kf.length - 2]) - x(kf[0])),
          fade: box.getAnimations().filter((a) => a.effect.target === box)[0].effect.getKeyframes()
            .map((k) => [Number(k.computedOffset.toFixed(4)), Number(k.opacity)]),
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
      assert.deepStrictEqual([full.particles, full.fragments, full.total, full.mugAnims], [18, 5, FULL_ANIMS, 1], 'Full: 13 wisps, 5 fragments, the mug slide and the box fade');
      assert.deepStrictEqual([lite.particles, lite.fragments, lite.total, lite.mugAnims], [7, 0, LITE_ANIMS, 0], 'Lite: seven wisps and the box fade only');
      assert.ok(lite.drift < full.drift, `Lite drifts less than Full (${lite.drift} vs ${full.drift})`);
      assert.deepStrictEqual(full.fade, [[0, 0], [0.0411, 1], [0.8643, 1], [1, 0]], 'Full fades in over 115ms and out from 2420ms');
      assert.deepStrictEqual(lite.fade, [[0, 0], [0.0786, 1], [0.7821, 1], [1, 0]], 'Lite fades in over 220ms and out from 2190ms');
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
        const d = await page.evaluate(() => Array.from(new Set(document.querySelector('.oc-beacon-transient.oc-cocoa').getAnimations({ subtree: true }).map((a) => a.effect.getTiming().duration))));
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
      const el = document.querySelector('.oc-beacon-transient.oc-cocoa');
      if (!el) return null;
      window.__cocoaTestAnims = el.getAnimations({ subtree: true });
      return { n: window.__cocoaTestAnims.length };
    });
    assert.strictEqual(info.n, FULL_ANIMS, 'the box fade, the mug slide and 18 particles animate');
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    const states = await page.evaluate(() => window.__cocoaTestAnims.map((a) => a.playState));
    assert.ok(states.every((s) => s === 'idle'), `every animation must be canceled, got: ${[...new Set(states)].join(', ')}`);
    await page.evaluate(() => { delete window.__cocoaTestAnims; });
  });

  test('every keyframe list ends at offset 1 so the held value never drifts back (WAAPI last-keyframe pitfall)', async () => {
    await scrollTargetTo('target', 200);
    for (const lite of [false, true]) {
      await setPerf(lite);
      await replayFrozen();
      const bad = await page.evaluate(() => {
        const out = [];
        document.querySelector('.oc-beacon-transient.oc-cocoa').getAnimations({ subtree: true }).forEach((a) => {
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

  test('a new search mid-animation leaves no stale mug behind', async () => {
    await scrollTargetTo('target', 200);
    await replay();
    await page.evaluate(() => { window.__firstCocoa = document.querySelector('.oc-beacon-transient.oc-cocoa'); });
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type('frostline', { delay: 30 });
    await waitForMatchCount(page);
    await page.waitForFunction(() => window.__firstCocoa && !window.__firstCocoa.isConnected, null, { timeout: POLL_TIMEOUT });
    await page.evaluate(() => { delete window.__firstCocoa; });
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient.oc-cocoa').length <= 1, null, { timeout: POLL_TIMEOUT });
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
      assert.strictEqual(keys.indexOf('cocoa'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 0, 'absent from the picker while its pack is disabled');
      await closeSettings();

      await setSettings({ enabledPacks: ['winter'] });
      keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.notStrictEqual(keys.indexOf('cocoa'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 1, 'present in the picker once its pack is enabled');
      await closeSettings();

      await setSettings({ effect: 'cocoa', enabledPacks: [] });
      const stored = await evalInContentScript(
        "new Promise(function (r) { chrome.storage.sync.get('oc-settings', function (d) { r(d['oc-settings'].effect); }); })"
      );
      assert.strictEqual(stored, 'cocoa', 'stored selection must not be rewritten when the pack is disabled');

      let info = await replay(() => (document.querySelector('.oc-beacon-transient') ? {
        mounted: !!document.querySelector('.oc-beacon-transient.oc-cocoa'),
      } : null));
      assert.strictEqual(info.mounted, false, 'while the pack is disabled, the runtime fallback must not render the mug');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });

      await setSettings({ enabledPacks: ['winter'] });
      info = await replay(() => (document.querySelector('.oc-beacon-transient.oc-cocoa') ? { mounted: true } : null));
      assert.strictEqual(info.mounted, true, 'the stored selection must be restored on re-enable');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    } finally {
      await setSettings({ enabledPacks: ['__oc_cocoa_test_reset__'] });
      await setSettings({ effect: 'cocoa', enabledPacks: ['winter'] });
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
  // document, with the match against each edge: measured on
  // pages with nothing else wide, with the match against each edge, at Beacon Size M and XL, in
  // Full and Lite, on a viewport narrower than the figure, and with the match on the last line.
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
