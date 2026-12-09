// Penguin Slide beacon effect (oculist-3eed.11): the second Winter-pack effect, and a TRAVEL
// effect. A penguin belly-slides in along the text line, plants its feet to brake under the
// match centre, stands and looks at it.
//
// Beats carrying a real risk, tested directly rather than just documented:
//
// 1. START-POINT CASCADE (promotion contract rule 9): cursor, else the find bar centre, else the
//    viewport centre. Find-in-page is keyboard-driven, so the no-cursor branch is the common
//    case and is tested first, on a page that has never seen a mouse move.
// 2. PROTECTED RECT (rule 10), by RENDERING at Beacon Size M, L and XL: getBoundingClientRect of
//    the mounted wrapper and every shape outline (through getScreenCTM) at sampled frames never
//    meets the match's glyph box, and the match rect shows zero painted-pixel delta, sampled
//    every 25ms through the fast approach and brake keyframes.
// 3. DOCUMENT SPACE (rule 2): inline left/top carry the scroll offset, while the below/above
//    decision is made from the PRE-SCROLL viewport rect.
// 4. SCROLLABLE OVERFLOW: transforms count toward it, so documentElement.scrollWidth and
//    scrollHeight never exceed their baseline in any sampled frame (oculist-mjv1), including with
//    the match on the document's last line.
// 5. Lite Mode, toggled for real, drops the approach, the brake transition and the two shavings.
//
// Modeled on test/snowman_effect.test.js, test/mummyunwrap_effect.test.js and
// test/trail_effect.test.js.

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { scrollPageTo, POLL_TIMEOUT, waitForCondition, waitForOverlayResizeSettled } = require('./helpers/wait');
const { collectAnimationTimings } = require('./helpers/waapi_timings');

const EXTENSION = path.resolve(__dirname, '../extension');

const PHRASE = 'icefloes drift slowly past three seals..';
const WRAPPED = 'glaciers calve beside rinks';

// #target: an ordinary word (below placement). #topTarget sits in the first viewport. #edgeRight
// and #edgeLeft are against the viewport edges (the stop clamps at XL, and at M for the left).
// #wideTarget is a 96px word. #phrase and #wrapped are the other two match shapes (wrapped sits
// in a 130px column).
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
const CAT_EFFECT_ROW = '#oc-wrap >> [data-oc-key="effect:penguin"]';

const DUR = 2400;
const SIZES = [['m', 1], ['l', 1.5], ['xl', 2.25]];
const PENGUIN = '.oc-beacon-transient[data-penguin]';
// Every frame time sampled by the protected-rect tests: every `step`, plus every 25ms through
// the fast approach (0..125ms) and brake (430..620ms) keyframes, and the pose changes after.
function sampleTimes(step) {
  const set = new Set();
  for (let t = 0; t <= DUR; t += step) set.add(t);
  for (let t = 0; t <= 950; t += 25) set.add(t);
  return Array.from(set).sort((x, y) => x - y);
}

describe('Penguin Slide: a penguin slides in from the start point and brakes under the match', () => {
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

    await setSettings({ effect: 'penguin', enabledPacks: ['winter'], scrollBehavior: 'instant' });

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
      predicate || (() => (document.querySelector('.oc-beacon-transient[data-penguin]') ? true : null)),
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

  // Every place the effect's rendered paint enters the glyph box `m` at the current (seeked)
  // time: the wrapper box (never rotated, so its own rect is exact) plus every visible shape's
  // outline, sampled densely through getScreenCTM() (which includes every CSS transform above
  // it) and padded by half its stroke.
  function paintHits(m) {
    const hits = [];
    let shapes = 0;
    const inside = (x, y, pad) => x > m.left - pad && x < m.right + pad && y > m.top - pad && y < m.bottom + pad;
    document.querySelectorAll('.oc-beacon-transient[data-penguin]').forEach((root) => {
      const wr = root.getBoundingClientRect();
      if (wr.left < m.right && wr.right > m.left && wr.top < m.bottom && wr.bottom > m.top) hits.push('wrapper box');
      root.querySelectorAll('path, circle').forEach((el) => {
        let o = 1;
        for (let n = el; n && n !== root.parentNode; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
        if (!(o > 0)) return;
        shapes++;
        const mat = el.getScreenCTM(), len = el.getTotalLength();
        const pad = (parseFloat(el.getAttribute('stroke-width')) || 0) / 2;
        for (let k = 0; k <= 80; k++) {
          const pt = el.getPointAtLength(len * k / 80);
          const q = new DOMPoint(pt.x, pt.y).matrixTransform(mat);
          if (inside(q.x, q.y, pad)) { hits.push('<' + el.tagName + ' ' + (el.getAttribute('class') || '') + '> at ' + q.x.toFixed(1) + ',' + q.y.toFixed(1)); break; }
        }
      });
    });
    return { hits, shapes };
  }

  // The wrapper's rendered box and the find bar's, at the current (seeked) time.
  function geom() {
    return page.evaluate(() => {
      const el = document.querySelector('.oc-beacon-transient[data-penguin]');
      const r = el.getBoundingClientRect();
      const bar = document.getElementById('oc-wrap').getBoundingClientRect();
      return {
        left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, cx: (r.left + r.right) / 2,
        place: el.getAttribute('data-penguin'), dir: Number(el.getAttribute('data-penguin-dir')),
        mirrored: !!el.querySelector('svg > g[transform]'), barCx: (bar.left + bar.right) / 2, vw: window.innerWidth, vh: window.innerHeight,
      };
    });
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
    const place = await page.evaluate(() => document.querySelector('.oc-beacon-transient[data-penguin]').getAttribute('data-penguin'));
    await cancelAndWaitClean();
    return place;
  }

  test('document-space correctness: on a scrolled page, the wrapper\'s inline left/top carry the scroll offset', async () => {
    try {
      await scrollTargetTo('target', 300);
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert.ok(scroll.y > 0, `sanity check: page must actually be scrolled, got scrollY=${scroll.y}`);
      const m = await measure('target');
      const info = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient[data-penguin]');
        if (!el) return null;
        return {
          left: el.style.left, top: el.style.top, width: el.style.width, position: el.style.position,
          events: el.style.pointerEvents, z: el.style.zIndex, cls: el.className, place: el.getAttribute('data-penguin'),
          parent: el.parentNode === document.documentElement,
        };
      });
      assert.strictEqual(info.position, 'absolute');
      assert.strictEqual(info.events, 'none');
      assert.strictEqual(info.z, '2147483642');
      assert.ok(/\boc-beacon\b/.test(info.cls) && /\boc-beacon-transient\b/.test(info.cls));
      assert.ok(info.parent, 'mounted on document.documentElement');
      assert.strictEqual(info.place, 'below');
      // Stop point = the match centre: left + 74/144 of the width.
      const stopX = parseFloat(info.left) + parseFloat(info.width) * 74 / 144;
      assert.ok(Math.abs(stopX - ((m.left + m.right) / 2 + scroll.x)) <= 2, `style.left (${info.left}) must include scrollX`);
      assert.ok(Math.abs(parseFloat(info.top) - (m.bottom + 8 + scroll.y)) <= 2, `style.top (${info.top}) must include scrollY -- expected ~${m.bottom + 8 + scroll.y}`);
      await cancelAndWaitClean();
    } finally {
      await scrollPageTo(page, 0);
    }
  });

  test('starting from a genuinely unscrolled page (match inside the first viewport), Enter plays the effect at scrollY=0', async () => {
    try {
      await scrollPageTo(page, 0);
      await switchToTarget('topTarget')();
      assert.strictEqual(await page.evaluate(() => window.scrollY), 0, 'sanity check: the match is in the first viewport, so finding it does not scroll');
      const m = await measure('topTarget');
      const info = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient[data-penguin]');
        return el ? { left: el.style.left, top: el.style.top, width: el.style.width, scrollY: window.scrollY, place: el.getAttribute('data-penguin') } : null;
      });
      assert.strictEqual(info.scrollY, 0, 'the effect fired with scrollY=0');
      assert.strictEqual(info.place, 'below');
      assert.ok(Math.abs(parseFloat(info.left) + parseFloat(info.width) * 74 / 144 - (m.left + m.right) / 2) <= 2);
      assert.ok(Math.abs(parseFloat(info.top) - (m.bottom + 8)) <= 2);
      await cancelAndWaitClean();
    } finally {
      await switchToTarget('target')();
      await scrollTargetTo('target', 200);
    }
  });

  // Rule 9. Nothing in this file has moved the mouse yet, so lastMouseX/lastMouseY are null
  // and the cascade falls back to the find bar centre. Two matches on either side of the bar
  // must slide in from opposite sides; the rendered entrance (t=0) is compared with the planted
  // stop (t=1500) rather than recomputing the cascade.
  test('no cursor (keyboard-driven find): the slide enters from the find bar side, mirrored when it comes from the right', async () => {
    const seen = [];
    for (const id of ['edgeLeft', 'edgeRight']) {
      await useTarget(id, 300);
      await replayFrozen();
      await seek(0);
      const start = await geom();
      await seek(1500);
      const stop = await geom();
      const stopX = stop.left + stop.width * 74 / 144;
      const expected = start.barCx < stopX ? 1 : -1;
      assert.strictEqual(start.dir, expected, `${id}: slide direction follows the find bar centre ${start.barCx.toFixed(0)} vs stop ${stopX.toFixed(0)}`);
      assert.ok(Math.sign(start.cx - stop.cx) === -expected, `${id}: rendered entrance is on the bar's side of the stop (start ${start.cx.toFixed(0)}, stop ${stop.cx.toFixed(0)})`);
      assert.strictEqual(stop.mirrored, expected < 0, `${id}: facing mirrored only when sliding in from the right`);
      assert.ok(start.left >= 0 && start.right <= start.vw, `${id}: even the entrance stays inside the viewport`);
      seen.push(expected);
      await cancelAndWaitClean();
    }
    assert.deepStrictEqual(seen, [-1, 1], 'the two edge matches lie on opposite sides of the find bar, so they slide in from opposite sides');
    await useTarget('target', 200);
  });

  // The edge matches above force their direction through the minimum-travel flip whatever the
  // start point is, so they cannot catch a wrong cascade. These two mid-page matches sit on
  // either side of the find bar and have room both ways, so the direction is the cascade's alone:
  // a start point hard-coded to either viewport edge gives one of them the wrong side.
  test('no cursor, mid-page matches: the side follows the find bar centre, left of the bar and right of it', async () => {
    const seen = [];
    for (const id of ['target', 'midRight']) {
      await useTarget(id, 300);
      await replayFrozen();
      await seek(0);
      const start = await geom();
      await seek(1500);
      const stop = await geom();
      const stopX = stop.left + stop.width * 74 / 144;
      const expected = start.barCx < stopX ? 1 : -1;
      assert.strictEqual(start.dir, expected, `${id}: direction follows the find bar centre ${start.barCx.toFixed(0)} vs stop ${stopX.toFixed(0)}`);
      assert.ok(Math.sign(start.cx - stop.cx) === -expected, `${id}: rendered entrance is on the bar's side of the stop`);
      assert.ok(stopX > 100 && stopX < start.vw - 100, `${id}: sanity check, a mid-page stop with room on both sides (${stopX.toFixed(0)})`);
      seen.push(expected);
      await cancelAndWaitClean();
    }
    assert.deepStrictEqual(seen, [-1, 1], 'a match left of the find bar slides in from the right, one right of it from the left');
    await useTarget('target', 200);
  });

  test('with a cursor: the cursor, not the find bar, decides the side the penguin enters from', async () => {
    await scrollTargetTo('target', 300);
    const side = async (x) => {
      await page.mouse.move(x, 400);
      await replayFrozen();
      await seek(0);
      const start = await geom();
      await seek(1500);
      const stop = await geom();
      await cancelAndWaitClean();
      return { dir: start.dir, entersLeft: start.cx < stop.cx, barCx: start.barCx };
    };
    const fromLeft = await side(30);
    assert.strictEqual(fromLeft.dir, 1);
    assert.ok(fromLeft.entersLeft, 'a cursor at the left edge: the penguin slides in from the left');
    assert.ok(fromLeft.barCx > 200, 'sanity check: the find bar is on the other side of the match, so the cursor really overrode it');
    const fromRight = await side(1170);
    assert.strictEqual(fromRight.dir, -1);
    assert.ok(!fromRight.entersLeft, 'a cursor at the right edge: the penguin slides in from the right');
    await useTarget('target', 200);
  });

  test('below placement (default): box 8px under the glyph box, centred on it, standing on the ice, head tilted back', async () => {
    await scrollTargetTo('target', 200);
    const before = await page.evaluate(() => document.getElementById('target').outerHTML);
    await replayFrozen();
    const m = await measure('target');
    await seek(1500);
    const g = await geom();
    assert.strictEqual(g.place, 'below');
    assert.ok(Math.abs(g.top - (m.bottom + 8)) <= 1, `box top ${g.top} sits 8px under the glyph box bottom ${m.bottom}`);
    assert.ok(Math.abs(g.left + g.width * 74 / 144 - (m.left + m.right) / 2) <= 1, 'stops under the match centre');
    const tilt = await page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('.penguin-head')).transform).b);
    assert.ok(tilt < -0.7, `looking up at the match: rotate -55deg (b=${tilt})`);
    for (const part of ['far', 'back', 'rim', 'belly', 'near']) {
      assert.strictEqual(await page.locator(`.penguin-${part}`).count(), 1, `has ${part}`);
    }
    assert.strictEqual(await page.locator('.penguin-foot').count(), 2);
    assert.strictEqual(await page.evaluate(() => document.getElementById('target').outerHTML), before, 'the match DOM must never be mutated');
    await cancelAndWaitClean();
  });

  test('placement at each viewport edge, decided from the pre-scroll viewport rect: top edge below, bottom edge above (looking down), left and right edge clamp the stop', async () => {
    try {
      // Top edge, on a scrolled page: no room above, so below. A decision made from document
      // coordinates would see a huge top and flip it above.
      await useTarget('target', 20);
      assert.ok((await page.evaluate(() => window.scrollY)) > 0, 'sanity check: scrolled page');
      await replayFrozen();
      let m = await measure('target');
      await seek(1500);
      let g = await geom();
      assert.strictEqual(g.place, 'below', 'match at the top edge');
      assert.ok(Math.abs(g.top - (m.bottom + 8)) <= 1);
      await cancelAndWaitClean();

      // Bottom edge: no room below, so above, head tilted down, wrapper bottom 8px over the match.
      await useTarget('target', 740);
      await replayFrozen();
      m = await measure('target');
      assert.ok(m.vh - m.bottom < 61 + 8, `sanity check: no room below (${m.vh - m.bottom})`);
      await seek(1500);
      g = await geom();
      assert.strictEqual(g.place, 'above', 'match at the bottom edge');
      assert.ok(Math.abs(g.bottom - (m.top - 8)) <= 1, `box bottom ${g.bottom} sits 8px over the glyph box top ${m.top}`);
      assert.ok(g.top >= 0, 'stays on screen');
      const tilt = await page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('.penguin-head')).transform).b);
      assert.ok(tilt > 0.5, `looking down at the match: rotate 40deg (b=${tilt})`);
      await cancelAndWaitClean();

      // Left and right edges at XL: the stop clamps so the whole figure stays on screen.
      await setSize('xl');
      for (const id of ['edgeLeft', 'edgeRight']) {
        await useTarget(id, 300);
        await replayFrozen();
        m = await measure(id);
        for (const t of [0, 125, 430, 1500]) {
          await seek(t);
          g = await geom();
          assert.ok(g.left >= -0.5 && g.right <= g.vw + 0.5, `${id}@xl t=${t}: ${g.left.toFixed(1)}..${g.right.toFixed(1)} inside 0..${g.vw}`);
        }
        const stopX = g.left + g.width * 74 / 144;
        assert.ok(Math.abs(stopX - (m.left + m.right) / 2) > 5, `${id}@xl: the stop is clamped away from the match centre`);
        await cancelAndWaitClean();
      }
    } finally {
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  test('wide match (96px word): stops under the centre of the full rect; the lane with more room wins, and when neither lane fits the figure it shrinks instead of leaving the viewport', async () => {
    try {
      // (size, viewport height, offset from top, expected placement, shrunk?) The 96px word is 113px
      // tall: at 800px, M fits below; XL (247px) fits only above; at 560px XL fits neither lane.
      for (const [size, height, top, place, shrunk] of [['m', 800, 450, 'below', false], ['xl', 800, 450, 'above', false], ['xl', 560, 220, 'below', true]]) {
        await waitForOverlayResizeSettled(page, evalInContentScript, { width: 1200, height });
        await setSize(size);
        await useTarget('wideTarget', top);
        await replayFrozen();
        const m = await measure('wideTarget');
        await seek(1500);
        const g = await geom();
        const label = `${size}@${height}`;
        assert.strictEqual(g.place, place, label);
        assert.ok(m.width > 250, `sanity check: the match is wide (${m.width})`);
        assert.ok(Math.abs(g.left + g.width * 74 / 144 - (m.left + m.right) / 2) <= 1, `${label}: aims at the centre of the full rect`);
        assert.ok(g.top >= 0 && g.bottom <= g.vh, `${label}: ${g.top}..${g.bottom} within the viewport ${g.vh}`);
        if (shrunk) assert.ok(g.height < 247 - 5, `${label}: shrunk below its 247px target (${g.height})`);
        else if (size === 'xl') assert.ok(Math.abs(g.height - 247) <= 2, `${label}: full size (${g.height})`);
        await cancelAndWaitClean();
      }
    } finally {
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await scrollPageTo(page, 0);
    }
  });

  test('suppression: when neither lane has room for even a small figure, nothing mounts and the match is untouched', async () => {
    try {
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: 1200, height: 70 });
      await useTarget('target', 25);
      const m = await measure('target');
      assert.ok(m.vh - m.bottom < 40 && m.top < 40, `sanity check: both lanes are short (below ${m.vh - m.bottom}, above ${m.top})`);
      const before = await page.evaluate(() => document.getElementById('target').outerHTML);
      await evalInContentScript('window.__ocTest.cancelBeacons()');
      await page.keyboard.press('Enter');
      await new Promise((r) => setTimeout(r, 600));
      assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient[data-penguin]').length), 0);
      assert.strictEqual(await page.evaluate(() => document.getElementById('target').outerHTML), before);
    } finally {
      await evalInContentScript('window.__ocTest.cancelBeacons()');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await scrollTargetTo('target', 200);
    }
  });

  test('match shapes: a short word, a 40-character phrase and a phrase wrapped across two lines each get a penguin that clears the glyph box', async () => {
    for (const id of ['target', 'phrase', 'wrapped']) {
      await useTarget(id, 250);
      await replayFrozen();
      const m = await measure(id);
      await cancelAndWaitClean();
      if (id === 'wrapped') assert.ok(m.height > 40, `sanity check: the phrase wraps (height ${m.height})`);
      if (id === 'phrase') assert.ok(m.width > 250, `sanity check: the phrase is wide (${m.width})`);
      const place = await assertProtected(id, id, 300);
      assert.strictEqual(place, 'below', id);
    }
    await useTarget('target', 200);
  });

  test('protected rect at Beacon Size M, L and XL, by rendering: no effect element ever enters the glyph box, below, above and at both edges', async () => {
    try {
      for (const [size] of SIZES) {
        await setSize(size);
        await useTarget('target', 300);
        assert.strictEqual(await assertProtected('target', `target@${size}`, 100), 'below');
        await useTarget('target', 740);
        assert.strictEqual(await assertProtected('target', `target-bottom@${size}`, 100), 'above');
        await useTarget('edgeRight', 300);
        assert.strictEqual(await assertProtected('edgeRight', `edgeRight@${size}`, 100), 'below');
        await useTarget('edgeLeft', 300);
        assert.strictEqual(await assertProtected('edgeLeft', `edgeLeft@${size}`, 100), 'below');
        await useTarget('wideTarget', 450);
        assert.strictEqual(await assertProtected('wideTarget', `wideTarget@${size}`, 100), size === 'xl' ? 'above' : 'below');
      }
    } finally {
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  test('protected rect (pixels): the match rect shows zero painted-pixel delta at every sampled frame, at Beacon Size M and XL, below and above', async () => {
    let decodePage;
    try {
      decodePage = await ctx.newPage();
      const decode = (buf) => decodePage.evaluate(async (b64) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        return Array.from(g.getImageData(0, 0, c.width, c.height).data);
      }, buf.toString('base64'));

      const scenarios = [
        { size: 'm', id: 'target', top: 300, width: 1200, place: 'below' },
        { size: 'xl', id: 'target', top: 300, width: 1200, place: 'below' },
        { size: 'xl', id: 'target', top: 740, width: 1200, place: 'above' },
        { size: 'xl', id: 'wideTarget', top: 450, width: 460, place: 'above' },
        { size: 'xl', id: 'wrapped', top: 300, width: 1200, place: 'below' },
      ];
      // Every 200ms, plus every 25ms through the fast approach and brake keyframes.
      const times = sampleTimes(200);
      for (const sc of scenarios) {
        await waitForOverlayResizeSettled(page, evalInContentScript, { width: sc.width, height: 800 });
        await setSize(sc.size);
        await useTarget(sc.id, sc.top);
        await replay();
        await cancelAndWaitClean();
        const clip = await page.evaluate((id) => {
          const r = document.getElementById(id).getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
        }, sc.id);
        const base = await decode(await page.screenshot({ clip }));
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.oc-beacon-transient[data-penguin]'), null, { timeout: POLL_TIMEOUT });
        const place = await page.evaluate(() => document.querySelector('.oc-beacon-transient[data-penguin]').getAttribute('data-penguin'));
        assert.strictEqual(place, sc.place, `${sc.size}/${sc.id}`);
        let maxDelta = 0, worstT = -1;
        for (const t of times) {
          await seek(t);
          const shot = await decode(await page.screenshot({ clip }));
          for (let i = 0; i < base.length; i += 4) {
            const d = Math.max(Math.abs(base[i] - shot[i]), Math.abs(base[i + 1] - shot[i + 1]), Math.abs(base[i + 2] - shot[i + 2]));
            if (d > maxDelta) { maxDelta = d; worstT = t; }
          }
        }
        assert.strictEqual(maxDelta, 0, `${sc.size}/${sc.id}: match rect must show zero painted-pixel delta; worst delta ${maxDelta} at t=${worstT}ms`);
        await cancelAndWaitClean();
      }
    } finally {
      if (decodePage) await decodePage.close();
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await cancelAndWaitClean();
    }
  });

  test('beat order (Full): slides in decelerating, brakes and scrapes, shavings fly, then stands and looks at the match', async () => {
    await scrollTargetTo('target', 200);
    await replayFrozen();
    const state = (t) => seek(t).then(() => page.evaluate(() => {
      const el = document.querySelector('[data-penguin]');
      const op = (sel) => parseFloat(getComputedStyle(el.querySelector(sel)).opacity);
      return {
        o: parseFloat(getComputedStyle(el).opacity), tx: new DOMMatrix(getComputedStyle(el).transform).e,
        head: new DOMMatrix(getComputedStyle(el.querySelector('.penguin-head')).transform).b,
        scrape: op('.penguin-scrape'), chips: Array.from(el.querySelectorAll('[data-particle]')).map((c) => parseFloat(getComputedStyle(c).opacity)),
      };
    }));
    const s0 = await state(0), s100 = await state(100), s430 = await state(430), s500 = await state(500), s620 = await state(620);
    assert.strictEqual(s0.o, 0, 'starts faded out');
    assert.ok(s100.o > 0, 'fades in during the approach');
    assert.ok(Math.abs(s0.tx) > Math.abs(s100.tx) && Math.abs(s100.tx) > Math.abs(s430.tx) && Math.abs(s430.tx) > Math.abs(s620.tx), 'decelerates into the stop');
    assert.ok(Math.abs(s620.tx) < 0.01, 'planted at 620ms');
    assert.strictEqual((await state(300)).scrape, 0, 'no ice scrape before the brake');
    assert.ok(s500.scrape > 0, 'ice scrape appears at the brake');
    assert.ok(s500.chips.some((c) => c > 0), 'shavings fly from the brake');
    assert.ok((await state(1000)).chips.every((c) => c === 0), 'shavings are gone by 1s');
    assert.ok(s0.head > 0 && s620.head < 0 && (await state(1500)).head < s620.head, 'the head swings from level to looking up at the match');
    assert.ok((await state(2300)).o < 1, 'fades out at the end');
    await cancelAndWaitClean();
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
      assert.ok(info.chips <= 8, `Lite particles: ${info.chips}`);
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('cancellation mid-animation: no .oc-beacon-transient nodes survive, and every WAAPI animation is canceled', async () => {
    await scrollTargetTo('target', 200);
    const animCount = await replay(() => {
      const el = document.querySelector('.oc-beacon-transient[data-penguin]');
      if (!el) return null;
      window.__pgTestAnims = el.getAnimations({ subtree: true });
      return window.__pgTestAnims.length;
    });
    // wrapper, 5 body paths, 2 feet, head, scrape, 2 shavings.
    assert.strictEqual(animCount, 12);
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    const states = await page.evaluate(() => window.__pgTestAnims.map((a) => a.playState));
    assert.ok(states.every((s) => s === 'idle'), `every animation must be canceled, got: ${[...new Set(states)].join(', ')}`);
    await page.evaluate(() => { delete window.__pgTestAnims; });
  });

  test('a new search mid-animation leaves no stale penguin behind', async () => {
    await scrollTargetTo('target', 200);
    await replay();
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type('frostline', { delay: 30 });
    await waitForMatchCount(page);
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient[data-penguin]').length <= 1, null, { timeout: POLL_TIMEOUT });
    await cancelAndWaitClean();
    await switchToTarget('target')();
    await scrollTargetTo('target', 200);
  });

  test('natural completion: nothing remains in the DOM once the sequence finishes, with no cancel', async () => {
    await scrollTargetTo('target', 200);
    const mounted = await replay();
    assert.ok(mounted);
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
  });

  test('Lite Mode, set for real through chrome.storage.sync: one animation, no shavings, no approach or brake; it fades in already planted, on its scrape', async () => {
    await scrollTargetTo('target', 200);
    try {
      const pose = () => page.evaluate(() => {
        const el = document.querySelector('[data-penguin]');
        const pick = (sel) => getComputedStyle(el.querySelector(sel));
        return {
          d: ['far', 'back', 'rim', 'belly', 'near'].map((p) => pick('.penguin-' + p).d),
          head: pick('.penguin-head').transform, feet: Array.from(el.querySelectorAll('.penguin-foot')).map((f) => getComputedStyle(f).transform),
        };
      });
      await replayFrozen();
      await seek(1500);
      const full = await pose();

      await setSettings({ performanceMode: true });
      await replayFrozen();
      const info = await page.evaluate(() => {
        const root = document.querySelector('[data-penguin]');
        return {
          total: root.getAnimations({ subtree: true }).length,
          chips: root.querySelectorAll('[data-particle]').length,
          scrape: root.querySelectorAll('.penguin-scrape').length,
          end: Math.max(...root.getAnimations({ subtree: true }).map((a) => a.effect.getComputedTiming().endTime)),
        };
      });
      assert.strictEqual(info.total, 1, 'only the wrapper lifetime animates');
      assert.strictEqual(info.chips, 0);
      assert.strictEqual(info.scrape, 1, 'the ice scrape stays, static');
      assert.ok(info.end <= DUR + 1);
      const at = (t) => seek(t).then(() => page.evaluate(() => {
        const cs = getComputedStyle(document.querySelector('[data-penguin]'));
        return { o: parseFloat(cs.opacity), tx: new DOMMatrix(cs.transform).e };
      }));
      let w = await at(0);
      assert.strictEqual(w.o, 0);
      w = await at(140);
      assert.ok(w.o === 1 && w.tx === 0, 'fully in by 140ms with no slide');
      w = await at(70);
      assert.ok(w.tx === 0, 'no translate at any point');
      assert.ok((await at(2300)).o < 1, 'fades out at the end');
      await seek(0);
      const planted = await pose();
      assert.deepStrictEqual(planted, full, 'Lite shows the same planted pose Full ends on, from the first frame');
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('Beacon Size S/M/L/XL, set for real through chrome.storage.sync: the rendered figure scales with it', async () => {
    async function renderedHeight() {
      await replayFrozen();
      return page.evaluate(() => document.querySelector('[data-penguin]').getBoundingClientRect().height);
    }
    await scrollTargetTo('target', 300);
    let current = 'm';
    try {
      const base = await renderedHeight();
      for (const [size, factor] of [['s', 0.7], ['l', 1.5], ['xl', 2.25]]) {
        current = size;
        await setSize(size);
        const h = await renderedHeight();
        assert.ok(Math.abs(h - base * factor) <= 4, `Beacon Size ${size}: expected ~${base * factor}, got ${h}`);
      }
    } finally {
      if (current !== 'm') await setSize('m');
      await cancelAndWaitClean();
    }
  });

  test('Animation Speed, set for real through chrome.storage.sync: every rendered WAAPI duration AND delay scales', async () => {
    async function renderedTimings() {
      await replayFrozen();
      return page.evaluate(collectAnimationTimings);
    }
    await scrollTargetTo('target', 200);
    let currentSpeed = 'normal';
    try {
      const base = await renderedTimings();
      assert.ok(base.length > 0 && base.some((t) => t.delay > 0), 'sanity check: the scrape and shavings carry delays');
      for (const [speed, factor] of [['fast', 0.5], ['slow', 1.75]]) {
        currentSpeed = speed;
        await setVisionSettings({ animationSpeed: speed });
        const timings = await renderedTimings();
        assert.strictEqual(timings.length, base.length);
        timings.forEach((t, i) => {
          assert.ok(Math.abs(t.duration - base[i].duration * factor) <= 1, `${speed}: duration[${i}] ${t.duration} vs ${base[i].duration * factor}`);
          assert.ok(Math.abs(t.delay - base[i].delay * factor) <= 1, `${speed}: delay[${i}] ${t.delay} vs ${base[i].delay * factor}`);
        });
      }
    } finally {
      if (currentSpeed !== 'normal') await setVisionSettings({ animationSpeed: 'normal' });
      await cancelAndWaitClean();
    }
  });

  test('determinism and zero-rect guard: the effect never calls Math.random and its first statement is the zero-rect return', () => {
    const src = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
    const start = src.indexOf('function animatePenguin(rect)');
    const end = src.indexOf('  // Companion overlay to drawActiveMatchLabel', start);
    assert.ok(start !== -1 && end > start);
    const body = src.slice(start, end);
    assert.ok(!/Math\.random/.test(body));
    assert.ok(/^function animatePenguin\(rect\) \{\n    if \(!rect \|\| rect\.width === 0 \|\| rect\.height === 0\) return;\n/.test(body));
  });

  // A real, unfrozen run: the scrape (200ms) and shavings (300ms) settle long before the lifetime
  // animation does, and must not take the wrapper with them.
  test('lifetime, unfrozen: the penguin is still mounted past 1s and is gone only after its full duration, in Full and Lite', async () => {
    await scrollTargetTo('target', 200);
    try {
      for (const lite of [false, true]) {
        // Full is the starting state; a no-op write fires no storage.onChanged to wait on.
        if (lite) await setSettings({ performanceMode: true });
        await evalInContentScript('window.__ocTest.cancelBeacons()');
        await page.keyboard.press('Enter');
        await page.waitForSelector(PENGUIN, { state: 'attached', timeout: POLL_TIMEOUT });
        const t0 = Date.now();
        const mountedAt = {};
        for (const ms of [700, 1000, 1900]) {
          await new Promise((r) => setTimeout(r, Math.max(0, t0 + ms - Date.now())));
          mountedAt[ms] = await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient[data-penguin]').length);
        }
        await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
        const lifetime = Date.now() - t0;
        const label = lite ? 'Lite' : 'Full';
        assert.deepStrictEqual(mountedAt, { 700: 1, 1000: 1, 1900: 1 }, `${label}: mounted at 0.7s, 1s and 1.9s`);
        assert.ok(lifetime >= DUR - 100 && lifetime <= DUR + 500, `${label}: lifetime ${lifetime}ms vs ${DUR}ms`);
        console.log(`penguin lifetime ${label}: ${lifetime}ms`);
      }
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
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
      assert.strictEqual(keys.indexOf('penguin'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(CAT_EFFECT_ROW).count(), 0, 'absent from the picker while its pack is disabled');
      await closeSettings();

      await setSettings({ enabledPacks: ['winter'] });
      keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.notStrictEqual(keys.indexOf('penguin'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(CAT_EFFECT_ROW).count(), 1, 'present in the picker once its pack is enabled');
      await closeSettings();

      // The stored selection is NOT rewritten while the pack is disabled.
      await setSettings({ effect: 'penguin', enabledPacks: [] });
      const stored = await evalInContentScript(
        "new Promise(function (r) { chrome.storage.sync.get('oc-settings', function (d) { r(d['oc-settings'].effect); }); })"
      );
      assert.strictEqual(stored, 'penguin', 'stored selection must not be rewritten when the pack is disabled');

      let info = await replay(() => (document.querySelector('.oc-beacon-transient') ? {
        mounted: !!document.querySelector('.oc-beacon-transient[data-penguin]'),
      } : null));
      assert.strictEqual(info.mounted, false, 'while the pack is disabled, the runtime fallback must not render the penguin');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });

      await setSettings({ enabledPacks: ['winter'] });
      info = await replay(() => (document.querySelector('.oc-beacon-transient[data-penguin]') ? { mounted: true } : null));
      assert.strictEqual(info.mounted, true, 'the stored selection must be restored on re-enable');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    } finally {
      await setSettings({ enabledPacks: ['__oc_penguin_test_reset__'] });
      await setSettings({ effect: 'penguin', enabledPacks: ['winter'] });
    }
  });

  test('Escape mid-animation closes the find bar and cancels the beacon: no .oc-beacon-transient remains', async () => {
    await switchToTarget('target')();
    await scrollTargetTo('target', 200);
    await replay();
    await page.waitForFunction(() => document.querySelector('.oc-beacon-transient[data-penguin]'), null, { timeout: POLL_TIMEOUT });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: 1000 });
    assert.strictEqual(await page.evaluate(() => !!document.getElementById('oc-wrap')), false, 'Escape also tore down the find bar');
  });

  // Transforms count toward scrollable overflow, so the approach must never start beyond the
  // viewport and the figure must never extend below the document. Measured on pages with nothing
  // else wide: a match placed against each edge, with no cursor (the find bar fallback), with the
  // cursor on each side, at Beacon Size M and XL, sampled every 25ms through the fast keyframes.
  async function loadPage(url) {
    isolatedContextId = null;
    await page.goto(origin + url);
    await waitForCondition(() => isolatedContextId, Boolean, { timeout: POLL_TIMEOUT, message: 'no content script context on /' + url });
    await openFinder(page);
    beaconSize = 'm';
  }

  async function overflowRun(label, id, term, mount, measured, failures) {
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type(term, { delay: 30 });
    await waitForMatchCount(page);
    await settleNavigation();
    await mount();
    const base = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
    await replayFrozen();
    const place = await page.evaluate(() => document.querySelector('[data-penguin]').getAttribute('data-penguin'));
    let maxW = base.w, maxH = base.h, off = 0;
    for (const t of sampleTimes(50)) {
      await seek(t);
      const cur = await page.evaluate(() => {
        const r = document.querySelector('[data-penguin]').getBoundingClientRect();
        return { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, out: Math.max(0, -r.left, r.right - window.innerWidth) };
      });
      maxW = Math.max(maxW, cur.w); maxH = Math.max(maxH, cur.h); off = Math.max(off, cur.out);
    }
    await cancelAndWaitClean();
    measured.push(`${label}: place=${place} baseline ${base.w}x${base.h}, max ${maxW}x${maxH}, outside viewport by ${off.toFixed(1)}px`);
    if (maxW > base.w || maxH > base.h) failures.push(`${label}: scrollable overflow grew from ${base.w}x${base.h} to ${maxW}x${maxH}`);
    if (off > 0.5) failures.push(`${label}: the wrapper left the viewport by ${off}px`);
    return place;
  }

  test('scrollable overflow: documentElement.scrollWidth/scrollHeight never exceed their pre-effect baseline in any sampled frame, with the match against each edge, with and without a cursor, at M and XL', async () => {
    await loadPage('clean');
    const measured = [], failures = [];
    async function place(rowLeft) {
      const m0 = await measure('mover');
      const ml = rowLeft(m0) - m0.left;
      await page.evaluate((v) => { document.getElementById('moverRow').style.marginLeft = v + 'px'; }, ml);
      await scrollTargetTo('mover', 400);
    }
    const positions = [
      ['left', (m) => 0], ['mid', (m) => 560], ['right', (m) => m.vw - 1 - m.width],
    ];
    try {
      // 'none' must come first: a mouse move is permanent for the page's life.
      for (const mode of ['none', 'cursor-left', 'cursor-right']) {
        if (mode === 'cursor-left') await page.mouse.move(20, 300);
        if (mode === 'cursor-right') await page.mouse.move(VIEWPORT.width - 20, 300);
        for (const [size] of [['m'], ['xl']]) {
          await setSize(size);
          for (const [name, fn] of positions) {
            await page.evaluate(() => { document.getElementById('moverRow').style.marginLeft = '0px'; });
            await overflowRun(`${mode}/${name}@${size}`, 'mover', 'snowcrest', () => place(fn), measured, failures);
          }
        }
      }
      // A viewport barely wider than the figure: the figure shrinks and has no room to travel.
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: 160, height: 800 });
      await setSize('xl');
      for (const x of [10, 150]) {
        await page.mouse.move(x, 300);
        await page.evaluate(() => { document.getElementById('moverRow').style.marginLeft = '0px'; });
        await overflowRun(`narrow160@xl cursor ${x}`, 'mover', 'snowcrest', () => place(() => 40), measured, failures);
      }
      assert.deepStrictEqual(failures, []);
    } finally {
      console.log(measured.join('\n'));
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
    }
  });

  test('scrollable overflow at the bottom of the document: with the match on the last line (no bottom padding), scrollHeight never exceeds its baseline at M and XL', async () => {
    await loadPage('tail');
    const measured = [], failures = [];
    async function toBottom() {
      await scrollPageTo(page, 100000);
    }
    try {
      for (const mode of ['none', 'cursor-right']) {
        if (mode === 'cursor-right') await page.mouse.move(VIEWPORT.width - 20, 300);
        for (const size of ['m', 'xl']) {
          await setSize(size);
          for (const [name, ml] of [['left', 0], ['right', 1130]]) {
            await page.evaluate((v) => { document.getElementById('lastRow').style.marginLeft = v + 'px'; }, ml);
            const place = await overflowRun(`tail ${mode}/${name}@${size}`, 'last', 'snowcrest', toBottom, measured, failures);
            if (place !== 'above') failures.push(`tail ${mode}/${name}@${size}: expected the penguin above the last line, got ${place}`);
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
