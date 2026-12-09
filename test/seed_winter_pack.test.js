// oculist-3eed.2: seedWinterPack() (extension/background.js) turns the Winter pack ON once,
// only for a user who has Halloween or Adventure on, and runs AFTER seedHalloweenPack so a
// fresh install or pre-1.8 upgrader (just given both) gets Winter too. Same harness as
// test/seed_halloween_pack.test.js. Case (e) is written first: a user who turned Winter off
// must not have it re-seeded by a later onInstalled (every extension update fires it).

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

function loadBackground({ backing, onTabsCreate, failWinterSet }) {
  const calls = { get: 0, set: 0 };
  let onInstalledListener = null;
  const noopEvent = () => ({ addListener: () => {} });

  // Node ships its own read-only `navigator` global; redefine (it's configurable) rather
  // than assign, same as settings_race.test.js.
  Object.defineProperty(global, 'navigator', {
    value: { hardwareConcurrency: 8 }, // >= 4: keeps the performanceMode branch out of scope
    configurable: true,
    writable: true,
  });

  // background.js loads settings-migration.js via importScripts() (real service worker
  // API, absent in Node) — stand in the same way settings_race.test.js does.
  global.self = global;
  global.importScripts = (file) => {
    require(path.join(__dirname, '../extension', file));
  };
  global.chrome = {
    runtime: {
      onInstalled: { addListener: (fn) => { onInstalledListener = fn; } },
      getURL: (p) => 'chrome-extension://test/' + p,
    },
    commands: { onCommand: noopEvent() },
    action: { setIcon: () => Promise.resolve() },
    scripting: { executeScript: () => Promise.resolve() },
    storage: {
      sync: {
        get: (key, cb) => {
          calls.get++;
          const snapshot = JSON.parse(JSON.stringify({ [key]: backing[key] }));
          setTimeout(() => cb(snapshot), 0);
        },
        set: (obj, cb) => {
          calls.set++;
          setTimeout(() => {
            if (failWinterSet && obj['oc-settings'] && obj['oc-settings'].seededWinterPack === true) {
              chrome.runtime.lastError = { message: 'Oculist test: simulated set() failure' };
              try { if (cb) cb(); } finally { delete chrome.runtime.lastError; }
              return;
            }
            Object.assign(backing, obj);
            if (cb) cb();
          }, 0);
        },
      },
      onChanged: noopEvent(),
    },
    tabs: {
      create: (opts) => {
        if (onTabsCreate) onTabsCreate();
        return opts;
      },
      query: (_q, cb) => { if (cb) cb([]); },
      onUpdated: noopEvent(),
      onActivated: noopEvent(),
    },
  };

  delete require.cache[require.resolve('../extension/background.js')];
  require('../extension/background.js');

  assert.ok(onInstalledListener, 'background.js should register a runtime.onInstalled listener');
  return { calls, fire: (details) => onInstalledListener(details) };
}

// Flushes the setTimeout(0) chain far enough for the three chained seed writes (blocklist,
// halloween, winter — each a get/mutate/confirming-get/set cycle) to fully settle. Generous on purpose:
// an under-count here would produce a flaky false pass reading pre-flush state, not a
// false failure, so there is no downside to more hops than strictly needed.
function flush(hops) {
  return new Promise((resolve) => {
    let remaining = hops;
    function step() {
      if (remaining-- <= 0) return resolve();
      setTimeout(step, 0);
    }
    step();
  });
}


const base = { seededDefaultBlocklist: true, disabledSites: [] };
const run = async (settings, reason = 'update', opts = {}) => {
  const backing = settings === undefined ? {} : { 'oc-settings': settings };
  const h = loadBackground({ backing, ...opts });
  h.fire({ reason });
  await flush(60);
  return { backing, ...h };
};

test('(e) a user who turned winter off keeps it off across a later update', async () => {
  const { backing, fire } = await run({ ...base });
  assert.deepStrictEqual(backing['oc-settings'].enabledPacks, ['halloween', 'adventure', 'winter']);
  backing['oc-settings'].enabledPacks = backing['oc-settings'].enabledPacks.filter((p) => p !== 'winter');
  fire({ reason: 'update' });
  await flush(60);
  assert.deepStrictEqual(backing['oc-settings'].enabledPacks, ['halloween', 'adventure']);
  assert.strictEqual(backing['oc-settings'].seededWinterPack, true);
});

test('(a) fresh install: halloween, adventure, winter on; both flags true', async () => {
  const { backing } = await run(undefined, 'install');
  const s = backing['oc-settings'];
  assert.deepStrictEqual(s.enabledPacks, ['halloween', 'adventure', 'winter']);
  assert.strictEqual(s.seededHalloweenPack, true);
  assert.strictEqual(s.seededWinterPack, true);
});

for (const [label, packs] of [['b', ['halloween']], ['c', ['adventure']]]) {
  test(`(${label}) already-seeded upgrade with ${packs[0]} on gets winter`, async () => {
    const { backing } = await run({ ...base, seededHalloweenPack: true, enabledPacks: packs.slice() });
    assert.deepStrictEqual(backing['oc-settings'].enabledPacks, [...packs, 'winter']);
    assert.strictEqual(backing['oc-settings'].seededWinterPack, true);
  });
}

test('(d) already-seeded upgrade with both packs off does not get winter, flag still set', async () => {
  const { backing } = await run({ ...base, seededHalloweenPack: true, enabledPacks: [] });
  assert.deepStrictEqual(backing['oc-settings'].enabledPacks, []);
  assert.strictEqual(backing['oc-settings'].seededWinterPack, true);
});

test('(f) pre-1.8 upgrade (no seededHalloweenPack, no packs): all three on', async () => {
  const { backing } = await run({ ...base, enabledPacks: [] });
  assert.deepStrictEqual(backing['oc-settings'].enabledPacks, ['halloween', 'adventure', 'winter']);
});

test('(g) enabledPacks stored as a string is replaced with an array, no throw', async () => {
  const pre = await run({ ...base, enabledPacks: 'not-an-array' });
  assert.deepStrictEqual(pre.backing['oc-settings'].enabledPacks, ['halloween', 'adventure', 'winter']);
  // Already-seeded halloween, so the rule alone decides: no halloween/adventure, no winter.
  const seeded = await run({ ...base, seededHalloweenPack: true, enabledPacks: 'not-an-array' });
  assert.deepStrictEqual(seeded.backing['oc-settings'].enabledPacks, []);
  assert.strictEqual(seeded.backing['oc-settings'].seededWinterPack, true);
});

test('(h) a failing winter write still lets onboarding finish and leaves seededWinterPack unset', async () => {
  let tabs = 0;
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.map(String).join(' '));
  try {
    const { backing } = await run({ ...base, seededHalloweenPack: true, enabledPacks: ['halloween'] }, 'install', {
      failWinterSet: true,
      onTabsCreate: () => { tabs++; },
    });
    assert.strictEqual(tabs, 1, 'onboarding must still open the welcome tab');
    assert.notStrictEqual(backing['oc-settings'].seededWinterPack, true);
    assert.ok(errors.some((m) => m.includes('seedWinterPack failed')), JSON.stringify(errors));
  } finally {
    console.error = origError;
  }
});

test('(i) other pack ids are preserved and order is unchanged', async () => {
  const { backing } = await run({ ...base, seededHalloweenPack: true, enabledPacks: ['seasonal', 'adventure'] });
  assert.deepStrictEqual(backing['oc-settings'].enabledPacks, ['seasonal', 'adventure', 'winter']);
});
