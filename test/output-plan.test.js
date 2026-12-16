import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_KEYMAP_CHARS, createPacer, graphemes, isNonAsciiCall, planCalls } from '../src/output-plan.js';

/**
 * Run a test body with a fake Steam UI window (and optionally SteamClient) installed.
 * @param {object} manager - VirtualKeyboardManager stand-in
 * @param {() => Promise<void>} body - Test body
 * @param {{client?: object, window?: object}} [extra] - SteamClient and window fields
 * @returns {Promise<void>} Resolves after the body
 * @example
 * await withManager(manager, async () => {});
 */
const withManager = async (manager, body, { client, window = {} } = {}) => {
  const saved = { store: globalThis.SteamUIStore, client: globalThis.SteamClient };
  globalThis.SteamUIStore = { WindowStore: { SteamUIWindows: [{ VirtualKeyboardManager: manager, ...window }] } };
  if (client) globalThis.SteamClient = client;
  try {
    await body();
  } finally {
    globalThis.SteamUIStore = saved.store;
    globalThis.SteamClient = saved.client;
  }
};

/**
 * Wait some milliseconds.
 * @param {number} ms - Delay
 * @returns {Promise<void>} Resolves after the delay
 * @example
 * await wait(10);
 */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('minimal mode: a run of non-ASCII text is one call (one keymap swap in gamescope)', () => {
  assert.deepEqual(planCalls([{ text: 'てすとです' }], { buffered: false }), ['てすとです']);
  assert.deepEqual(planCalls([{ text: '今日はいい天気' }], { buffered: false }), ['今日はいい天気']);
});

test('minimal mode: ASCII-only text stays one call per character', () => {
  assert.deepEqual(planCalls([{ text: 'hello ' }], { buffered: false }), ['h', 'e', 'l', 'l', 'o', ' ']);
  assert.deepEqual(planCalls([{ text: 'です。' }], { buffered: false }), ['です。']);
});

test('minimal mode: text mixing ASCII and non-ASCII is one call (no keymap round trips inside a commit)', () => {
  assert.deepEqual(planCalls([{ text: 'Aあいb' }], { buffered: false }), ['Aあいb']);
  assert.deepEqual(planCalls([{ text: '漢字2025年' }], { buffered: false }), ['漢字2025年']);
  assert.deepEqual(planCalls([{ text: 'ok' }, { text: 'です' }], { buffered: false }), ['o', 'k', 'です']);
});

test('minimal mode: a long commit is split into chunks of at most MAX_KEYMAP_CHARS characters, on grapheme bounds', () => {
  const long = 'あ'.repeat(MAX_KEYMAP_CHARS * 2 + 5);
  const calls = planCalls([{ text: long }], { buffered: false });
  assert.deepEqual(calls.map((c) => c.length), [MAX_KEYMAP_CHARS, MAX_KEYMAP_CHARS, 5]);
  assert.equal(calls.join(''), long);
  // A grapheme of two code points is never cut.
  const emoji = `${'あ'.repeat(MAX_KEYMAP_CHARS - 1)}👍🏽い`;
  assert.deepEqual(planCalls([{ text: emoji }], { buffered: false }), ['あ'.repeat(MAX_KEYMAP_CHARS - 1), '👍🏽い']);
  assert.equal(planCalls([{ text: 'あ'.repeat(MAX_KEYMAP_CHARS) }], { buffered: false }).length, 1);
});

test('keys stay separate calls, in order', () => {
  const ops = [{ key: 'Backspace' }, { key: 'Backspace' }, { text: 'はい' }, { key: 'Enter' }];
  assert.deepEqual(planCalls(ops, { buffered: false }), ['Backspace', 'Backspace', 'はい', 'Enter']);
});

test('buffered mode: one grapheme per call (the VR buffer moves its cursor by one per call)', () => {
  assert.deepEqual(planCalls([{ text: 'かんじ' }], { buffered: true }), ['か', 'ん', 'じ']);
  assert.deepEqual(planCalls([{ text: 'a👍🏽' }], { buffered: true }), ['a', '👍🏽']);
});

test('graphemes keep combined characters together', () => {
  assert.deepEqual(graphemes('が'), ['が']);
  assert.deepEqual(graphemes('が'), ['が']);
  assert.equal(graphemes('👍🏽').length, 1);
});

test('isNonAsciiCall: text with any non-ASCII character; key names, ASCII and chords are not', () => {
  assert.equal(isNonAsciiCall('漢字2025'), true);
  assert.equal(isNonAsciiCall('a'), false);
  assert.equal(isNonAsciiCall('Enter'), false);
  assert.equal(isNonAsciiCall({ keys: [[103, true]] }), false);
});

test('pacer: other output waits until settleMs after non-ASCII text; non-ASCII in a row does not', () => {
  let t = 1000;
  const pacer = createPacer({ now: () => t });
  assert.equal(pacer.waitBefore('Enter', 200), 0); // nothing sent yet
  assert.equal(pacer.sinceNonAscii(), null);
  pacer.sent('かんじ');
  t += 10;
  assert.equal(pacer.waitBefore('Enter', 200), 190);
  assert.equal(pacer.waitBefore('a', 200), 190);
  assert.equal(pacer.waitBefore({ keys: [[103, true]] }, 200), 190);
  assert.equal(pacer.waitBefore('です', 200), 0);
  assert.equal(pacer.waitBefore('Enter', 0), 0); // 0 turns waiting off
  assert.equal(pacer.waitBefore('Enter', -5), 0);
  assert.equal(pacer.sinceNonAscii(), 10);
  t += 300;
  assert.equal(pacer.waitBefore('Enter', 200), 0);
  pacer.sent('Enter'); // other calls do not move the clock
  assert.equal(pacer.waitBefore('Enter', 200), 0);
});

test('pacer: non-ASCII text waits until settleMs after other output (US keymap -> temporary keymap)', () => {
  let t = 0;
  const pacer = createPacer({ now: () => t });
  pacer.sent('かきくけこ');
  t += 200;
  assert.equal(pacer.waitBefore('a', 200), 0);
  pacer.sent('a');
  t += 10;
  assert.equal(pacer.waitBefore('かきくけこ', 200), 190);
  assert.equal(pacer.waitBefore('かきくけこ', 0), 0); // 0 turns waiting off
  t += 190;
  assert.equal(pacer.waitBefore('かきくけこ', 200), 0);
  pacer.sent('かきくけこ');
  t += 10;
  assert.equal(pacer.waitBefore('です', 200), 0); // the last call was non-ASCII: no switch
});

test('pacer: past MAX_KEYMAP_CHARS characters since gamescope last freed its keycodes, non-ASCII text waits too', () => {
  let t = 0;
  const pacer = createPacer({ now: () => t });
  pacer.sent('あ'.repeat(MAX_KEYMAP_CHARS));
  t += 5;
  assert.equal(pacer.waitBefore('い', 200), 195);
  t += 195;
  assert.equal(pacer.waitBefore('い', 200), 0);
  pacer.sent('い'.repeat(MAX_KEYMAP_CHARS - 4)); // counted from 0 again: gamescope has freed the keycodes
  t += 5;
  assert.equal(pacer.waitBefore('う'.repeat(4), 200), 0); // MAX_KEYMAP_CHARS in all: still fits
  pacer.sent('う'.repeat(4));
  t += 5;
  assert.equal(pacer.waitBefore('え', 200), 195);
  // A small settleMs still waits long enough for gamescope (100 ms) to free the keycodes.
  assert.equal(pacer.waitBefore('え', 20), 145);
  assert.equal(pacer.waitBefore('Enter', 20), 15);
});

test('createOutput: a commit is one HandleVirtualKeyDown call; buffered mode spaces graphemes in order', async () => {
  const { createOutput } = await import('../src/steam.js');
  const calls = [];
  const manager = { HandleVirtualKeyDown: (s) => calls.push(s), m_fnVROnTextEnteredOverride: () => {} };
  await withManager(manager, async () => {
    let buffered = false;
    const send = createOutput(() => ({ buffered, settleMs: 0 }));
    send([{ text: 'てすとです' }]);
    send([{ key: 'Backspace' }, { text: 'ok' }]);
    await wait(10);
    assert.deepEqual(calls, ['てすとです', 'Backspace', 'o', 'k']);
    calls.length = 0;
    buffered = true;
    send([{ text: 'かな' }]);
    send([{ text: 'だ' }]);
    await wait(200);
    assert.deepEqual(calls, ['か', 'な', 'だ']);
  });
});

test('createOutput: the Enter after a commit waits settleMs; settleMs 0 sends it at once', async () => {
  const { createOutput } = await import('../src/steam.js');
  const calls = [];
  const manager = { HandleVirtualKeyDown: (s) => calls.push([s, performance.now()]), m_fnVROnTextEnteredOverride: () => {} };
  await withManager(manager, async () => {
    let settleMs = 60;
    const send = createOutput(() => ({ buffered: false, settleMs }));
    send([{ text: 'てすとです' }, { key: 'Enter' }]);
    await wait(10);
    assert.deepEqual(calls.map(([s]) => s), ['てすとです']);
    await wait(100);
    assert.deepEqual(calls.map(([s]) => s), ['てすとです', 'Enter']);
    assert.ok(calls[1][1] - calls[0][1] >= 55);
    calls.length = 0;
    settleMs = 0;
    send([{ text: 'はい' }, { key: 'Enter' }]);
    await wait(10);
    assert.deepEqual(calls.map(([s]) => s), ['はい', 'Enter']);
  });
});

test('createOutput: the wait spans batches and chords, keeps the order, and never delays non-ASCII after non-ASCII', async () => {
  const { createOutput } = await import('../src/steam.js');
  const calls = [];
  const manager = { HandleVirtualKeyDown: (s) => calls.push(s), m_fnVROnTextEnteredOverride: () => {} };
  const client = { Input: { ControllerKeyboardSetKeyState: (code, down) => calls.push(`key ${code} ${down}`) } };
  await withManager(manager, async () => {
    const send = createOutput(() => ({ buffered: false, settleMs: 50 }));
    send([{ text: '漢字' }]);
    send([{ text: 'です' }]);
    send([{ keys: [[103, true], [25, true], [25, false], [103, false]] }]);
    send([{ text: 'ok' }]);
    await wait(10);
    assert.deepEqual(calls, ['漢字', 'です']);
    await wait(90);
    assert.deepEqual(calls, ['漢字', 'です', 'key 103 true', 'key 25 true', 'key 25 false', 'key 103 false', 'o', 'k']);
  }, { client });
});

test('createOutput: buffered mode is not paced after non-ASCII text', async () => {
  const { createOutput } = await import('../src/steam.js');
  const calls = [];
  const manager = { HandleVirtualKeyDown: (s) => calls.push(s), m_fnVROnTextEnteredOverride: () => {} };
  await withManager(manager, async () => {
    const send = createOutput(() => ({ buffered: true, settleMs: 1000 }));
    send([{ text: 'あ' }, { key: 'Enter' }]);
    await wait(100);
    assert.deepEqual(calls, ['あ', 'Enter']);
  });
});

test('createOutput: our calls report how long they waited and their mode to the recorder', async () => {
  const { createOutput, isOurCall, ourSendInfo } = await import('../src/steam.js');
  const seen = [];
  const manager = { HandleVirtualKeyDown: () => seen.push([isOurCall(), ourSendInfo()]), m_fnVROnTextEnteredOverride: () => {} };
  await withManager(manager, async () => {
    const mode = { buffered: false, exit: 'ControllerKeyboardSendText' };
    const send = createOutput(() => ({ buffered: false, settleMs: 30, mode }));
    send([{ text: 'かな' }, { key: 'Enter' }]);
    await wait(80);
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[0], [true, { waited: 0, mode }]);
    assert.equal(seen[1][0], true);
    assert.ok(seen[1][1].waited > 20 && seen[1][1].waited <= 30);
    assert.equal(ourSendInfo(), null);
  });
});

test('isForeignKeyboardTarget: open for another overlay than the Steam window', async () => {
  const { isForeignKeyboardTarget } = await import('../src/steam.js');
  const main = 'valve.steam.gamepadui.main';
  const app = { bIsOpen: true, sOverlayKey: 'gamescope.gamescope-0.window.72', unAppID: 0 };
  assert.equal(isForeignKeyboardTarget(app, main, undefined), true);
  assert.equal(isForeignKeyboardTarget({ ...app, sOverlayKey: main }, main, undefined), false);
  assert.equal(isForeignKeyboardTarget({ ...app, unAppID: 570 }, main, 570), false);
  assert.equal(isForeignKeyboardTarget({ ...app, sOverlayKey: '' }, main, undefined), false); // unknown: leave as is
  assert.equal(isForeignKeyboardTarget({ ...app, bIsOpen: false }, main, undefined), false);
  assert.equal(isForeignKeyboardTarget(null, main, undefined), false);
});

test('createOutput: Enter for another window skips a Steam UI field\'s Enter hook; its own field keeps it', async () => {
  const { createOutput } = await import('../src/steam.js');
  const calls = [];
  const manager = {
    HandleVirtualKeyDown: (s) => calls.push(['hvkd', s]),
    DispatchKeypress: (s) => calls.push(['dispatch', s]),
    m_fnVROnTextEnteredOverride: () => {},
    m_ActiveElementProps: { onEnterKeyPress: () => null },
  };
  await withManager(manager, async () => {
    let vrStatus = { bIsOpen: true, bMinimal: true, sOverlayKey: 'gamescope.gamescope-0.window.72', unAppID: 0 };
    const send = createOutput(() => ({ buffered: false, vrStatus, settleMs: 0 }));
    send([{ text: 'かんじ' }, { key: 'Enter' }]);
    await wait(20);
    assert.deepEqual(calls.splice(0), [['hvkd', 'かんじ'], ['dispatch', 'Enter']]);
    vrStatus = { ...vrStatus, sOverlayKey: 'valve.steam.gamepadui.main' };
    send([{ key: 'Enter' }]);
    await wait(20);
    assert.deepEqual(calls.splice(0), [['hvkd', 'Enter']]);
    manager.m_ActiveElementProps = null;
    vrStatus = { ...vrStatus, sOverlayKey: 'gamescope.gamescope-0.window.72' };
    send([{ key: 'Enter' }]);
    await wait(20);
    assert.deepEqual(calls.splice(0), [['hvkd', 'Enter']]);
  }, { window: { GetVROverlayKey: () => 'valve.steam.gamepadui.main' } });
});
