// Sled Run beacon effect (oculist-3eed.13): the fourth Winter-pack effect, and a TRAVEL effect.
// A kid on a sled rides down a short snow hill (or a flat run-up when there is no room), skids
// to a stop beside the match in a spray of snow, then waves. The overlay is a viewport-sized box
// placed at the current scroll offset (document space, never extending scrollable overflow).
//
// test/winter_cross_effect_qa.test.js already covers, for every Winter effect: rendered no-overlap
// at Beacon Size S/M/L/XL in Full and Lite, the match-rect pixel diff, natural completion and
// determinism. This file covers only what that one does not: the zero-size rect, the start-point
// cascade (rule 9), placement fallback at each viewport edge decided from the pre-scroll rect (with
// a rendered no-overlap check at Beacon Size XL), the three match shapes, the particle cap, what
// Lite drops, cancellation, no scrollable-overflow growth, no Math.random, keyframe offsets, and
// the pack-disabled fallback.
//
// Modeled on test/skijump_effect.test.js.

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

// #target: an ordinary word. #topTarget sits in the first viewport. #edgeRight and #edgeLeft are
// against the viewport edges. #wideTarget is a 96px word. #phrase and #wrapped are the other two
// match shapes (wrapped sits in a 130px column).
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
<div style="margin-left:960px;white-space:nowrap;"><span id="midRight">permafrost</span></div>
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
  phrase: PHRASE, wrapped: WRAPPED, wideTarget: 'tundra', midRight: 'permafrost',
};

const VIEWPORT = { width: 1200, height: 800 };
const INPUT = '#oc-wrap >> .oc-input';
const GEAR_BTN = '#oc-wrap >> button[title="Options"]';
const SETTINGS_PANEL = '#oc-wrap >> #oc-settings-panel';
const EFFECT_ROW = '#oc-wrap >> [data-oc-key="effect:sled"]';

const DUR = 2400;
const SIZES = [['m', 1], ['l', 1.5], ['xl', 2.25]];
const SLED = '.oc-beacon-transient.oc-sled';
// Every frame time sampled by the protected-rect tests: every `step`, plus every 25ms through
// the ramp and launch (0..950ms) where the figure is closest to the match.
function sampleTimes(step) {
  const set = new Set();
  for (let t = 0; t <= DUR; t += step) set.add(t);
  for (let t = 0; t <= 950; t += 25) set.add(t);
  return Array.from(set).sort((x, y) => x - y);
}

describe('Sled Run: a kid on a sled rides down beside the match, skids to a stop and waves', () => {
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

    await setSettings({ effect: 'sled', enabledPacks: ['winter'], scrollBehavior: 'instant' });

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

  async function cancelAndWaitClean() {
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
  }

  async function replay(predicate, arg) {
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.keyboard.press('Enter');
    const handle = await page.waitForFunction(
      predicate || (() => (document.querySelector('.oc-beacon-transient.oc-sled') ? true : null)),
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
  // Rendered state at the current (seeked) time. variant: 'hill' (a hill is drawn), 'flat' (no
  // hill, beside the match) or 'lane' (the figure sits wholly above or below the match).
  function state() {
    return page.evaluate(() => {
      const box = document.querySelector('.oc-beacon-transient.oc-sled');
      const a = box.querySelector('.sled-carrier').getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const bar = document.getElementById('oc-wrap').getBoundingClientRect();
      return {
        left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: a.width, height: a.height, cx: (a.left + a.right) / 2,
        box: { left: b.left, top: b.top, width: b.width, height: b.height },
        hill: !!box.querySelector('.sled-hill'), barCx: (bar.left + bar.right) / 2,
        vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight,
      };
    });
  }

  function variantOf(s, m) {
    if (s.hill) return 'hill';
    return s.bottom <= m.top + 1 || s.top >= m.bottom - 1 ? 'lane' : 'flat';
  }

  // Rendered paint entering the glyph box `m` at the current (seeked) time: the dense outline of
  // every visible path through getScreenCTM() (every CSS transform above it, padded by half its
  // stroke), and the bounding box of every visible hill group.
  function paintHits(m) {
    const hits = [];
    let shapes = 0;
    const inside = (x, y, pad) => x > m.left - pad && x < m.right + pad && y > m.top - pad && y < m.bottom + pad;
    const visible = (el, root) => {
      let o = 1;
      for (let n = el; n && n !== root.parentNode; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
      return o > 0;
    };
    document.querySelectorAll('.oc-beacon-transient.oc-sled').forEach((root) => {
      root.querySelectorAll('path').forEach((el) => {
        if (!visible(el, root)) return;
        shapes++;
        const mat = el.getScreenCTM(), len = el.getTotalLength();
        const pad = (parseFloat(el.getAttribute('stroke-width')) || 0) / 2;
        for (let k = 0; k <= 80; k++) {
          const pt = el.getPointAtLength(len * k / 80);
          const q = new DOMPoint(pt.x, pt.y).matrixTransform(mat);
          if (inside(q.x, q.y, pad)) { hits.push('<path> at ' + q.x.toFixed(1) + ',' + q.y.toFixed(1)); break; }
        }
      });
    });
    return { hits, shapes };
  }

  // Samples the whole effect against the glyph box of `id` at the current Beacon Size.
  async function assertProtected(id, label, step) {
    await replayFrozen();
    const m = await measure(id);
    const hits = [];
    for (const t of sampleTimes(step)) {
      await seek(t);
      const res = await page.evaluate(paintHits, m);
      if (t >= 200 && t < 2300) assert.ok(res.shapes > 0, `${label}: the effect painted shapes at t=${t}`);
      res.hits.forEach((h) => hits.push(`t=${t} ${h}`));
    }
    assert.deepStrictEqual(hits.slice(0, 12), [], `${label}: effect paint entered the glyph box ${JSON.stringify(m)}`);
    await seek(2000);
    const variant = variantOf(await state(), m);
    await cancelAndWaitClean();
    return variant;
  }


  // Rendered state at the current (seeked) time. variant: 'hill' (a hill is drawn), 'flat' (no
  // hill, beside the match) or 'lane' (the figure sits wholly above or below the match).
  function state() {
    return page.evaluate(() => {
      const box = document.querySelector('.oc-beacon-transient.oc-sled');
      const a = box.querySelector('.sled-carrier').getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const bar = document.getElementById('oc-wrap').getBoundingClientRect();
      return {
        left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: a.width, height: a.height, cx: (a.left + a.right) / 2,
        box: { left: b.left, top: b.top, width: b.width, height: b.height },
        hill: !!box.querySelector('.sled-hill'), barCx: (bar.left + bar.right) / 2,
        vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight,
      };
    });
  }

  function variantOf(s, m) {
    if (s.hill) return 'hill';
    return s.bottom <= m.top + 1 || s.top >= m.bottom - 1 ? 'lane' : 'flat';
  }

  // Rendered paint entering the glyph box `m` at the current (seeked) time: the dense outline of
  // every visible path through getScreenCTM() (every CSS transform above it, padded by half its
  // stroke), and the bounding box of every visible hill group.
  function paintHits(m) {
    const hits = [];
    let shapes = 0;
    const inside = (x, y, pad) => x > m.left - pad && x < m.right + pad && y > m.top - pad && y < m.bottom + pad;
    const visible = (el, root) => {
      let o = 1;
      for (let n = el; n && n !== root.parentNode; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
      return o > 0;
    };
    document.querySelectorAll('.oc-beacon-transient.oc-sled').forEach((root) => {
      root.querySelectorAll('path').forEach((el) => {
        if (!visible(el, root)) return;
        shapes++;
        const mat = el.getScreenCTM(), len = el.getTotalLength();
        const pad = (parseFloat(el.getAttribute('stroke-width')) || 0) / 2;
        for (let k = 0; k <= 80; k++) {
          const pt = el.getPointAtLength(len * k / 80);
          const q = new DOMPoint(pt.x, pt.y).matrixTransform(mat);
          if (inside(q.x, q.y, pad)) { hits.push('<path> at ' + q.x.toFixed(1) + ',' + q.y.toFixed(1)); break; }
        }
      });
    });
    return { hits, shapes };
  }

  // Samples the whole effect against the glyph box of `id` at the current Beacon Size.
  async function assertProtected(id, label, step) {
    await replayFrozen();
    const m = await measure(id);
    const hits = [];
    for (const t of sampleTimes(step)) {
      await seek(t);
      const res = await page.evaluate(paintHits, m);
      if (t >= 200 && t < 2300) assert.ok(res.shapes > 0, `${label}: the effect painted shapes at t=${t}`);
      res.hits.forEach((h) => hits.push(`t=${t} ${h}`));
    }
    assert.deepStrictEqual(hits.slice(0, 12), [], `${label}: effect paint entered the glyph box ${JSON.stringify(m)}`);
    await seek(2000);
    const variant = variantOf(await state(), m);
    await cancelAndWaitClean();
    return variant;
  }


  test('zero-size rect: returns before creating anything', async () => {
    await page.evaluate(() => { document.getElementById('target').style.display = 'none'; });
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient.oc-sled').length), 0);
    await page.evaluate(() => { document.getElementById('target').style.display = ''; });
  });

  test('no Math.random, and the first statement is the zero-rect return', () => {
    const src = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
    const start = src.indexOf('function animateSled(rect)');
    const end = src.indexOf('  // Companion overlay to drawActiveMatchLabel', start);
    assert.ok(start !== -1 && end > start);
    const body = src.slice(start, end);
    assert.ok(!/Math\.random/.test(body));
    assert.ok(/^function animateSled\(rect\) \{\n    if \(!rect \|\| rect\.width === 0 \|\| rect\.height === 0\) return;\n/.test(body));
  });

  // Rule 9. Nothing in this file has moved the mouse yet, so lastMouseX/lastMouseY are null and
  // the cascade falls back to the find bar centre. The dir is read from the rendered figure at
  // rest: it stops on the start point's side of the match.
  test('no cursor (keyboard-driven find): the sled comes from the find bar side, whichever side of the bar the match is on', async () => {
    const seen = [];
    for (const id of ['target', 'midRight']) {
      await useTarget(id, 300);
      const m = await measure(id);
      await replayFrozen();
      await seek(2000);
      const s = await state();
      const matchCx = (m.left + m.right) / 2;
      assert.ok(s.hill, `${id}: a hill is drawn when there is room`);
      assert.strictEqual(Math.sign(s.cx - matchCx), Math.sign(s.barCx - matchCx), `${id}: the sled stops on the find bar's side (bar ${s.barCx.toFixed(0)}, match ${matchCx.toFixed(0)})`);
      seen.push(Math.sign(s.cx - matchCx));
      await cancelAndWaitClean();
    }
    assert.deepStrictEqual(seen.slice().sort(), [-1, 1], 'the two matches lie on opposite sides of the find bar, so the sled stops on opposite sides');
    await useTarget('target', 200);
  });

  test('with a cursor: the cursor, not the find bar, decides the side; with no room on that side the hill mirrors', async () => {
    await scrollTargetTo('target', 300);
    const side = async (id, x) => {
      await page.mouse.move(x, 400);
      const m = await measure(id);
      await replayFrozen();
      await seek(2000);
      const s = await state();
      await cancelAndWaitClean();
      return { s, dir: Math.sign(s.cx - (m.left + m.right) / 2) };
    };
    assert.strictEqual((await side('target', 30)).dir, -1, 'a cursor at the left edge: the sled stops left of the match');
    assert.strictEqual((await side('target', 1170)).dir, 1, 'a cursor at the right edge: the sled stops right of the match');
    // The cursor is at the left edge, but edgeLeft has no room on its left: the hill mirrors.
    await setSize('xl');
    await useTarget('edgeLeft', 300);
    const mirrored = await side('edgeLeft', 10);
    assert.strictEqual(mirrored.dir, 1, 'no room on the cursor side: the hill mirrors to the other side');
    assert.ok(mirrored.s.hill, 'the mirrored placement still draws a hill');
    await setSize('m');
    await useTarget('target', 200);
  });

  test('document space: on a scrolled page the box carries the scroll offset and its figure rests on the match baseline', async () => {
    try {
      await scrollTargetTo('target', 300);
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert.ok(scroll.y > 0, `sanity check: the page is scrolled, scrollY=${scroll.y}`);
      const m = await measure('target');
      const info = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient.oc-sled');
        return el ? { left: el.style.left, top: el.style.top, position: el.style.position, events: el.style.pointerEvents, z: el.style.zIndex, cls: el.className, parent: el.parentNode === document.documentElement } : null;
      });
      assert.strictEqual(info.position, 'absolute');
      assert.strictEqual(info.events, 'none');
      assert.strictEqual(info.z, '2147483642');
      assert.ok(/\boc-beacon\b/.test(info.cls) && /\boc-beacon-transient\b/.test(info.cls));
      assert.ok(info.parent);
      assert.strictEqual(parseFloat(info.left), scroll.x);
      assert.strictEqual(parseFloat(info.top), scroll.y);
      await replayFrozen();
      await seek(2000);
      const s = await state();
      assert.ok(Math.abs(s.box.top) < 1 && Math.abs(s.box.left) < 1, 'the box sits on the visible viewport');
      assert.ok(Math.abs(s.bottom - m.bottom) <= 12, `the sled rests on the match baseline: ${s.bottom} vs ${m.bottom}`);
      await cancelAndWaitClean();
    } finally {
      await scrollPageTo(page, 0);
    }
  });

  // Placement is decided from the PRE-SCROLL viewport rect while the box is positioned in document
  // space. A decision made from document coordinates would see room that is not on screen. Each
  // scenario is a different fallback, found by rendering: hill, flat run-up, and a lane above or below.
  test('placement fallback at each viewport edge, decided from the pre-scroll rect, with no overlap at Beacon Size XL', async () => {
    const seen = new Set();
    const scenarios = [
      { id: 'target', top: 20, label: 'top edge' },
      { id: 'target', top: 740, label: 'bottom edge' },
      { id: 'edgeLeft', top: 300, label: 'left edge' },
      { id: 'edgeRight', top: 300, label: 'right edge' },
      { id: 'wideTarget', top: 90, label: 'wide match, no room for a hill' },
      { id: 'wideTarget', top: 90, viewport: { width: 420, height: 800 }, label: 'narrow viewport, lane below' },
      { id: 'wideTarget', top: 144, viewport: { width: 300, height: 400 }, label: 'short narrow viewport, lane above', size: 'm' },
    ];
    try {
      for (const sc of scenarios) {
        await waitForOverlayResizeSettled(page, evalInContentScript, sc.viewport || VIEWPORT);
        await setSize(sc.size || 'xl');
        await useTarget(sc.id, sc.top);
        assert.ok((await page.evaluate(() => window.scrollY)) > 0, `${sc.label}: sanity check, scrolled page`);
        const variant = await assertProtected(sc.id, sc.label, 200);
        seen.add(variant);
        await replayFrozen();
        const m = await measure(sc.id);
        await seek(2000);
        const s = await state();
        assert.ok(s.top >= -2 && s.bottom <= s.vh + 2 && s.left >= -2 && s.right <= s.vw + 2, `${sc.label}: the figure rests inside the viewport (${JSON.stringify([s.left, s.top, s.right, s.bottom])})`);
        assert.ok(Math.abs(s.box.top) < 1 && s.box.height === s.vh, `${sc.label}: the box is the viewport, so nothing grows the document`);
        if (variant === 'lane') assert.ok(Math.min(Math.abs(s.top - m.bottom), Math.abs(s.bottom - m.top)) < 40, `${sc.label}: the lane figure sits against the match`);
        await cancelAndWaitClean();
      }
      assert.deepStrictEqual(Array.from(seen).sort(), ['flat', 'hill', 'lane'], 'the scenarios exercised every placement fallback');
    } finally {
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await scrollPageTo(page, 0);
    }
  });

  test('match shapes: a short word, a 40-character phrase and a phrase wrapped across two lines each mount and clear the glyph box', async () => {
    for (const id of ['target', 'phrase', 'wrapped']) {
      await useTarget(id, 250);
      const m = await measure(id);
      if (id === 'wrapped') assert.ok(m.height > 40, `sanity check: the phrase wraps (height ${m.height})`);
      if (id === 'phrase') assert.ok(m.width > 250, `sanity check: the phrase is wide (${m.width})`);
      await assertProtected(id, id, 400);
    }
    await useTarget('target', 200);
  });

  test('particle cap: at most 24 transient nodes count as particles in Full and 8 in Lite', async () => {
    await scrollTargetTo('target', 200);
    try {
      await replayFrozen();
      let info = await page.evaluate(() => ({ chips: document.querySelectorAll('.oc-beacon-transient [data-particle]').length, transient: document.querySelectorAll('.oc-beacon-transient').length }));
      assert.ok(info.chips > 0 && info.chips <= 24, `Full particles: ${info.chips}`);
      assert.strictEqual(info.transient, 1, 'one transient wrapper, not one per particle');
      await setSettings({ performanceMode: true });
      await replayFrozen();
      info = await page.evaluate(() => ({ chips: document.querySelectorAll('.oc-beacon-transient [data-particle]').length }));
      assert.ok(info.chips > 0 && info.chips <= 8, `Lite particles: ${info.chips}`);
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('Lite Mode, set for real through chrome.storage.sync: no hill, no runner turn, no scarf follow-through, four chunks and a shorter wave, still a kid on a sled that waves', async () => {
    await scrollTargetTo('target', 300);
    try {
      const census = () => page.evaluate(() => {
        const box = document.querySelector('.oc-beacon-transient.oc-sled');
        const n = (sel) => box.querySelector(sel).getAnimations().length;
        return {
          hill: box.querySelectorAll('.sled-hill').length, chunks: box.querySelectorAll('[data-particle]').length,
          carrier: n('.sled-carrier'), turn: n('.sled-turn'), scarf: n('.sled-scarf'), pitch: n('.sled-pitch'),
          waveKeys: box.querySelector('.sled-wave').getAnimations()[0].effect.getKeyframes().length,
          rider: box.querySelector('.sled-carrier').getBoundingClientRect().width,
        };
      });
      await replayFrozen();
      await seek(300);
      const full = await census();
      await cancelAndWaitClean();
      await setSettings({ performanceMode: true });
      await replayFrozen();
      await seek(300);
      const lite = await census();
      await cancelAndWaitClean();
      assert.strictEqual(full.hill, 1);
      assert.deepStrictEqual([full.chunks, full.carrier, full.turn, full.scarf], [10, 1, 1, 1]);
      assert.deepStrictEqual([lite.hill, lite.chunks, lite.carrier, lite.turn, lite.scarf], [0, 4, 0, 0, 0], 'Lite drops the hill, six chunks, the approach, the runner turn and the scarf');
      assert.ok(lite.waveKeys < full.waveKeys, `Lite drops one wave (${lite.waveKeys} vs ${full.waveKeys} keyframes)`);
      assert.ok(lite.pitch === 1 && lite.rider > 20, 'Lite keeps the kid on the sled, resting at the stop, with the settle and the wave');
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('Animation Speed, set for real through chrome.storage.sync: every WAAPI duration scales', async () => {
    await scrollTargetTo('target', 200);
    try {
      const durations = async () => {
        await replayFrozen();
        const d = await page.evaluate(() => Array.from(new Set(document.querySelector('.oc-beacon-transient.oc-sled').getAnimations({ subtree: true }).map((a) => a.effect.getTiming().duration))));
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
      const el = document.querySelector('.oc-beacon-transient.oc-sled');
      if (!el) return null;
      window.__sledTestAnims = el.getAnimations({ subtree: true });
      return { n: window.__sledTestAnims.length };
    });
    assert.strictEqual(info.n, 18, 'the box, carrier, turn, runner, pitch, scarf, wave, spray and ten chunks animate');
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    const states = await page.evaluate(() => window.__sledTestAnims.map((a) => a.playState));
    assert.ok(states.every((s) => s === 'idle'), `every animation must be canceled, got: ${[...new Set(states)].join(', ')}`);
    await page.evaluate(() => { delete window.__sledTestAnims; });
  });

  test('every keyframe list ends at offset 1 so the held value never drifts back (WAAPI last-keyframe pitfall)', async () => {
    await scrollTargetTo('target', 200);
    for (const lite of [false, true]) {
      if (lite) await setSettings({ performanceMode: true });
      await replayFrozen();
      const bad = await page.evaluate(() => {
        const out = [];
        document.querySelector('.oc-beacon-transient.oc-sled').getAnimations({ subtree: true }).forEach((a) => {
          const kf = a.effect.getKeyframes();
          const last = kf[kf.length - 1];
          if (last.computedOffset !== 1) out.push(last.computedOffset);
        });
        return out;
      });
      assert.deepStrictEqual(bad, [], lite ? 'Lite' : 'Full');
      await cancelAndWaitClean();
    }
    await setSettings({ performanceMode: false });
  });

  test('a new search mid-animation leaves no stale sled behind', async () => {
    await scrollTargetTo('target', 200);
    await replay();
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type('frostline', { delay: 30 });
    await waitForMatchCount(page);
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient.oc-sled').length <= 1, null, { timeout: POLL_TIMEOUT });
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
      assert.strictEqual(keys.indexOf('sled'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 0, 'absent from the picker while its pack is disabled');
      await closeSettings();

      await setSettings({ enabledPacks: ['winter'] });
      keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.notStrictEqual(keys.indexOf('sled'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 1, 'present in the picker once its pack is enabled');
      await closeSettings();

      await setSettings({ effect: 'sled', enabledPacks: [] });
      const stored = await evalInContentScript(
        "new Promise(function (r) { chrome.storage.sync.get('oc-settings', function (d) { r(d['oc-settings'].effect); }); })"
      );
      assert.strictEqual(stored, 'sled', 'stored selection must not be rewritten when the pack is disabled');

      let info = await replay(() => (document.querySelector('.oc-beacon-transient') ? {
        mounted: !!document.querySelector('.oc-beacon-transient.oc-sled'),
      } : null));
      assert.strictEqual(info.mounted, false, 'while the pack is disabled, the runtime fallback must not render the skier');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });

      await setSettings({ enabledPacks: ['winter'] });
      info = await replay(() => (document.querySelector('.oc-beacon-transient.oc-sled') ? { mounted: true } : null));
      assert.strictEqual(info.mounted, true, 'the stored selection must be restored on re-enable');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    } finally {
      await setSettings({ enabledPacks: ['__oc_sled_test_reset__'] });
      await setSettings({ effect: 'sled', enabledPacks: ['winter'] });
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
  // document: measured on pages with nothing else wide, with the match against each edge, with
  // and without a cursor, at Beacon Size M and XL, and with the match on the last line.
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
    for (const t of sampleTimes(100)) {
      await seek(t);
      const cur = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
      maxW = Math.max(maxW, cur.w); maxH = Math.max(maxH, cur.h);
    }
    const variant = (await state()).hill ? 'hill' : 'no-hill';
    await cancelAndWaitClean();
    measured.push(`${label}: ${variant}, baseline ${base.w}x${base.h}, max ${maxW}x${maxH}`);
    if (maxW > base.w || maxH > base.h) failures.push(`${label}: scrollable overflow grew from ${base.w}x${base.h} to ${maxW}x${maxH}`);
  }

  test('scrollable overflow: scrollWidth/scrollHeight never exceed their pre-effect baseline in any sampled frame, with the match against each edge, with and without a cursor, at M and XL', async () => {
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
      for (const mode of ['none', 'cursor-left', 'cursor-right']) {
        if (mode === 'cursor-left') await page.mouse.move(20, 300);
        if (mode === 'cursor-right') await page.mouse.move(VIEWPORT.width - 20, 300);
        for (const size of ['m', 'xl']) {
          await setSize(size);
          for (const [name, fn] of positions) {
            await page.evaluate(() => { document.getElementById('moverRow').style.marginLeft = '0px'; });
            await overflowRun(`${mode}/${name}@${size}`, 'snowcrest', () => place(fn), measured, failures);
          }
        }
      }
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: 160, height: 800 });
      await setSize('xl');
      for (const x of [10, 150]) {
        await page.mouse.move(x, 300);
        await page.evaluate(() => { document.getElementById('moverRow').style.marginLeft = '0px'; });
        await overflowRun(`narrow160@xl cursor ${x}`, 'snowcrest', () => place(() => 40), measured, failures);
      }
      assert.deepStrictEqual(failures, []);
    } finally {
      console.log(measured.join('\n'));
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
    }
  });

  test('scrollable overflow at the bottom of the document: with the match on the last line, scrollHeight never exceeds its baseline at M and XL', async () => {
    await loadPage('tail');
    const measured = [], failures = [];
    try {
      for (const mode of ['none', 'cursor-right']) {
        if (mode === 'cursor-right') await page.mouse.move(VIEWPORT.width - 20, 300);
        for (const size of ['m', 'xl']) {
          await setSize(size);
          for (const [name, ml] of [['left', 0], ['right', 1130]]) {
            await page.evaluate((v) => { document.getElementById('lastRow').style.marginLeft = v + 'px'; }, ml);
            await overflowRun(`tail ${mode}/${name}@${size}`, 'snowcrest', () => scrollPageTo(page, 100000), measured, failures);
          }
        }
      }
      assert.deepStrictEqual(failures, []);
    } finally {
      console.log(measured.join('\n'));
      await setSize('m');
    }
  });
});
