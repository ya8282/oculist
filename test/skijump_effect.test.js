// Ski Jump beacon effect (oculist-3eed.12): the third Winter-pack effect, and a TRAVEL effect.
// A skier launches off a snow ramp beside the match, arcs over it, lands on the far side and
// stands in a spray of powder. The overlay is a viewport-sized box placed at the current scroll
// offset (document space, never extending scrollable overflow) with the figure drawn inside it.
//
// Beats carrying a real risk, tested directly rather than just documented:
//
// 1. START-POINT CASCADE (promotion contract rule 9): cursor, else the find bar centre, else the
//    viewport centre. The no-cursor branch is the common case and is tested first, on a page
//    that has never seen a mouse move.
// 2. PROTECTED RECT (rule 10), by RENDERING at Beacon Size M, L and XL: getBoundingClientRect of
//    every rendered non-figure element, the dense outline of every figure shape (through
//    getScreenCTM) at sampled frames, and a painted-pixel diff of the match rect.
// 3. DOCUMENT SPACE (rule 2): the box carries the scroll offset, while the jump-or-low-hop
//    decision is made from the PRE-SCROLL viewport rect.
// 4. SCROLLABLE OVERFLOW: documentElement.scrollWidth/scrollHeight never exceed their baseline.
// 5. Lite Mode, toggled for real, drops the ramp and approach, the first half of the jump, and
//    six powder chunks.
//
// Modeled on test/penguin_effect.test.js, test/mummyunwrap_effect.test.js and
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
const EFFECT_ROW = '#oc-wrap >> [data-oc-key="effect:skijump"]';

const DUR = 2400;
const SIZES = [['m', 1], ['l', 1.5], ['xl', 2.25]];
const SKI = '.oc-beacon-transient.oc-skijump';
// Every frame time sampled by the protected-rect tests: every `step`, plus every 25ms through
// the ramp and launch (0..950ms) where the figure is closest to the match.
function sampleTimes(step) {
  const set = new Set();
  for (let t = 0; t <= DUR; t += step) set.add(t);
  for (let t = 0; t <= 950; t += 25) set.add(t);
  return Array.from(set).sort((x, y) => x - y);
}

describe('Ski Jump: a skier launches beside the match, arcs over it and lands on the far side', () => {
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

    await setSettings({ effect: 'skijump', enabledPacks: ['winter'], scrollBehavior: 'instant' });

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
      predicate || (() => (document.querySelector('.oc-beacon-transient.oc-skijump') ? true : null)),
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

  // Rendered paint entering the glyph box `m` at the current (seeked) time: every visible figure
  // shape's outline sampled densely through getScreenCTM() (which includes every CSS transform
  // above it, padded by half its stroke), and the getBoundingClientRect of every visible element
  // that is not the figure (ramp, approach track, ski tracks, powder). When the box carries the
  // hard cut-out clip, paint inside the match is clipped away, so only the pixel test covers it.
  function paintHits(m) {
    const hits = [];
    let shapes = 0;
    const inside = (x, y, pad) => x > m.left - pad && x < m.right + pad && y > m.top - pad && y < m.bottom + pad;
    const visible = (el, root) => {
      let o = 1;
      for (let n = el; n && n !== root.parentNode; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
      return o > 0;
    };
    document.querySelectorAll('.oc-beacon-transient.oc-skijump').forEach((root) => {
      const clipped = !!root.style.clipPath;
      root.querySelectorAll('path').forEach((el) => {
        if (!visible(el, root)) return;
        shapes++;
        if (clipped) return;
        const mat = el.getScreenCTM(), len = el.getTotalLength();
        const pad = (parseFloat(el.getAttribute('stroke-width')) || 0) / 2;
        for (let k = 0; k <= 80; k++) {
          const pt = el.getPointAtLength(len * k / 80);
          const q = new DOMPoint(pt.x, pt.y).matrixTransform(mat);
          if (inside(q.x, q.y, pad)) { hits.push('<path> at ' + q.x.toFixed(1) + ',' + q.y.toFixed(1)); break; }
        }
      });
      root.querySelectorAll('[data-ski-ramp], [data-ski-approach-track], [data-ski-track], [data-particle]').forEach((el) => {
        if (!visible(el, root)) return;
        const r = el.getBoundingClientRect();
        if (r.left < m.right && r.right > m.left && r.top < m.bottom && r.bottom > m.top) hits.push('bbox of ' + (el.getAttributeNames().find((n) => n.startsWith('data-')) || el.tagName));
      });
    });
    return { hits, shapes };
  }

  // The box, the actor figure and the variant, at the current (seeked) time.
  function geom() {
    return page.evaluate(() => {
      const box = document.querySelector('.oc-beacon-transient.oc-skijump');
      const a = box.querySelector('[data-ski-actor]').getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const bar = document.getElementById('oc-wrap').getBoundingClientRect();
      return {
        left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: a.width, height: a.height, cx: (a.left + a.right) / 2,
        box: { left: b.left, top: b.top, width: b.width, height: b.height },
        variant: box.getAttribute('data-ski-variant'), side: Number(box.getAttribute('data-ski-side')),
        cut: !!box.style.clipPath, barCx: (bar.left + bar.right) / 2, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight,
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
    const variant = await page.evaluate(() => document.querySelector('.oc-beacon-transient.oc-skijump').getAttribute('data-ski-variant'));
    await cancelAndWaitClean();
    return variant;
  }

  test('document-space correctness: on a scrolled page the box carries the scroll offset and the skier lands level with the match', async () => {
    try {
      await scrollTargetTo('target', 300);
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert.ok(scroll.y > 0, `sanity check: page must actually be scrolled, got scrollY=${scroll.y}`);
      const m = await measure('target');
      const info = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient.oc-skijump');
        if (!el) return null;
        return {
          left: el.style.left, top: el.style.top, position: el.style.position, events: el.style.pointerEvents,
          z: el.style.zIndex, cls: el.className, parent: el.parentNode === document.documentElement,
        };
      });
      assert.strictEqual(info.position, 'absolute');
      assert.strictEqual(info.events, 'none');
      assert.strictEqual(info.z, '2147483642');
      assert.ok(/\boc-beacon\b/.test(info.cls) && /\boc-beacon-transient\b/.test(info.cls));
      assert.ok(info.parent, 'mounted on document.documentElement');
      assert.strictEqual(parseFloat(info.left), scroll.x);
      assert.strictEqual(parseFloat(info.top), scroll.y, 'style.top carries scrollY');
      await replayFrozen();
      await seek(2000);
      const g = await geom();
      assert.strictEqual(g.variant, 'jump');
      assert.ok(Math.abs(g.box.top) < 1 && Math.abs(g.box.left) < 1, 'the box sits on the visible viewport');
      assert.ok(Math.abs(g.bottom - m.bottom) <= 4, `skis stand on the match's baseline: actor bottom ${g.bottom} vs ${m.bottom}`);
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
        const el = document.querySelector('.oc-beacon-transient.oc-skijump');
        return el ? { left: el.style.left, top: el.style.top, scrollY: window.scrollY } : null;
      });
      assert.strictEqual(info.scrollY, 0);
      assert.strictEqual(parseFloat(info.top), 0);
      await replayFrozen();
      await seek(2000);
      const g = await geom();
      assert.ok(Math.abs(g.bottom - m.bottom) <= 4 || g.variant === 'low-hop', `actor bottom ${g.bottom} vs match bottom ${m.bottom}`);
      await cancelAndWaitClean();
    } finally {
      await switchToTarget('target')();
      await scrollTargetTo('target', 200);
    }
  });

  // Rule 9. Nothing in this file has moved the mouse yet, so lastMouseX/lastMouseY are null and
  // the cascade falls back to the find bar centre. The launch side is read from the rendered
  // figure at t=0 (it starts on the launch side), not recomputed.
  test('no cursor (keyboard-driven find): the skier launches from the find bar side, whichever side of the bar the match is on', async () => {
    const seen = [];
    for (const id of ['target', 'midRight']) {
      await useTarget(id, 300);
      const m = await measure(id);
      await replayFrozen();
      await seek(0);
      const start = await geom();
      await seek(2000);
      const end = await geom();
      const matchCx = (m.left + m.right) / 2;
      const expected = start.barCx <= matchCx ? 1 : -1;
      assert.strictEqual(start.side, expected, `${id}: side follows the find bar centre ${start.barCx.toFixed(0)} vs match centre ${matchCx.toFixed(0)}`);
      assert.strictEqual(Math.sign(start.cx - matchCx), -expected, `${id}: the skier starts on the bar's side of the match`);
      assert.strictEqual(Math.sign(end.cx - matchCx), expected, `${id}: and lands on the far side`);
      seen.push(expected);
      await cancelAndWaitClean();
    }
    assert.deepStrictEqual(seen.slice().sort(), [-1, 1], 'the two matches lie on opposite sides of the find bar, so they launch from opposite sides');
    await useTarget('target', 200);
  });

  test('with a cursor: the cursor, not the find bar, decides the launch side', async () => {
    await scrollTargetTo('target', 300);
    const side = async (x) => {
      await page.mouse.move(x, 400);
      await replayFrozen();
      await seek(0);
      const start = await geom();
      await cancelAndWaitClean();
      return start;
    };
    const m = await measure('target');
    const fromLeft = await side(30);
    assert.strictEqual(fromLeft.side, 1);
    assert.ok(fromLeft.cx < m.left, 'a cursor at the left edge: the skier starts left of the match');
    const fromRight = await side(1170);
    assert.strictEqual(fromRight.side, -1);
    assert.ok(fromRight.cx > m.right, 'a cursor at the right edge: the skier starts right of the match');
    await useTarget('target', 200);
  });

  test('placement at each viewport edge, decided from the pre-scroll viewport rect: top edge hops low below, bottom edge arcs over, left and right edge stay on screen', async () => {
    try {
      // Top edge, on a scrolled page: no headroom, so the low hop. A decision made from
      // document coordinates would see a huge top and pick the full jump.
      await useTarget('target', 20);
      assert.ok((await page.evaluate(() => window.scrollY)) > 0, 'sanity check: scrolled page');
      await replayFrozen();
      let m = await measure('target');
      await seek(2000);
      let g = await geom();
      assert.strictEqual(g.variant, 'low-hop', 'match at the top edge');
      assert.ok(g.top >= m.bottom - 1, 'the low hop skims under the match, never over it');
      await cancelAndWaitClean();

      // Same page, match mid-viewport: room above, so the full jump.
      await useTarget('target', 300);
      await replayFrozen();
      assert.strictEqual((await geom()).variant, 'jump');
      await cancelAndWaitClean();

      // Bottom edge: the full jump still has headroom above it, and the figure may clip at the viewport edge.
      await useTarget('target', 740);
      await replayFrozen();
      m = await measure('target');
      assert.ok(m.vh - m.bottom < 61, `sanity check: no room below (${m.vh - m.bottom})`);
      await seek(2000);
      g = await geom();
      assert.strictEqual(g.variant, 'jump', 'bottom edge: room above, so the full jump');
      assert.ok(g.box.height === g.vh && g.box.top === 0, 'the box stays the viewport: nothing grows the document');
      await cancelAndWaitClean();

      // Left and right edges: the figure stays inside the clipped box (never past the viewport).
      for (const size of ['m', 'xl']) {
        await setSize(size);
        for (const id of ['edgeLeft', 'edgeRight']) {
          await useTarget(id, 300);
          await replayFrozen();
          m = await measure(id);
          for (const t of [0, 700, 1100, 1500, 2000]) {
            await seek(t);
            g = await geom();
            assert.ok(g.box.left === 0 && g.box.width === g.vw, `${id}@${size} t=${t}: box is the viewport`);
          }
          await cancelAndWaitClean();
        }
      }
    } finally {
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  test('tight lanes: when the figure does not fit it shrinks (no suppression), and a match that cannot fit at all still mounts', async () => {
    try {
      await setSize('xl');
      await useTarget('target', 300);
      await replayFrozen();
      const full = await geom();
      await cancelAndWaitClean();
      await setSize('m');
      await replayFrozen();
      const medium = await geom();
      await cancelAndWaitClean();
      assert.ok(full.height > medium.height, `XL figure larger than M (${full.height} vs ${medium.height})`);
      // A viewport barely taller than the figure: the low hop mounts, clipped, instead of being suppressed.
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: 1200, height: 160 });
      await setSize('xl');
      await useTarget('target', 60);
      const mounted = await replay(() => (document.querySelector('.oc-beacon-transient.oc-skijump') ? true : null));
      assert.ok(mounted, 'mounts even in a 160px-tall viewport');
      await cancelAndWaitClean();
    } finally {
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await scrollPageTo(page, 0);
    }
  });

  test('wide match (96px word): the arc spans the whole rect and lands beyond its far edge, clear of it', async () => {
    try {
      for (const [size] of SIZES) {
        await setSize(size);
        await useTarget('wideTarget', 450);
        const m = await measure('wideTarget');
        await replayFrozen();
        await seek(0);
        const start = await geom();
        await seek(2000);
        const end = await geom();
        assert.ok(Math.sign(start.cx - (m.left + m.right) / 2) === -start.side && Math.sign(end.cx - (m.left + m.right) / 2) === start.side, `wide@${size}: starts near, lands far`);
        await cancelAndWaitClean();
        assert.ok(m.width > 150, 'sanity check: wide');
        await assertProtected('wideTarget', `wide@${size}`, 100);
      }
    } finally {
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  test('match shapes: a short word, a 40-character phrase and a phrase wrapped across two lines each get a skier that clears the glyph box', async () => {
    for (const id of ['target', 'phrase', 'wrapped']) {
      await useTarget(id, 250);
      await replayFrozen();
      const m = await measure(id);
      await cancelAndWaitClean();
      if (id === 'wrapped') assert.ok(m.height > 40, `sanity check: the phrase wraps (height ${m.height})`);
      if (id === 'phrase') assert.ok(m.width > 250, `sanity check: the phrase is wide (${m.width})`);
      await assertProtected(id, id, 300);
    }
    await useTarget('target', 200);
  });

  test('protected rect at Beacon Size M, L and XL, by rendering: no effect element ever enters the glyph box, in the middle and at each edge', async () => {
    try {
      for (const [size] of SIZES) {
        await setSize(size);
        for (const [id, top] of [['target', 300], ['target', 740], ['target', 20], ['edgeRight', 300], ['edgeLeft', 300], ['wideTarget', 450], ['wrapped', 300]]) {
          await useTarget(id, top);
          await assertProtected(id, `${id}@${top}/${size}`, 100);
        }
      }
    } finally {
      await setSize('m');
      await scrollPageTo(page, 0);
    }
  });

  test('protected rect (pixels): the match rect shows zero painted-pixel delta at every sampled frame, at Beacon Size M, L and XL, jump and low hop', async () => {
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
        { size: 'm', id: 'target', top: 300 },
        { size: 'l', id: 'target', top: 300 },
        { size: 'xl', id: 'target', top: 300 },
        { size: 'xl', id: 'target', top: 20 },
        { size: 'xl', id: 'target', top: 740 },
        { size: 'xl', id: 'wideTarget', top: 450 },
        { size: 'xl', id: 'wrapped', top: 300 },
        { size: 'm', id: 'phrase', top: 300 },
      ];
      const times = sampleTimes(200);
      for (const sc of scenarios) {
        await setSize(sc.size);
        await useTarget(sc.id, sc.top);
        await replay();
        await cancelAndWaitClean();
        const clip = await page.evaluate((id) => {
          const r = document.getElementById(id).getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
        }, sc.id);
        const base = await decode(await page.screenshot({ clip }));
        await replayFrozen();
        let maxDelta = 0, worstT = -1;
        for (const t of times) {
          await seek(t);
          const shot = await decode(await page.screenshot({ clip }));
          for (let i = 0; i < base.length; i += 4) {
            const d = Math.max(Math.abs(base[i] - shot[i]), Math.abs(base[i + 1] - shot[i + 1]), Math.abs(base[i + 2] - shot[i + 2]));
            if (d > maxDelta) { maxDelta = d; worstT = t; }
          }
        }
        assert.strictEqual(maxDelta, 0, `${sc.size}/${sc.id}@${sc.top}: match rect must show zero painted-pixel delta; worst delta ${maxDelta} at t=${worstT}ms`);
        await cancelAndWaitClean();
      }
    } finally {
      if (decodePage) await decodePage.close();
      await setSize('m');
      await cancelAndWaitClean();
    }
  });

  test('Lite at Beacon Size XL: the landing frames (560 to 640ms) leave the match rect pixel-identical, with the match clear of the ski tail', async () => {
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
      await setSettings({ performanceMode: true });
      await setSize('xl');
      await useTarget('target', 400);
      // An inline-block box is taller than its glyph box by the line leading, as in the cross-effect QA page.
      await page.evaluate(() => { document.getElementById('target').style.display = 'inline-block'; });
      await replay();
      await cancelAndWaitClean();
      // The element box is the protected rect.
      const clip = await page.evaluate(() => {
        const r = document.getElementById('target').getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      });
      const base = await decode(await page.screenshot({ clip }));
      await replayFrozen();
      for (let t = 560; t <= 640; t += 10) {
        await seek(t);
        const shot = await decode(await page.screenshot({ clip }));
        let dirty = 0;
        for (let i = 0; i < base.length; i += 4) {
          if (Math.max(Math.abs(base[i] - shot[i]), Math.abs(base[i + 1] - shot[i + 1]), Math.abs(base[i + 2] - shot[i + 2])) > 0) dirty++;
        }
        assert.strictEqual(dirty, 0, `Lite XL t=${t}ms: ${dirty} match-rect pixels differ from the effect-free baseline`);
      }
    } finally {
      if (decodePage) await decodePage.close();
      await page.evaluate(() => { document.getElementById('target').style.display = ''; });
      await setSettings({ performanceMode: false });
      await setSize('m');
      await cancelAndWaitClean();
    }
  });

  test('beat order (Full): ramp and approach, the jump over the match, a landing with the ski trail and powder, then a stand', async () => {
    await useTarget('target', 300);
    await replayFrozen();
    const m = await measure('target');
    const at = async (t) => { await seek(t); return geom(); };
    const g0 = await at(0), g1000 = await at(1000), g1400 = await at(1400), g2000 = await at(2000);
    const info = await page.evaluate(() => ({
      ramp: document.querySelectorAll('[data-ski-ramp]').length, tracks: document.querySelectorAll('[data-ski-track]').length,
      powder: document.querySelectorAll('[data-particle]').length,
    }));
    assert.strictEqual(info.ramp, 1);
    assert.strictEqual(info.tracks, 2);
    assert.strictEqual(info.powder, 10);
    assert.ok(g1000.bottom < m.top, `at 1s the skier is airborne over the match (bottom ${g1000.bottom} vs top ${m.top})`);
    assert.ok(g0.bottom > m.bottom - 2, 'at t=0 the skier starts on the ramp beside the match, not over it');
    assert.ok(Math.abs(g2000.bottom - m.bottom) <= 4, 'standing at the end');
    assert.ok(Math.abs(g1400.cx - g1000.cx) > 5, 'still travelling over the match at 1.4s');
    await seek(1700);
    const trail = await page.evaluate(() => Array.from(document.querySelectorAll('[data-ski-track] path')).map((p) => parseFloat(getComputedStyle(p).opacity)));
    assert.ok(trail.every((o) => o === 1), 'the ski trail is drawn after landing');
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
      assert.ok(info.chips > 0 && info.chips <= 8, `Lite particles: ${info.chips}`);
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('cancellation mid-animation: no .oc-beacon-transient nodes survive, and every WAAPI animation is canceled', async () => {
    await scrollTargetTo('target', 200);
    const animCount = await replay(() => {
      const el = document.querySelector('.oc-beacon-transient.oc-skijump');
      if (!el) return null;
      window.__skTestAnims = el.getAnimations({ subtree: true });
      return { n: window.__skTestAnims.length, listed: el.getAnimations({ subtree: true }).length };
    });
    assert.ok(animCount.n > 20, `every part, track, powder chunk, the actor and the box animate (${animCount.n})`);
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    const states = await page.evaluate(() => window.__skTestAnims.map((a) => a.playState));
    assert.ok(states.every((s) => s === 'idle'), `every animation must be canceled, got: ${[...new Set(states)].join(', ')}`);
    await page.evaluate(() => { delete window.__skTestAnims; });
  });

  test('every keyframe list ends at offset 1 so the held value never drifts back (WAAPI last-keyframe pitfall)', async () => {
    await scrollTargetTo('target', 200);
    await replayFrozen();
    const bad = await page.evaluate(() => {
      const out = [];
      document.querySelector('.oc-beacon-transient.oc-skijump').getAnimations({ subtree: true }).forEach((a) => {
        const kf = a.effect.getKeyframes();
        const last = kf[kf.length - 1];
        if (last.computedOffset !== 1) out.push(last.computedOffset);
      });
      return out;
    });
    assert.deepStrictEqual(bad, []);
    await cancelAndWaitClean();
  });

  test('a new search mid-animation leaves no stale skier behind', async () => {
    await scrollTargetTo('target', 200);
    await replay();
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type('frostline', { delay: 30 });
    await waitForMatchCount(page);
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient.oc-skijump').length <= 1, null, { timeout: POLL_TIMEOUT });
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

  test('Lite Mode, set for real through chrome.storage.sync: no ramp or approach, only the second half of the jump, four powder chunks, still a skier landing and standing', async () => {
    await scrollTargetTo('target', 300);
    try {
      const census = () => page.evaluate(() => ({
        ramp: document.querySelectorAll('[data-ski-ramp]').length, powder: document.querySelectorAll('[data-particle]').length,
        anims: document.querySelector('.oc-beacon-transient.oc-skijump').getAnimations({ subtree: true }).length,
        parts: document.querySelectorAll('[data-ski-part]').length,
      }));
      await replayFrozen();
      const full = await census();
      await seek(0);
      const fullStart = await geom();
      await cancelAndWaitClean();

      await setSettings({ performanceMode: true });
      await replayFrozen();
      const lite = await census();
      assert.strictEqual(lite.ramp, 0, 'no ramp');
      assert.strictEqual(lite.powder, 4, 'four powder chunks, six dropped');
      assert.strictEqual(full.powder, 10);
      assert.strictEqual(lite.parts, full.parts, 'the full figure stays');
      assert.ok(lite.anims < full.anims, 'fewer animations');
      await seek(0);
      const liteStart = await geom();
      assert.ok(liteStart.bottom < fullStart.bottom + 1 && Math.abs(liteStart.cx - fullStart.cx) > 20, 'Lite starts mid-jump (second half of the arc), not on the ramp');
      await seek(2000);
      const m = await measure('target');
      const end = await geom();
      assert.ok(Math.abs(end.bottom - m.bottom) <= 4, 'still lands and stands');
      await cancelAndWaitClean();
      await assertProtected('target', 'lite', 100);
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('Beacon Size S/M/L/XL, set for real through chrome.storage.sync: the rendered figure scales with it', async () => {
    async function figureWidth() {
      await replayFrozen();
      await seek(2000);
      return page.evaluate(() => document.querySelector('[data-ski-actor] > g').getBoundingClientRect().width);
    }
    await scrollTargetTo('target', 300);
    let current = 'm';
    try {
      const base = await figureWidth();
      const mHeight = (await geom()).height;
      for (const [size, factor] of [['l', 1.5], ['xl', 2.25]]) {
        current = size;
        await setSize(size);
        const w = await figureWidth();
        // The figure may shrink to fit its lane; it must never be larger than the Beacon Size factor allows.
        assert.ok(w > base * 1.15 && w <= base * factor + 4, `Beacon Size ${size}: width ${w} vs base ${base}`);
        assert.ok((await geom()).height > mHeight, `${size} taller than M`);
      }
    } finally {
      if (current !== 'm') await setSize('m');
      await cancelAndWaitClean();
    }
  });

  test('Animation Speed, set for real through chrome.storage.sync: every rendered WAAPI duration scales', async () => {
    async function renderedTimings() {
      await replayFrozen();
      return page.evaluate(collectAnimationTimings);
    }
    await scrollTargetTo('target', 200);
    let currentSpeed = 'normal';
    try {
      const base = await renderedTimings();
      assert.ok(base.length > 0 && base.every((t) => t.duration === DUR));
      for (const [speed, factor] of [['fast', 0.5], ['slow', 1.75]]) {
        currentSpeed = speed;
        await setVisionSettings({ animationSpeed: speed });
        const timings = await renderedTimings();
        assert.strictEqual(timings.length, base.length);
        timings.forEach((t, i) => {
          assert.ok(Math.abs(t.duration - base[i].duration * factor) <= 1, `${speed}: duration[${i}] ${t.duration} vs ${base[i].duration * factor}`);
        });
      }
    } finally {
      if (currentSpeed !== 'normal') await setVisionSettings({ animationSpeed: 'normal' });
      await cancelAndWaitClean();
    }
  });

  test('determinism and zero-rect guard: the effect never calls Math.random and its first statement is the zero-rect return', () => {
    const src = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
    const start = src.indexOf('function animateSkiJump(rect)');
    const end = src.indexOf('  // Companion overlay to drawActiveMatchLabel', start);
    assert.ok(start !== -1 && end > start);
    const body = src.slice(start, end);
    assert.ok(!/Math\.random/.test(body));
    assert.ok(/^function animateSkiJump\(rect\) \{\n    if \(!rect \|\| rect\.width === 0 \|\| rect\.height === 0\) return;\n/.test(body));
  });

  test('zero-size rect: returns before creating anything', async () => {
    // Rendered check: a match with no box (hidden) must not mount anything.
    await page.evaluate(() => { document.getElementById('target').style.display = 'none'; });
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient.oc-skijump').length), 0);
    await page.evaluate(() => { document.getElementById('target').style.display = ''; });
  });

  test('lifetime, unfrozen: the skier is mounted past 1s and gone only after its full duration, in Full and Lite', async () => {
    await scrollTargetTo('target', 200);
    try {
      for (const lite of [false, true]) {
        if (lite) await setSettings({ performanceMode: true });
        await evalInContentScript('window.__ocTest.cancelBeacons()');
        await page.keyboard.press('Enter');
        await page.waitForSelector(SKI, { state: 'attached', timeout: POLL_TIMEOUT });
        const t0 = Date.now();
        const mountedAt = {};
        for (const ms of [700, 1000, 1900]) {
          await new Promise((r) => setTimeout(r, Math.max(0, t0 + ms - Date.now())));
          mountedAt[ms] = await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient.oc-skijump').length);
        }
        await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
        const lifetime = Date.now() - t0;
        assert.deepStrictEqual(mountedAt, { 700: 1, 1000: 1, 1900: 1 }, `${lite ? 'Lite' : 'Full'}: mounted at 0.7s, 1s and 1.9s`);
        assert.ok(lifetime >= DUR - 100 && lifetime <= DUR + 500, `${lite ? 'Lite' : 'Full'}: lifetime ${lifetime}ms vs ${DUR}ms`);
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
      assert.strictEqual(keys.indexOf('skijump'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 0, 'absent from the picker while its pack is disabled');
      await closeSettings();

      await setSettings({ enabledPacks: ['winter'] });
      keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.notStrictEqual(keys.indexOf('skijump'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(EFFECT_ROW).count(), 1, 'present in the picker once its pack is enabled');
      await closeSettings();

      await setSettings({ effect: 'skijump', enabledPacks: [] });
      const stored = await evalInContentScript(
        "new Promise(function (r) { chrome.storage.sync.get('oc-settings', function (d) { r(d['oc-settings'].effect); }); })"
      );
      assert.strictEqual(stored, 'skijump', 'stored selection must not be rewritten when the pack is disabled');

      let info = await replay(() => (document.querySelector('.oc-beacon-transient') ? {
        mounted: !!document.querySelector('.oc-beacon-transient.oc-skijump'),
      } : null));
      assert.strictEqual(info.mounted, false, 'while the pack is disabled, the runtime fallback must not render the skier');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });

      await setSettings({ enabledPacks: ['winter'] });
      info = await replay(() => (document.querySelector('.oc-beacon-transient.oc-skijump') ? { mounted: true } : null));
      assert.strictEqual(info.mounted, true, 'the stored selection must be restored on re-enable');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    } finally {
      await setSettings({ enabledPacks: ['__oc_skijump_test_reset__'] });
      await setSettings({ effect: 'skijump', enabledPacks: ['winter'] });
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
    const variant = (await geom()).variant;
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
