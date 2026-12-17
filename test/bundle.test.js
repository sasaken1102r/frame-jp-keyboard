import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { build } from 'esbuild';

// Exercise the same entry point and injector-visible API in both forms. The VM supplies only
// Steam's keyboard manager and the two CDP bindings; it never opens a real browser or sends input.
const exercise = async (code) => {
  const intervals = new Set();
  const requests = [];
  const updates = [];
  const voiceActions = [];
  const saved = new Map();
  const scope = createContext({
    console: { log() {}, warn() {} },
    performance, queueMicrotask, clearTimeout,
    setTimeout: (...args) => { const timer = setTimeout(...args); timer.unref(); return timer; },
    setInterval: (fn) => { intervals.add(fn); return fn; },
    clearInterval: (fn) => intervals.delete(fn),
    localStorage: { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    g_PopupManager: { GetPopupForVROverlayKey: () => null },
    SteamUIStore: { WindowStore: { SteamUIWindows: [{ VirtualKeyboardManager: { HandleVirtualKeyDown() {} } }] } },
  });
  scope.fjkUpdateBridge = (json) => updates.push(JSON.parse(json));
  scope.fjkVoice = (json) => voiceActions.push(JSON.parse(json));
  scope.fjkAnthy = (json) => {
    const request = JSON.parse(json);
    requests.push(request);
    queueMicrotask(() => scope.__fjkAnthyReply({
      id: request.id, ok: true, predictions: [],
      segments: [{ reading: request.reading, candidates: ['漢字', '感じ'] }],
    }));
  };
  runInContext(code, scope);
  await new Promise(setImmediate);
  const api = scope.__fjk;
  assert.equal(api.state, 'running');
  assert.equal(api.version, 'test');
  assert.equal(api.debug.capture(true), true);
  const keys = Object.keys(api).sort();
  const debugKeys = Object.keys(api.debug).sort();
  await api.debug.type('かんじ');
  await api.debug.key('space');
  await api.debug.select(0);
  const kana = api.debug.state().output;
  assert.ok(kana.some((op) => op.text === '漢字'));
  assert.ok(requests.some((r) => r.op === 'commit'));
  api.debug.page('qwerty');
  const english = await api.debug.english('Helo');
  assert.ok(english.suggestions.some((s) => s.text === 'Hello'));
  const index = english.suggestions.findIndex((s) => s.text === 'Hello');
  const accepted = await api.debug.suggestion(index);
  assert.equal(accepted.output.at(-1).text, 'Hello ');
  // Voice input: the injector's messages go to api.voice; ⏎ confirms through the normal output.
  api.voice.receive({ type: 'status', installed: true, freeBytes: 1e10 });
  api.voice.tapMic();
  api.voice.receive({ type: 'listening' });
  api.voice.receive({ type: 'text', text: '音声で' });
  api.voice.receive({ type: 'text', text: 'OK' });
  api.voice.tapStop();
  api.voice.receive({ type: 'done' });
  const voiced = (await api.debug.key('enter')).output;
  assert.equal(voiced.at(-1).text, '音声でOK');
  // Fixing the words in the confirm box: whatever is typed there never reaches the app; ⏎ (確定)
  // types the fixed words once, as one text.
  /**
   * Record one utterance and stop, ending in confirm.
   * @param {string} text - Utterance
   * @returns {void}
   * @example
   * speak('今日は。')
   */
  const speak = (text) => {
    api.voice.tapMic();
    api.voice.receive({ type: 'listening' });
    api.voice.receive({ type: 'text', text });
    api.voice.tapStop();
    api.voice.receive({ type: 'done' });
  };
  api.debug.page('kana');
  const sent = api.debug.state().output.length;
  speak('今夜は8字に集合。');
  await api.debug.voiceCaret(3); // after 今夜は
  await api.debug.key('modify'); // ゛ on a recognized character
  assert.equal(api.voice.view.confirm.text, '今夜ば8字に集合。');
  await api.debug.key('undo');
  await api.debug.voiceCaret(5); // after 字
  await api.debug.key('backspace');
  await api.debug.type('じ');
  await api.debug.key('space');
  await api.debug.select(1); // 感じ goes into the box at the caret
  await api.debug.key('left');
  await api.debug.key('right');
  await api.debug.key('space'); // a space typed into the box
  await api.debug.key('backspace');
  await api.debug.key('cut'); // acts on the app: ignored while confirming
  const boxed = api.voice.view.confirm;
  assert.equal(boxed.text, '今夜は8感じに集合。');
  assert.equal(boxed.caret, 6); // after 感じ
  assert.equal(api.debug.state().output.length, sent, 'nothing typed into the box reached the app');
  const fixed = (await api.debug.key('enter')).output.slice(sent);
  assert.equal(JSON.stringify(fixed), JSON.stringify([{ text: '今夜は8感じに集合。' }]));
  assert.equal(api.voice.phase, 'idle');
  api.debug.page('qwerty');
  speak('at eight. OK');
  await api.debug.voiceCaret(5, true); // a tap on "eight": after it, before "."
  const typedEnglish = await api.debug.english('y');
  assert.equal(typedEnglish.composing, '');
  assert.equal(typedEnglish.suggestions.length, 0);
  assert.equal(api.debug.state().output.length, sent + 1);
  const fixedEnglish = (await api.debug.key('enter')).output.slice(sent + 1);
  assert.equal(JSON.stringify(fixedEnglish), JSON.stringify([{ text: 'at eighty. OK' }]));
  speak('abc');
  const closed = (await api.debug.key('close')).output.slice(sent + 2);
  assert.equal(JSON.stringify(closed), JSON.stringify([{ key: 'VKClose' }]), 'closing the keyboard still reaches the app');
  api.voice.tapCancel();
  // ⏎ with a reading in the box commits the reading into the box; 取消 drops a reading typed there.
  api.debug.page('kana');
  speak('abc');
  await api.debug.type('か');
  await api.debug.key('enter');
  assert.equal(api.voice.view.confirm.text, 'abcか');
  await api.debug.type('き');
  await api.debug.voice('cancel');
  assert.equal(api.voice.phase, 'idle');
  assert.equal(api.debug.state().view.phase, 'idle');
  assert.equal(api.debug.state().output.length, sent + 3, 'nothing went to the app');
  // A reading typed before the mic goes to the app first.
  await api.debug.type('く');
  await api.debug.voice('mic');
  assert.equal(api.voice.phase, 'recording');
  assert.equal(api.debug.state().output.at(-1).text, 'く');
  await api.debug.voice('cancel');
  const voiceEdit = { boxed, fixed, fixedEnglish, closed };
  api.updater.tapIndicator();
  assert.equal(updates.at(-1).action, 'check');
  api.updater.receive({ source: 'check', forced: true, answer: { status: 'up-to-date' } });
  api.settings.flickThreshold = 31;
  api.setEnabled(false);
  assert.equal(JSON.parse(saved.get('fjk.settings')).flickThreshold, 31);
  runInContext(code, scope);
  assert.equal(api.state, 'uninstalled');
  assert.notEqual(scope.__fjk, api);
  assert.equal(scope.__fjk.settings.flickThreshold, 31);
  assert.equal(intervals.size, 1);
  scope.__fjk.uninstall();
  await Promise.resolve();
  assert.equal(scope.__fjk, undefined);
  assert.equal(intervals.size, 0);
  return JSON.parse(JSON.stringify({ keys, debugKeys, kana, english, accepted, updates, voiceActions, voiced, voiceEdit }));
};

test('minified bundle preserves the injector API, kana conversion, English suggestions and reinjection', async () => {
  const options = {
    entryPoints: ['src/main.js'], bundle: true, format: 'iife', target: 'chrome126',
    write: false, charset: 'utf8', legalComments: 'inline',
    define: { __FJK_VERSION__: JSON.stringify('test') },
  };
  const readable = (await build(options)).outputFiles[0].text;
  const minified = (await build({ ...options, minify: true })).outputFiles[0].text;
  const dictionary = await readFile(new URL('../src/data/words-en.js', import.meta.url), 'utf8');
  const notice = dictionary.match(/^\/\*![\s\S]*?\*\//)[0];
  assert.ok(minified.includes(notice), 'the complete dictionary copyright notice is retained');
  assert.deepEqual(await exercise(minified), await exercise(readable));
});
