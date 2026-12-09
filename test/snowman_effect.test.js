// Snowman Build beacon effect (oculist-3eed.3): the first Winter-pack effect. Three
// snowballs roll in and stack into a snowman who points at the match with a stick arm.
//
// Beats carrying a real risk, tested directly rather than just documented:
//
// 1. PROTECTED RECT (promotion contract rule 10), by RENDERING at Beacon Size M, L and XL:
//    getBoundingClientRect of every element the effect mounts, at sampled frames, never
//    intersects the match's glyph box, and the match rect shows zero painted-pixel delta.
//    (The recurring Halloween defect was Beacon Size scaling.)
// 2. DOCUMENT SPACE (rule 2): inline left/top carry the scroll offset, while the placement
//    decision (right, else left, else above, else suppressed) is made from the PRE-SCROLL
//    viewport rect.
// 3. PLACEMENT at each viewport edge, for three match shapes (short word, 40-character
//    phrase, phrase wrapped across two lines).
// 4. Lite Mode, toggled for real, drops the roll-in/stack/cap drop/puffs.
//
// Modeled on test/mummyunwrap_effect.test.js and test/trail_effect.test.js.

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { scrollPageTo, POLL_TIMEOUT, waitForCondition, waitForOverlayResizeSettled } = require('./helpers/wait');
const { collectAnimationTimings } = require('./helpers/waapi_timings');

const EXTENSION = path.resolve(__dirname, '../extension');

const PHRASE = 'snowmen roll three balls into one tower.';
const WRAPPED = 'snowflakes drift gently down';

// #target: margin-left 100 -> right placement. #edgeRight: against the right edge -> left
// placement. #edgeLeft: against the left edge -> right placement. #wideTarget: a 96px word
// that fits beside itself at 1200 wide but not at 460, so only "above" is left. #phrase and
// #wrapped are the other two match shapes (wrapped sits in a 130px column).
const PAGE = `<!doctype html><meta charset="utf-8">
<style>body { margin: 0; font: 16px/1.6 system-ui, sans-serif; padding: 40px; }</style>
<div style="height:60px"></div>
<div style="margin-left:100px;"><span id="topTarget">snowtop</span> filler</div>
<div style="height:1600px"></div>
<div style="margin-left:100px;"><span id="target">snowdrift</span> filler</div>
<div style="height:1000px"></div>
<div style="margin-left:1040px;white-space:nowrap;"><span id="edgeRight">snowshoes</span></div>
<div style="height:1000px"></div>
<div><span id="edgeLeft">frostline</span> filler</div>
<div style="height:1000px"></div>
<div style="margin-left:100px;"><span id="phrase">${PHRASE}</span> filler</div>
<div style="height:1000px"></div>
<div style="margin-left:100px;width:130px;"><span id="wrapped">${WRAPPED}</span></div>
<div style="height:1000px"></div>
<p style="font-size:96px;margin:0;"><span id="wideTarget">snowfall</span></p>
<div style="height:1600px"></div>`;

// A page with nothing wider than the viewport, so any horizontal overflow is the effect's.
const CLEAN_PAGE = `<!doctype html><meta charset="utf-8">
<style>body { margin: 0; font: 16px/1.6 system-ui, sans-serif; padding: 40px; }</style>
<div style="height:600px"></div>
<div id="moverRow"><span id="mover">snowcrest</span></div>
<div style="height:1200px"></div>
<p id="wideRow" style="font-size:96px;margin:0;"><span id="wideT">snowfall</span></p>
<div style="height:1600px"></div>`;

const TARGET_TERMS = {
  topTarget: 'snowtop', target: 'snowdrift', edgeRight: 'snowshoes', edgeLeft: 'frostline',
  phrase: PHRASE, wrapped: WRAPPED, wideTarget: 'snowfall',
};

const VIEWPORT = { width: 1200, height: 800 };
const INPUT = '#oc-wrap >> .oc-input';
const GEAR_BTN = '#oc-wrap >> button[title="Options"]';
const SETTINGS_PANEL = '#oc-wrap >> #oc-settings-panel';
const CAT_EFFECT_ROW = '#oc-wrap >> [data-oc-key="effect:snowman"]';

const DUR = 2600;
const SIZES = [['m', 1], ['l', 1.5], ['xl', 2.25]];
const SNOWMAN = '.oc-beacon-transient[data-snowman]';

describe('Snowman Build: a snowman is built beside the match and points at it', () => {
  let server, ctx, page, client, isolatedContextId, origin;

  before(async () => {
    assert.strictEqual(PHRASE.length, 40, 'fixture sanity: the phrase match is 40 characters');
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(req.url === '/clean' ? CLEAN_PAGE : PAGE);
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

    await setSettings({ effect: 'snowman', enabledPacks: ['winter'], scrollBehavior: 'instant' });

    await openFinder(page);
    await page.locator(INPUT).type('snowdrift', { delay: 30 });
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
      predicate || (() => (document.querySelector('.oc-beacon-transient[data-snowman]') ? true : null)),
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

  // Returns every place the effect's rendered paint enters the glyph box `m` at the current
  // (seeked) time: the wrapper and rig boxes (never rotated), plus every visible shape's outline,
  // sampled densely through getScreenCTM() (which includes every CSS transform above it) and
  // padded by half its stroke. A rotated element's own getBoundingClientRect is the rotated
  // bounding rectangle, which over-states a rolling ball (it reported a corner overlap that
  // the pixel test proves is not painted), so outline points are tested instead.
  function paintHits(m) {
    const hits = [];
    let shapes = 0;
    const inside = (x, y, pad) => x > m.left - pad && x < m.right + pad && y > m.top - pad && y < m.bottom + pad;
    document.querySelectorAll('.oc-beacon-transient[data-snowman]').forEach((root) => {
      // The wrapper and the rig carry no rotation, so their own rects are exact.
      [root, root.querySelector('[data-sm-part="rig"]')].forEach((box) => {
        const wr = box.getBoundingClientRect();
        if (wr.left < m.right && wr.right > m.left && wr.top < m.bottom && wr.bottom > m.top) hits.push((box.getAttribute('data-sm-part') || 'wrapper') + ' box');
      });
      root.querySelectorAll('path, circle').forEach((el) => {
        let o = 1;
        for (let n = el; n && n !== root.parentNode; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity);
        if (!(o > 0)) return;
        shapes++;
        const mat = el.getScreenCTM(), len = el.getTotalLength();
        const pad = (parseFloat(el.getAttribute('stroke-width')) || 0) / 2;
        const part = el.closest('[data-sm-part]');
        for (let k = 0; k <= 120; k++) {
          const pt = el.getPointAtLength(len * k / 120);
          const q = new DOMPoint(pt.x, pt.y).matrixTransform(mat);
          if (inside(q.x, q.y, pad)) { hits.push('<' + el.tagName + ' ' + (part ? part.getAttribute('data-sm-part') : '') + '> at ' + q.x.toFixed(1) + ',' + q.y.toFixed(1)); break; }
        }
      });
    });
    return { hits, shapes };
  }

  // Samples the whole effect against the glyph box of `id` at the current Beacon Size.
  async function assertProtected(id, label, step) {
    const m = await measure(id);
    await replayFrozen();
    let place;
    const hits = [];
    for (let t = 0; t <= DUR; t += step) {
      await seek(t);
      const res = await page.evaluate(paintHits, m);
      if (t < 2300) assert.ok(res.shapes > 0, `${label}: the effect painted shapes at t=${t}`);
      res.hits.forEach((h) => hits.push(`t=${t} ${h}`));
    }
    assert.deepStrictEqual(hits.slice(0, 12), [], `${label}: effect paint entered the glyph box ${JSON.stringify(m)}`);
    place = await page.evaluate(() => document.querySelector('.oc-beacon-transient[data-snowman]').getAttribute('data-snowman'));
    await cancelAndWaitClean();
    return place;
  }

  test('document-space correctness: on a scrolled page, the wrapper\'s inline left/top carry the scroll offset', async () => {
    try {
      await scrollTargetTo('target', 300);
      const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assert.ok(scroll.y > 0, `sanity check: page must actually be scrolled, got scrollY=${scroll.y}`);
      const m = await measure('target');
      const geom = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient[data-snowman]');
        if (!el) return null;
        return {
          left: el.style.left, top: el.style.top, height: el.style.height, position: el.style.position,
          events: el.style.pointerEvents, z: el.style.zIndex, cls: el.className, place: el.getAttribute('data-snowman'),
          parent: el.parentNode === document.documentElement,
        };
      });
      assert.strictEqual(geom.position, 'absolute');
      assert.strictEqual(geom.events, 'none');
      assert.strictEqual(geom.z, '2147483642');
      assert.ok(/\boc-beacon\b/.test(geom.cls) && /\boc-beacon-transient\b/.test(geom.cls));
      assert.ok(geom.parent, 'mounted on document.documentElement');
      assert.strictEqual(geom.place, 'right');
      assert.ok(Math.abs(parseFloat(geom.left) - (m.right + 8 + scroll.x)) <= 2, `style.left (${geom.left}) must include scrollX`);
      const expectedTop = m.bottom - parseFloat(geom.height) + scroll.y;
      assert.ok(Math.abs(parseFloat(geom.top) - expectedTop) <= 2, `style.top (${geom.top}) must include scrollY -- expected ~${expectedTop}`);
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
      const geom = await replay(() => {
        const el = document.querySelector('.oc-beacon-transient[data-snowman]');
        return el ? { left: el.style.left, top: el.style.top, height: el.style.height, scrollY: window.scrollY, place: el.getAttribute('data-snowman') } : null;
      });
      assert.strictEqual(geom.scrollY, 0, 'the effect fired with scrollY=0');
      assert.strictEqual(geom.place, 'right');
      assert.ok(Math.abs(parseFloat(geom.left) - (m.right + 8)) <= 2);
      assert.ok(Math.abs(parseFloat(geom.top) - (m.bottom - parseFloat(geom.height))) <= 2);
      await cancelAndWaitClean();
    } finally {
      await switchToTarget('target')();
      await scrollTargetTo('target', 200);
    }
  });

  test('right placement (default): mirrored rig, clears the glyph box by 8px, arm points back at the match, match DOM untouched', async () => {
    await scrollTargetTo('target', 200);
    const before = await page.evaluate(() => document.getElementById('target').outerHTML);
    const m = await measure('target');
    await replayFrozen();
    await seek(1500);
    const info = await page.evaluate(() => {
      const el = document.querySelector('[data-snowman]');
      const r = el.getBoundingClientRect();
      const arm = el.querySelector('[data-sm-part="arm"]').getBoundingClientRect();
      return {
        place: el.getAttribute('data-snowman'), left: r.left, bottom: r.bottom, cx: (r.left + r.right) / 2,
        armCx: (arm.left + arm.right) / 2, rig: el.querySelector('[data-sm-part="rig"]').style.transform,
        parts: Array.from(el.querySelectorAll('[data-sm-part]')).map((p) => p.getAttribute('data-sm-part')),
      };
    });
    assert.strictEqual(info.place, 'right');
    assert.strictEqual(info.rig, 'scaleX(-1)');
    assert.ok(Math.abs(info.left - (m.right + 8)) <= 1, `box left ${info.left} sits 8px off the glyph box (${m.right})`);
    assert.ok(Math.abs(info.bottom - m.bottom) <= 1, 'feet stand on the match baseline');
    assert.ok(info.armCx < info.cx, 'the pointing arm extends toward the match (left of centre)');
    for (const part of ['big', 'mid', 'small', 'trim', 'cap', 'arm']) assert.ok(info.parts.includes(part), `has ${part}`);
    const after = await page.evaluate(() => document.getElementById('target').outerHTML);
    assert.strictEqual(after, before, 'the match DOM must never be mutated');
    await cancelAndWaitClean();
  });

  test('left placement (fallback for a match at the right viewport edge), decided from the pre-scroll rect: unmirrored, arm points right', async () => {
    await useTarget('edgeRight', 200);
    const scrollY = await page.evaluate(() => window.scrollY);
    assert.ok(scrollY > 0, 'sanity check: scrolled page');
    const m = await measure('edgeRight');
    assert.ok(m.right + 8 + 80 > m.vw - 4, 'sanity check: no room on the right');
    await replayFrozen();
    await seek(1500);
    const info = await page.evaluate(() => {
      const el = document.querySelector('[data-snowman]');
      const r = el.getBoundingClientRect();
      const arm = el.querySelector('[data-sm-part="arm"]').getBoundingClientRect();
      return { place: el.getAttribute('data-snowman'), right: r.right, left: r.left, cx: (r.left + r.right) / 2, armCx: (arm.left + arm.right) / 2, rig: el.querySelector('[data-sm-part="rig"]').style.transform };
    });
    assert.strictEqual(info.place, 'left');
    assert.strictEqual(info.rig, '');
    assert.ok(Math.abs(m.left - info.right - 8) <= 1, `box right ${info.right} sits 8px off the glyph box (${m.left})`);
    assert.ok(info.left >= 4, 'stays on screen');
    assert.ok(info.armCx > info.cx, 'the pointing arm extends toward the match (right of centre)');
    await cancelAndWaitClean();
  });

  test('left viewport edge: a match against the left edge takes the right placement', async () => {
    await useTarget('edgeLeft', 200);
    const m = await measure('edgeLeft');
    assert.ok(m.left < 60, 'sanity check: match is against the left edge');
    const place = await assertProtected('edgeLeft', 'edgeLeft', 400);
    assert.strictEqual(place, 'right');
  });

  test('above placement (no side has room): box sits 8px above the match, on screen, arm points down at the match, in both mirror states', async () => {
    try {
      // 460: body left of the match, unmirrored. 400: body right of it, mirrored. 370: the
      // preferred shift would leave the viewport, so the side flips.
      for (const width of [460, 400, 370]) {
        await waitForOverlayResizeSettled(page, evalInContentScript, { width, height: 800 });
        await useTarget('wideTarget', 450);
        const m = await measure('wideTarget');
        assert.ok(m.left - 8 - 132 < 4 && m.right + 8 + 132 > m.vw - 4, `sanity check: neither side fits at ${width}`);
        await replayFrozen();
        await seek(1500);
        const info = await page.evaluate(() => {
          const el = document.querySelector('[data-snowman]');
          const r = el.getBoundingClientRect();
          const arm = el.querySelector('[data-sm-part="arm"]').getBoundingClientRect();
          const big = el.querySelector('[data-sm-part="big"]').getBoundingClientRect();
          const cap = el.querySelector('[data-sm-part="cap"]').getBoundingClientRect();
          return {
            place: el.getAttribute('data-snowman'), bottom: r.bottom, armCx: (arm.left + arm.right) / 2, armBottom: arm.bottom,
            mirrored: el.querySelector('[data-sm-part="rig"]').style.transform === 'scaleX(-1)',
            bodyL: Math.min(big.left, cap.left), bodyR: Math.max(big.right, cap.right), vw: window.innerWidth,
          };
        });
        assert.strictEqual(info.place, 'above', `width ${width}`);
        assert.ok(Math.abs(m.top - 8 - info.bottom) <= 1, `box bottom ${info.bottom} sits 8px above the match top ${m.top}`);
        assert.ok(info.bodyL >= 0 && info.bodyR <= info.vw, `the snowman's body stays on screen at width ${width}: ${info.bodyL}..${info.bodyR}`);
        // The arm leans from the body toward the match centre; the rig is mirrored when that is screen left.
        const mc = (m.left + m.right) / 2, bodyC = (info.bodyL + info.bodyR) / 2;
        assert.strictEqual(Math.sign(info.armCx - bodyC), Math.sign(mc - bodyC), `arm points at the match centre at width ${width}`);
        assert.strictEqual(info.mirrored, mc < bodyC, `rig mirrored iff the match centre is left of the body (width ${width})`);
        assert.ok(info.armBottom < m.top, 'the arm tip stays above the glyph box');
        await cancelAndWaitClean();
      }
    } finally {
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await scrollPageTo(page, 0);
    }
  });

  test('suppression: a match too close to the viewport top leaves no vertical room, nothing mounts, and the match is untouched', async () => {
    try {
      await useTarget('target', 20);
      const m = await measure('target');
      assert.ok(m.bottom < 82, `sanity check: the figure (>=56px) cannot fit above ${m.bottom}`);
      const before = await page.evaluate(() => document.getElementById('target').outerHTML);
      await evalInContentScript('window.__ocTest.cancelBeacons()');
      await page.keyboard.press('Enter');
      await new Promise((r) => setTimeout(r, 600));
      const mounted = await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient[data-snowman]').length);
      assert.strictEqual(mounted, 0, 'the snowman must be suppressed rather than leave the viewport');
      const after = await page.evaluate(() => document.getElementById('target').outerHTML);
      assert.strictEqual(after, before);
    } finally {
      await evalInContentScript('window.__ocTest.cancelBeacons()');
      await scrollTargetTo('target', 200);
    }
  });

  test('suppression: when the viewport is too narrow even for the above placement, nothing mounts', async () => {
    try {
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: 200, height: 800 });
      await setSize('xl');
      await useTarget('wideTarget', 450);
      await evalInContentScript('window.__ocTest.cancelBeacons()');
      await page.keyboard.press('Enter');
      await new Promise((r) => setTimeout(r, 600));
      const mounted = await page.evaluate(() => document.querySelectorAll('.oc-beacon-transient[data-snowman]').length);
      assert.strictEqual(mounted, 0);
    } finally {
      await evalInContentScript('window.__ocTest.cancelBeacons()');
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await scrollPageTo(page, 0);
    }
  });

  test('match shapes: a short word, a 40-character phrase and a phrase wrapped across two lines each get a snowman that clears the glyph box', async () => {
    for (const id of ['target', 'phrase', 'wrapped']) {
      await useTarget(id, 250);
      const m = await measure(id);
      if (id === 'wrapped') assert.ok(m.height > 40, `sanity check: the phrase wraps (height ${m.height})`);
      const place = await assertProtected(id, id, 300);
      assert.strictEqual(place, 'right', id);
    }
    await useTarget('target', 200);
  });

  test('protected rect at Beacon Size M, L and XL, by rendering: no effect element ever enters the glyph box, on the right, left and above placements', async () => {
    try {
      for (const [size] of SIZES) {
        await setSize(size);
        await useTarget('target', 300);
        assert.strictEqual(await assertProtected('target', `target@${size}`, 100), 'right');
        await useTarget('edgeRight', 300);
        assert.strictEqual(await assertProtected('edgeRight', `edgeRight@${size}`, 100), 'left');
      }
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: 460, height: 800 });
      for (const [size] of SIZES) {
        await setSize(size);
        await useTarget('wideTarget', 450);
        assert.strictEqual(await assertProtected('wideTarget', `wideTarget@${size}`, 50), 'above');
      }
    } finally {
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
      await scrollPageTo(page, 0);
    }
  });

  test('protected rect (pixels): the match rect shows zero painted-pixel delta at every sampled frame, at Beacon Size M and XL, beside and above', async () => {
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

      // The wide match at 460px takes the above placement; XL there is the tightest case.
      const scenarios = [
        { size: 'm', id: 'target', top: 300, width: 1200 },
        { size: 'xl', id: 'target', top: 300, width: 1200 },
        { size: 'xl', id: 'wideTarget', top: 450, width: 460 },
      ];
      // Every 200ms, plus every 25ms across the 100..250ms squash keyframes.
      const times = [];
      for (let t = 0; t <= DUR; t += 200) times.push(t);
      for (let t = 125; t <= 250; t += 25) times.push(t);
      times.sort((x, y) => x - y);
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
        await page.waitForFunction(() => document.querySelector('.oc-beacon-transient[data-snowman]'), null, { timeout: POLL_TIMEOUT });
        const place = await page.evaluate(() => document.querySelector('.oc-beacon-transient[data-snowman]').getAttribute('data-snowman'));
        assert.strictEqual(place, sc.id === 'wideTarget' ? 'above' : 'right');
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

  test('beat order (Full): rolls in, stacks big then middle then small, scarf and cap land, puffs burst, then the arm points', async () => {
    await scrollTargetTo('target', 200);
    await replayFrozen();
    const op = (part) => page.evaluate((p) => parseFloat(getComputedStyle(document.querySelector('[data-snowman] [data-sm-part="' + p + '"]')).opacity), part);
    const puffs = () => page.evaluate(() => Array.from(document.querySelectorAll('[data-particle]')).map((p) => parseFloat(getComputedStyle(p).opacity)));
    await seek(100);
    assert.ok((await op('big')) > 0 && (await op('mid')) === 0 && (await op('small')) === 0, 'only the big ball is on screen at 100ms');
    await seek(250);
    assert.ok((await op('mid')) > 0 && (await op('small')) === 0, 'middle ball arrives before the small one');
    await seek(500);
    assert.ok((await op('small')) > 0 && (await op('trim')) === 0 && (await op('arm')) === 0 && (await op('cap')) === 0);
    await seek(700);
    assert.ok((await op('trim')) === 1 && (await op('arm')) === 1, 'scarf and arm appear as the stack completes');
    assert.ok((await puffs()).every((o) => o > 0), 'puffs burst at the cap drop');
    await seek(1000);
    assert.ok((await puffs()).every((o) => o === 0), 'puffs are gone by 1s');
    assert.strictEqual(await op('cap'), 1);
    await seek(2500);
    assert.ok(parseFloat(await page.evaluate(() => getComputedStyle(document.querySelector('[data-snowman]')).opacity)) < 1, 'fades out at the end');
    await cancelAndWaitClean();
  });

  test('particle cap: at most 24 transient nodes count as particles in Full and 8 in Lite', async () => {
    await scrollTargetTo('target', 200);
    try {
      await replayFrozen();
      let info = await page.evaluate(() => ({ puffs: document.querySelectorAll('.oc-beacon-transient [data-particle]').length, transient: document.querySelectorAll('.oc-beacon-transient').length }));
      assert.ok(info.puffs > 0 && info.puffs <= 24, `Full particles: ${info.puffs}`);
      assert.strictEqual(info.transient, 1, 'one transient wrapper, not one per particle');
      await setSettings({ performanceMode: true });
      await replayFrozen();
      info = await page.evaluate(() => ({ puffs: document.querySelectorAll('.oc-beacon-transient [data-particle]').length }));
      assert.ok(info.puffs <= 8, `Lite particles: ${info.puffs}`);
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('cancellation mid-animation: no .oc-beacon-transient nodes survive, and every WAAPI animation is canceled', async () => {
    await scrollTargetTo('target', 200);
    const animCount = await replay(() => {
      const el = document.querySelector('.oc-beacon-transient[data-snowman]');
      if (!el) return null;
      window.__smTestAnims = el.getAnimations({ subtree: true });
      return window.__smTestAnims.length;
    });
    // big, mid, small, scarf, cap, 6 puffs, arm, upper, wrapper.
    assert.strictEqual(animCount, 14);
    await evalInContentScript('window.__ocTest.cancelBeacons()');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    const states = await page.evaluate(() => window.__smTestAnims.map((a) => a.playState));
    assert.ok(states.every((s) => s === 'idle'), `every animation must be canceled, got: ${[...new Set(states)].join(', ')}`);
    await page.evaluate(() => { delete window.__smTestAnims; });
  });

  test('a new search mid-animation leaves no stale snowman behind', async () => {
    await scrollTargetTo('target', 200);
    await replay();
    await page.locator(INPUT).fill('');
    await page.locator(INPUT).type('frostline', { delay: 30 });
    await waitForMatchCount(page);
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient[data-snowman]').length <= 1, null, { timeout: POLL_TIMEOUT });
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

  test('Lite Mode, set for real through chrome.storage.sync: no roll-in, no puffs; the finished snowman scales in, points and fades', async () => {
    await scrollTargetTo('target', 200);
    try {
      await setSettings({ performanceMode: true });
      await replayFrozen();
      const info = await page.evaluate(() => {
        const root = document.querySelector('[data-snowman]');
        return {
          total: root.getAnimations({ subtree: true }).length,
          puffs: root.querySelectorAll('[data-particle]').length,
          parts: Array.from(root.querySelectorAll('[data-sm-part]')).map((p) => p.getAttribute('data-sm-part')),
          bigAnims: root.querySelector('[data-sm-part="big"]').getAnimations().length,
          midAnims: root.querySelector('[data-sm-part="mid"]').getAnimations().length,
          end: Math.max(...root.getAnimations({ subtree: true }).map((a) => a.effect.getComputedTiming().endTime)),
        };
      });
      // cap, arm, upper, wrapper.
      assert.strictEqual(info.total, 4);
      assert.strictEqual(info.puffs, 0);
      assert.strictEqual(info.bigAnims + info.midAnims, 0, 'no roll-in or stack');
      for (const part of ['big', 'mid', 'small', 'trim', 'cap', 'arm']) assert.ok(info.parts.includes(part), `Lite keeps the ${part}`);
      assert.ok(info.end <= DUR + 1);
      await seek(0);
      const wrapAt = (t) => seek(t).then(() => page.evaluate(() => {
        const cs = getComputedStyle(document.querySelector('[data-snowman]'));
        return { o: parseFloat(cs.opacity), s: new DOMMatrix(cs.transform).a };
      }));
      let w = await wrapAt(0);
      assert.ok(w.o === 0 && Math.abs(w.s - 0.9) < 0.01, `starts faded and at 0.9 scale: ${JSON.stringify(w)}`);
      w = await wrapAt(800);
      assert.ok(w.o === 1 && Math.abs(w.s - 1) < 0.001, 'fully built by 800ms');
      const armAt = async (t) => { await seek(t); return page.evaluate(() => getComputedStyle(document.querySelector('[data-sm-part="arm"]')).transform); };
      assert.notStrictEqual(await armAt(300), await armAt(800), 'the arm points between 400 and 700ms');
      assert.strictEqual(await armAt(800), await armAt(1500), 'and then holds');
    } finally {
      await setSettings({ performanceMode: false });
      await cancelAndWaitClean();
    }
  });

  test('Beacon Size S/M/L/XL, set for real through chrome.storage.sync: the rendered figure scales with it', async () => {
    async function renderedHeight() {
      await replayFrozen();
      return page.evaluate(() => document.querySelector('[data-snowman]').getBoundingClientRect().height);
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
      assert.ok(base.length > 0);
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
    const start = src.indexOf('function animateSnowman(rect)');
    const end = src.indexOf('  // Companion overlay to drawActiveMatchLabel', start);
    assert.ok(start !== -1 && end > start);
    const body = src.slice(start, end);
    assert.ok(!/Math\.random/.test(body));
    assert.ok(/^function animateSnowman\(rect\) \{\n    if \(!rect \|\| rect\.width === 0 \|\| rect\.height === 0\) return;\n/.test(body));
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
      assert.strictEqual(keys.indexOf('snowman'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(CAT_EFFECT_ROW).count(), 0, 'absent from the picker while its pack is disabled');
      await closeSettings();

      await setSettings({ enabledPacks: ['winter'] });
      keys = await evalInContentScript('window.__ocTest.getAvailableEffectKeys()');
      assert.notStrictEqual(keys.indexOf('snowman'), -1);

      await openSettings();
      assert.strictEqual(await page.locator(CAT_EFFECT_ROW).count(), 1, 'present in the picker once its pack is enabled');
      await closeSettings();

      // The stored selection is NOT rewritten while the pack is disabled.
      await setSettings({ effect: 'snowman', enabledPacks: [] });
      const stored = await evalInContentScript(
        "new Promise(function (r) { chrome.storage.sync.get('oc-settings', function (d) { r(d['oc-settings'].effect); }); })"
      );
      assert.strictEqual(stored, 'snowman', 'stored selection must not be rewritten when the pack is disabled');

      let geom = await replay(() => (document.querySelector('.oc-beacon-transient') ? {
        mounted: !!document.querySelector('.oc-beacon-transient[data-snowman]'),
      } : null));
      assert.strictEqual(geom.mounted, false, 'while the pack is disabled, the runtime fallback must not render the snowman');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });

      await setSettings({ enabledPacks: ['winter'] });
      geom = await replay(() => (document.querySelector('.oc-beacon-transient[data-snowman]') ? { mounted: true } : null));
      assert.strictEqual(geom.mounted, true, 'the stored selection must be restored on re-enable');
      await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: POLL_TIMEOUT });
    } finally {
      await setSettings({ enabledPacks: ['__oc_snowman_test_reset__'] });
      await setSettings({ effect: 'snowman', enabledPacks: ['winter'] });
    }
  });

  test('Escape mid-animation closes the find bar and cancels the beacon: no .oc-beacon-transient remains', async () => {
    await switchToTarget('target')();
    await scrollTargetTo('target', 200);
    await replay();
    await page.waitForFunction(() => document.querySelector('.oc-beacon-transient[data-snowman]'), null, { timeout: POLL_TIMEOUT });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('.oc-beacon-transient').length === 0, null, { timeout: 1000 });
    assert.strictEqual(await page.evaluate(() => !!document.getElementById('oc-wrap')), false, 'Escape also tore down the find bar');
  });

  // The roll-in starts up to ~35 units past the box and transforms count toward scrollable
  // overflow, so a snowman placed with only its box in mind made the page scroll sideways for
  // the first ~400ms. Measured on a page with nothing else wide, a match placed so each
  // placement only just fits (1px of slack), at Beacon Size M and XL.
  test('scrollable overflow: documentElement.scrollWidth/scrollHeight never exceed their pre-effect baseline in any sampled frame, for right, left and above placements at M and XL, with the match near each edge', async () => {
    isolatedContextId = null;
    await page.goto(origin + 'clean');
    await waitForCondition(() => isolatedContextId, Boolean, { timeout: POLL_TIMEOUT, message: 'no content script context on /clean' });
    await openFinder(page);
    const measured = [];
    const failures = [];
    const rowOf = { mover: 'moverRow', wideT: 'wideRow' };

    async function scenario(label, size, scale, term, id, viewportW, placeFn, expected) {
      // viewportW is a number, or a function of the placed match (to make the right side just fail).
      await waitForOverlayResizeSettled(page, evalInContentScript, { width: typeof viewportW === 'number' ? viewportW : 1200, height: 800 });
      await setSize(size);
      await page.evaluate((r) => { document.getElementById(r).style.marginLeft = '0px'; }, rowOf[id]);
      await page.locator(INPUT).fill('');
      await page.locator(INPUT).type(term, { delay: 30 });
      await waitForMatchCount(page);
      await settleNavigation();
      const m0 = await measure(id);
      const k = Math.max(56, Math.min(140, 3.2 * Math.min(m0.height, 25.6 * (id === 'wideT' ? 6 : 1)))) * scale / 110;
      const ml = placeFn(m0, k) - m0.left;
      await page.evaluate(({ r, v }) => { document.getElementById(r).style.marginLeft = v + 'px'; }, { r: rowOf[id], v: ml });
      if (typeof viewportW === 'function') {
        const mp = await measure(id);
        await waitForOverlayResizeSettled(page, evalInContentScript, { width: viewportW(mp, k), height: 800 });
      }
      await scrollTargetTo(id, 400);
      const base = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
      await replayFrozen().catch(() => null);
      const place = await page.evaluate(() => { const e = document.querySelector('[data-snowman]'); return e ? e.getAttribute('data-snowman') : 'none'; });
      let maxW = base.w, maxH = base.h;
      for (let t = 0; t <= DUR; t += 50) {
        await seek(t);
        const cur = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
        maxW = Math.max(maxW, cur.w); maxH = Math.max(maxH, cur.h);
      }
      await cancelAndWaitClean();
      measured.push(`${label}: place=${place} baseline ${base.w}x${base.h}, max ${maxW}x${maxH}`);
      if (!expected.includes(place)) failures.push(`${label}: placement ${place}, expected one of ${expected}`);
      if (maxW > base.w || maxH > base.h) failures.push(`${label}: scrollable overflow grew from ${base.w}x${base.h} to ${maxW}x${maxH}`);
    }

    try {
      for (const [size, scale] of [['m', 1], ['xl', 2.25]]) {
        // Right: match right + 8 + box + roll-in reach lands 1px inside the viewport edge.
        await scenario(`right@${size}`, size, scale, 'snowcrest', 'mover', 1200, (m, k) => 1196 - 1 - 8 - 139 * k - m.width, ['right']);
        // The old fit counted only the box: a match placed where the box alone just fits must
        // not take the right placement, because the roll-in would overflow the page.
        await scenario(`right-box-only@${size}`, size, scale, 'snowcrest', 'mover', 1200, (m, k) => 1196 - 1 - 8 - 104 * k - m.width, ['left', 'above', 'none']);
        // Left: match left lands 1px past the roll-in reach at the left edge; the right side
        // is made to fail by narrowing the viewport.
        await scenario(`left@${size}`, size, scale, 'snowcrest', 'mover', (m, k) => Math.floor(m.right + 8 + 139 * k + 4) - 3, (m, k) => 4 + 8 + 139 * k + 1, ['left']);
        await scenario(`left-box-only@${size}`, size, scale, 'snowcrest', 'mover', (m, k) => Math.floor(m.right + 8 + 139 * k + 4) - 3, (m, k) => 4 + 8 + 104 * k + 1, ['above', 'none']);
        const wideW = size === 'm' ? 400 : 440;
        await scenario(`above-left-edge@${size}`, size, scale, 'snowfall', 'wideT', wideW, (m) => 40, ['above']);
        await scenario(`above-right-edge@${size}`, size, scale, 'snowfall', 'wideT', wideW, (m) => wideW - 6 - m.width, ['above']);
      }
      assert.deepStrictEqual(failures, []);
    } finally {
      console.log(measured.join('\n'));
      await setSize('m');
      await waitForOverlayResizeSettled(page, evalInContentScript, VIEWPORT);
    }
  });
});
