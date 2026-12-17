import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { BOX_PASS_KEYS, createVoice, formatElapsed, joinUtterances, levelToBar, LEVEL_BARS, SPEECH_MIN_SAMPLES, SPEECH_RMS, wordCaret } from '../src/voice.js';

/** Controllers made by the current test, destroyed after it (their notice and recording timers). */
let made = [];
afterEach(() => {
  for (const voice of made) voice.destroy();
  made = [];
});

/**
 * Build a voice controller with a recording `send`, a recording `commit` and a fake clock.
 * @param {object} [options] - Options
 * @param {'ja'|'en'} [options.lang='ja'] - Language
 * @param {boolean} [options.available=true] - Whether the injector has fjkVoice
 * @param {boolean} [options.installed] - Answer the startup status with this (undefined = no answer)
 * @param {string} [options.language='auto'] - settings.voiceLanguage
 * @returns {{voice: ReturnType<typeof createVoice>, sent: object[], committed: string[], clock: {now: number}, state: {changes: number}}} Test rig
 * @example
 * const { voice, sent } = rig({ installed: true });
 */
const rig = ({ lang = 'ja', available = true, installed, language = 'auto' } = {}) => {
  const sent = [];
  const committed = [];
  const clock = { now: 1000 };
  const state = { changes: 0 };
  const voice = createVoice({
    lang, available,
    send: (m) => sent.push(m),
    commit: (text) => committed.push(text),
    onChange: () => { state.changes += 1; },
    getLanguage: () => language,
    now: () => clock.now,
  });
  made.push(voice);
  if (installed !== undefined) voice.receive({ type: 'status', installed, partialBytes: 0, totalBytes: 323_258_208, freeBytes: 8_100_000_000 });
  return { voice, sent, committed, clock, state };
};

/**
 * Record a session that ends in confirm with the given utterances.
 * @param {ReturnType<typeof rig>} r - Rig (model installed)
 * @param {string[]} texts - Utterances
 * @returns {void}
 * @example
 * recordAndConfirm(r, ['今日は。'])
 */
const recordAndConfirm = (r, texts) => {
  r.voice.tapMic();
  r.voice.receive({ type: 'listening' });
  for (const text of texts) r.voice.receive({ type: 'text', text });
  r.clock.now += 9000;
  r.voice.tapStop();
  r.voice.receive({ type: 'done' });
};

test('voice: joinUtterances adds one space between English words and sentences only', () => {
  assert.equal(joinUtterances(['Hello', 'world.']), 'Hello world.');
  assert.equal(joinUtterances(['Hello.', 'World']), 'Hello. World');
  assert.equal(joinUtterances(['so,', 'please']), 'so, please');
  assert.equal(joinUtterances(['OK!', '今日は']), 'OK!今日は');
  assert.equal(joinUtterances(['今日は', 'OK']), '今日はOK');
  assert.equal(joinUtterances(['version 2', '3 times']), 'version 2 3 times');
  assert.equal(joinUtterances(['今日は。', '明日も。']), '今日は。明日も。');
  assert.equal(joinUtterances(['', 'a', '']), 'a');
  assert.equal(joinUtterances([]), '');
});

test('voice: helpers format the elapsed time and map levels to bars', () => {
  assert.equal(formatElapsed(0), '0:00');
  assert.equal(formatElapsed(67_400), '1:07');
  assert.equal(levelToBar(0), 0);
  assert.equal(levelToBar(1), 1);
  assert.equal(levelToBar(0.1), 0.75);
  assert.equal(levelToBar(0.000_01), 0);
});

test('voice: without the fjkVoice binding nothing is shown or sent', () => {
  const { voice, sent } = rig({ available: false });
  assert.equal(voice.view.available, false);
  assert.equal(voice.phase, 'unavailable');
  voice.tapMic();
  voice.receive({ type: 'status', installed: true });
  assert.equal(voice.phase, 'unavailable');
  assert.deepEqual(sent, []);
});

test('voice: asks for the status at start; the badge shows only once the model is known to be missing', () => {
  const { voice, sent } = rig();
  assert.deepEqual(sent, [{ action: 'status' }]);
  assert.equal(voice.view.mic.badge, false);
  voice.receive({ type: 'status', installed: false, freeBytes: 8.1e9 });
  assert.equal(voice.phase, 'missing');
  assert.equal(voice.view.mic.badge, true);
  voice.receive({ type: 'status', installed: true });
  assert.equal(voice.phase, 'idle');
  assert.equal(voice.view.mic.badge, false);
});

test('voice: missing model -> prompt card -> later closes it', () => {
  const { voice, sent } = rig({ installed: false });
  voice.tapMic();
  assert.equal(voice.phase, 'prompt');
  assert.deepEqual(sent.at(-1), { action: 'status' }); // fresh free space
  const card = voice.view.card;
  assert.equal(card.kind, 'prompt');
  assert.equal(card.title, '音声入力を使う準備');
  assert.match(card.meta, /ダウンロード 323\u00a0MB ・ 空き 8\.1\u00a0GB ・ 使うメモリ 約 0\.5\u00a0GB/);
  assert.deepEqual(card.actions.map((a) => a.id), ['later', 'download']);
  assert.equal(voice.view.mic.state, 'open');
  voice.tapAction('later');
  assert.equal(voice.phase, 'missing');
  assert.equal(voice.view.card, null);
});

test('voice: download with progress, time left, closing the card and finishing', () => {
  const { voice, sent, clock } = rig({ installed: false });
  voice.tapMic();
  voice.tapAction('download');
  assert.deepEqual(sent.at(-1), { action: 'download' });
  assert.equal(voice.phase, 'downloading');
  voice.receive({ type: 'progress', doneBytes: 50_000_000, totalBytes: 323_000_000 });
  assert.equal(voice.view.card.kind, 'downloading');
  assert.equal(voice.view.card.remaining, '残り時間を計算中…'); // not enough samples yet
  clock.now += 2000;
  voice.receive({ type: 'progress', doneBytes: 70_000_000, totalBytes: 323_000_000 });
  const card = voice.view.card;
  assert.equal(card.progressText, '70 / 323 MB');
  assert.ok(Math.abs(card.progress - 70 / 323) < 1e-9);
  assert.equal(card.remaining, '残り 約 25 秒'); // 253 MB left at 10 MB/s
  assert.deepEqual(card.actions.map((a) => a.id), ['abort']);
  // The mic hides and shows the card; the download goes on.
  voice.tapMic();
  assert.equal(voice.view.card, null);
  assert.equal(voice.view.mic.badge, true);
  voice.tapMic();
  assert.equal(voice.view.card.kind, 'downloading');
  voice.receive({ type: 'installed' });
  assert.equal(voice.phase, 'ready');
  assert.equal(voice.view.card.kind, 'ready');
  assert.equal(voice.view.card.title, '音声入力が使えるようになりました');
  assert.equal(voice.view.mic.badge, false);
  voice.tapAction('dismiss');
  assert.equal(voice.phase, 'idle');
  assert.equal(voice.view.card, null);
});

test('voice: download error shows the reason and the resume point; again restarts', () => {
  const { voice, sent } = rig({ installed: false });
  voice.tapMic();
  voice.tapAction('download');
  voice.receive({ type: 'progress', doneBytes: 116_000_000, totalBytes: 323_258_208 });
  voice.receive({ type: 'error', code: 'network', during: 'download' });
  assert.equal(voice.phase, 'error');
  const card = voice.view.card;
  assert.equal(card.kind, 'error');
  assert.equal(card.danger, true);
  assert.match(card.body, /ネット/);
  assert.equal(card.meta, '続きから再開します（116 / 323 MB）');
  assert.deepEqual(card.actions.map((a) => a.id), ['close', 'again']);
  voice.tapAction('again');
  assert.equal(voice.phase, 'downloading');
  assert.deepEqual(sent.at(-1), { action: 'download' });
  voice.receive({ type: 'error', code: 'something-new', during: 'download' });
  assert.match(voice.view.card.body, /うまくいきません/);
  voice.tapAction('close');
  assert.equal(voice.phase, 'missing');
});

test('voice: aborting a download sends cancelDownload and ignores its late progress', () => {
  const { voice, sent } = rig({ installed: false });
  voice.tapMic();
  voice.tapAction('download');
  voice.tapAction('abort');
  assert.deepEqual(sent.at(-1), { action: 'cancelDownload' });
  assert.equal(voice.phase, 'missing');
  voice.receive({ type: 'progress', doneBytes: 1_000_000, totalBytes: 323_000_000 });
  voice.receive({ type: 'error', code: 'network', during: 'download' });
  assert.equal(voice.phase, 'missing');
  assert.equal(voice.view.card, null);
});

test('voice: a download already running (page re-injected) is followed with its card closed', () => {
  const { voice } = rig({ installed: false });
  voice.receive({ type: 'progress', doneBytes: 1_000_000, totalBytes: 323_000_000 });
  assert.equal(voice.phase, 'downloading');
  assert.equal(voice.view.card, null);
  voice.tapMic();
  assert.equal(voice.view.card.kind, 'downloading');
});

test('voice: recording -> stop -> done -> confirm -> commit through the output', () => {
  const r = rig({ installed: true, language: 'en' });
  r.voice.tapMic();
  assert.deepEqual(r.sent.at(-1), { action: 'start', language: 'en', session: 1 });
  assert.equal(r.voice.phase, 'recording');
  let view = r.voice.view;
  assert.equal(view.keysInert, true);
  assert.equal(view.keysDim, true);
  assert.equal(view.mic.state, 'rec');
  assert.equal(view.recording.title, '聞いています');
  assert.equal(view.recording.levels.length, LEVEL_BARS);
  r.voice.receive({ type: 'listening' });
  r.voice.receive({ type: 'level', rms: 0.1 });
  assert.equal(r.voice.view.recording.levels.at(-1), 0.75);
  r.voice.receive({ type: 'text', text: ' Hello ' });
  r.voice.receive({ type: 'text', text: 'world.' });
  r.voice.receive({ type: 'text', text: '   ' });
  assert.equal(r.voice.view.recording.text, 'Hello world.');
  r.clock.now += 7400;
  assert.equal(r.voice.view.recording.elapsed, '0:07');
  r.voice.tapStop();
  assert.deepEqual(r.sent.at(-1), { action: 'stop', session: 1 });
  assert.equal(r.voice.phase, 'stopping');
  assert.equal(r.voice.view.recording.stopping, true);
  r.voice.receive({ type: 'text', text: 'Bye' }); // the last words still arrive after 停止
  r.voice.receive({ type: 'done' });
  assert.equal(r.voice.phase, 'confirm');
  view = r.voice.view;
  assert.equal(view.confirm.text, 'Hello world. Bye');
  assert.equal(view.confirm.duration, '7 秒');
  assert.equal(view.enterLabel, '確定');
  assert.equal(view.keysInert, false); // confirming: the keys edit the box
  assert.equal(view.keysDim, false);
  assert.equal(r.voice.commit(), true);
  assert.deepEqual(r.committed, ['Hello world. Bye']);
  assert.equal(r.voice.phase, 'idle');
  assert.equal(r.voice.view.enterLabel, null);
  assert.equal(r.voice.commit(), false); // nothing more to commit
});

test('voice: cancel while recording, and while confirming', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  r.voice.receive({ type: 'text', text: 'a' });
  r.voice.tapCancel();
  assert.deepEqual(r.sent.at(-1), { action: 'cancel', session: 1 });
  assert.equal(r.voice.phase, 'idle');
  // Late messages of the cancelled recording change nothing.
  r.voice.receive({ type: 'text', text: 'late' });
  r.voice.receive({ type: 'done' });
  r.voice.receive({ type: 'cancelled' });
  assert.equal(r.voice.phase, 'idle');

  recordAndConfirm(r, ['今日は。']);
  assert.equal(r.voice.phase, 'confirm');
  const before = r.sent.length;
  r.voice.tapCancel();
  assert.equal(r.voice.phase, 'idle');
  assert.equal(r.sent.length, before); // nothing is running: nothing to tell the injector
  assert.deepEqual(r.committed, []);
});

test('voice: もう一度話す drops the words and records again (a new session)', () => {
  const r = rig({ installed: true });
  recordAndConfirm(r, ['一回目']);
  r.voice.tapRetry();
  assert.equal(r.voice.phase, 'recording');
  assert.deepEqual(r.sent.at(-1), { action: 'start', language: 'auto', session: 2 });
  assert.equal(r.voice.view.recording.text, '');
  // Messages tagged with the old session are dropped.
  r.voice.receive({ type: 'text', text: 'old', session: 1 });
  r.voice.receive({ type: 'text', text: 'new', session: 2 });
  assert.equal(r.voice.view.recording.text, 'new');
});

test('voice: the mic stops a recording; done without words returns to idle with a notice', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  r.voice.tapMic();
  assert.equal(r.voice.phase, 'stopping');
  r.voice.receive({ type: 'done' });
  assert.equal(r.voice.phase, 'idle');
  assert.equal(r.voice.view.card.kind, 'notice');
  assert.equal(r.voice.view.card.title, '声を聞き取れませんでした');
});

test('voice: done without 停止 (the injector stopped at its time limit) still confirms', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  r.voice.receive({ type: 'text', text: 'long talk' });
  r.voice.receive({ type: 'done' });
  assert.equal(r.voice.phase, 'confirm');
});

test('voice: recording errors show a short message and return to idle', () => {
  for (const [code, pattern] of [['mic', /マイク/], ['runtime', /音声認識/], ['busy', /ほかで/], ['weird', /うまくいきません/]]) {
    const r = rig({ installed: true });
    r.voice.tapMic();
    r.voice.receive({ type: 'error', code, during: 'record' });
    assert.equal(r.voice.phase, 'idle');
    assert.equal(r.voice.view.card.kind, 'notice');
    assert.match(r.voice.view.card.title, pattern);
    assert.equal(r.voice.view.keysInert, false);
  }
});

test('voice: closing the keyboard cancels a recording, drops unconfirmed words and closes cards', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  r.voice.closeKeyboard();
  assert.equal(r.voice.phase, 'idle');
  assert.equal(r.sent.at(-1).action, 'cancel');

  recordAndConfirm(r, ['words']);
  r.voice.closeKeyboard();
  assert.equal(r.voice.phase, 'idle');
  assert.deepEqual(r.committed, []);

  const m = rig({ installed: false });
  m.voice.tapMic();
  m.voice.closeKeyboard();
  assert.equal(m.voice.phase, 'missing');
});

test('voice: a removed model (status not installed) brings the badge back', () => {
  const r = rig({ installed: true });
  r.voice.receive({ type: 'status', installed: false });
  assert.equal(r.voice.phase, 'missing');
  assert.equal(r.voice.view.mic.badge, true);
});

test('voice: an unknown recognition language setting falls back to auto', () => {
  const r = rig({ installed: true, language: 'fr' });
  r.voice.tapMic();
  assert.equal(r.sent.at(-1).language, 'auto');
});

test('voice: English strings are used when lang is "en"', () => {
  const r = rig({ lang: 'en', installed: false });
  r.voice.tapMic();
  assert.equal(r.voice.view.card.title, 'Set up voice input');
  assert.match(r.voice.view.card.meta, /Download 323\u00a0MB/);
  const e = rig({ lang: 'en', installed: true });
  e.voice.tapMic();
  assert.equal(e.voice.view.recording.title, 'Listening');
});

test('voice: malformed messages are ignored rather than throwing', () => {
  const r = rig({ installed: true });
  assert.doesNotThrow(() => r.voice.receive(null));
  assert.doesNotThrow(() => r.voice.receive({}));
  assert.doesNotThrow(() => r.voice.receive({ type: 'progress' }));
  assert.doesNotThrow(() => r.voice.receive({ type: 'nope' }));
  assert.equal(r.voice.phase, 'idle');
});

test('voice: destroy stops a recording', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  r.voice.destroy();
  assert.equal(r.sent.at(-1).action, 'cancel');
});

test('voice: status with downloading: true follows a download that already runs', () => {
  const { voice } = rig({ installed: false });
  voice.receive({ type: 'status', installed: false, downloading: true, partialBytes: 50_000_000, totalBytes: 328_012_143 });
  assert.equal(voice.phase, 'downloading');
  assert.equal(voice.view.card, null);
  voice.tapMic();
  assert.equal(voice.view.card.progressText, '50 / 328 MB');
});

test('voice: the answer to a status asked before 「ダウンロード」 does not end the download', () => {
  const { voice } = rig({ installed: false });
  voice.tapMic(); // asks for status
  voice.tapAction('download'); // before the answer arrives
  voice.receive({ type: 'status', installed: false, downloading: false, totalBytes: 328_012_143 });
  assert.equal(voice.phase, 'downloading');
  assert.equal(voice.view.card.kind, 'downloading');
  // A later status saying nothing runs (the injector restarted) does.
  voice.receive({ type: 'status', installed: false, downloading: false, partialBytes: 9_000_000, totalBytes: 328_012_143 });
  assert.equal(voice.phase, 'missing');
});

test('voice: cancelled for a download never ends a recording', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  r.voice.receive({ type: 'cancelled', during: 'download' });
  assert.equal(r.voice.phase, 'recording');
  r.voice.receive({ type: 'cancelled', during: 'record', session: 1 });
  assert.equal(r.voice.phase, 'idle');
});

test('voice: before the injector says, the download size is the three files together (328 MB)', () => {
  const { voice } = rig();
  voice.tapMic();
  assert.match(voice.view.card.meta, /328\u00a0MB/);
});

test('voice: after a stopped download the prompt says how much is left and that it resumes', () => {
  const { voice } = rig({ installed: false });
  voice.receive({ type: 'status', installed: false, downloading: false, partialBytes: 179_689_744, totalBytes: 323_258_208, freeBytes: 8e9 });
  voice.tapMic();
  assert.match(voice.view.card.meta, /^残り 144\u00a0MB（続きから） ・ 空き 8\.0\u00a0GB/);
  const en = rig({ lang: 'en', installed: false });
  en.voice.receive({ type: 'status', installed: false, partialBytes: 179_689_744, totalBytes: 323_258_208 });
  en.voice.tapMic();
  assert.match(en.voice.view.card.meta, /^144\u00a0MB left \(resumes where it stopped\)/);
});

test('voice: a resumed download estimates the time left from new bytes only, after a second of data', () => {
  const { voice, clock } = rig({ installed: false });
  voice.receive({ type: 'status', installed: false, partialBytes: 179_000_000, totalBytes: 329_000_000 });
  voice.tapMic();
  voice.tapAction('download');
  // The first progress already holds the .part bytes; then the connection takes a while.
  voice.receive({ type: 'progress', doneBytes: 179_000_000, totalBytes: 329_000_000 });
  clock.now += 250;
  voice.receive({ type: 'progress', doneBytes: 179_000_000, totalBytes: 329_000_000 });
  clock.now += 750;
  voice.receive({ type: 'progress', doneBytes: 179_000_000, totalBytes: 329_000_000 });
  assert.equal(voice.view.card.remaining, '残り時間を計算中…');
  // Data flows at 30 MB/s: under a second of it is not enough for an estimate.
  clock.now += 500;
  voice.receive({ type: 'progress', doneBytes: 194_000_000, totalBytes: 329_000_000 });
  assert.equal(voice.view.card.remaining, '残り時間を計算中…');
  clock.now += 500;
  voice.receive({ type: 'progress', doneBytes: 209_000_000, totalBytes: 329_000_000 });
  assert.equal(voice.view.card.remaining, '残り 約 4 秒'); // 120 MB left at 30 MB/s
});

test('voice: speech after the last text marks the words as pending until the next text', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  const level = (rms) => r.voice.receive({ type: 'level', rms });
  assert.equal(r.voice.view.recording.pending, false);
  // Room noise and short sounds do not count.
  for (let i = 0; i < 10; i += 1) level(0.005);
  level(0.1);
  level(0.1);
  level(0.003); // the run breaks
  assert.equal(r.voice.view.recording.pending, false);
  for (let i = 0; i < SPEECH_MIN_SAMPLES - 1; i += 1) level(SPEECH_RMS);
  assert.equal(r.voice.view.recording.pending, false);
  level(SPEECH_RMS);
  assert.equal(r.voice.view.recording.pending, true);
  // Silence afterwards keeps it: those words are still on their way.
  level(0.001);
  assert.equal(r.voice.view.recording.pending, true);
  r.voice.receive({ type: 'text', text: '今日は。' });
  assert.equal(r.voice.view.recording.pending, false);
  // A run cut by the text does not carry over.
  level(0.1);
  level(0.1);
  r.voice.receive({ type: 'text', text: 'はい。' });
  level(0.1);
  assert.equal(r.voice.view.recording.pending, false);
});

test('voice: after 停止 the title says transcribing, the bars stand still and nothing is pending', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  for (let i = 0; i < 5; i += 1) r.voice.receive({ type: 'level', rms: 0.1 });
  assert.equal(r.voice.view.recording.pending, true);
  r.voice.tapStop();
  const before = r.voice.view.recording.levels;
  r.voice.receive({ type: 'level', rms: 0.3 });
  const view = r.voice.view.recording;
  assert.equal(view.title, '文字にしています');
  assert.deepEqual(view.levels, before);
  assert.equal(view.pending, false);
  const en = rig({ lang: 'en', installed: true });
  en.voice.tapMic();
  en.voice.tapStop();
  assert.equal(en.voice.view.recording.title, 'Transcribing');
});

test('voice: a new recording starts with nothing pending', () => {
  const r = rig({ installed: true });
  r.voice.tapMic();
  r.voice.receive({ type: 'text', text: 'a' });
  for (let i = 0; i < 5; i += 1) r.voice.receive({ type: 'level', rms: 0.1 }); // pending, then 停止
  r.voice.tapStop();
  r.voice.receive({ type: 'done' });
  r.voice.tapRetry();
  assert.equal(r.voice.view.recording.pending, false);
});

test('voice: the confirm box takes edits at the caret; only closing the keyboard is handed back', () => {
  const r = rig({ installed: true });
  recordAndConfirm(r, ['今夜は8字に', '集合。']);
  let conf = r.voice.view.confirm;
  assert.equal(conf.text, '今夜は8字に集合。');
  assert.equal(conf.caret, 9); // waiting at the end, not drawn yet
  assert.equal(conf.caretShown, false);
  assert.equal(conf.editHint, '文字をタップしてキーで直せます');
  assert.equal(conf.hintQwerty, '⏎「確定」で入力');
  assert.equal(r.voice.beforeCaret, '今夜は8字に集合。');
  r.voice.setCaret(5); // after 字
  assert.equal(r.voice.view.confirm.caretShown, true);
  assert.equal(r.voice.beforeCaret, '今夜は8字');
  const rest = r.voice.edit([{ key: 'Backspace' }, { text: '時' }, { key: 'Enter' }, { key: 'ArrowUp' }, { keys: [[17, true]] }]);
  assert.deepEqual(rest, []); // ⏎, ↑ and chords never reach the app from here
  assert.equal(r.voice.view.confirm.text, '今夜は8時に集合。');
  r.voice.edit([{ key: 'ArrowLeft' }, { key: 'ArrowLeft' }, { key: 'ArrowLeft' }, { key: 'ArrowLeft' }, { key: 'ArrowLeft' }, { key: 'ArrowLeft' }]);
  assert.equal(r.voice.view.confirm.caret, 0); // moves past the start are dropped
  r.voice.edit([{ key: 'Backspace' }]);
  assert.equal(r.voice.view.confirm.text, '今夜は8時に集合。');
  assert.deepEqual(r.voice.edit([{ key: 'VKClose' }]), [{ key: 'VKClose' }]);
  assert.deepEqual(BOX_PASS_KEYS, ['VKClose', 'VKDone']);
  r.voice.setCaret(99);
  conf = r.voice.view.confirm;
  assert.equal(conf.caret, conf.text.length); // clamped
  r.voice.setCaret(-3);
  assert.equal(r.voice.view.confirm.caret, 0);
  assert.equal(r.voice.take(), '今夜は8時に集合。');
  assert.equal(r.voice.phase, 'idle');
  assert.deepEqual(r.committed, []); // take() leaves the typing to the caller
  assert.equal(r.voice.take(), '');
  assert.deepEqual(r.voice.edit([{ text: 'x' }]), [{ text: 'x' }]); // not confirming: untouched
});

test('voice: an edited box is what 確定 types; 取消, もう一度話す and closing drop the edits', () => {
  const r = rig({ installed: true });
  recordAndConfirm(r, ['Hello world.']);
  r.voice.edit([{ key: 'Backspace' }, { text: '!' }]);
  assert.equal(r.voice.commit(), true);
  assert.deepEqual(r.committed, ['Hello world!']);
  recordAndConfirm(r, ['abc']);
  r.voice.edit([{ key: 'Backspace' }, { key: 'Backspace' }, { key: 'Backspace' }]);
  assert.equal(r.voice.commit(), false); // everything deleted: nothing to type
  assert.equal(r.voice.phase, 'idle');
  recordAndConfirm(r, ['abc']);
  r.voice.edit([{ text: 'd' }]);
  r.voice.tapRetry();
  assert.equal(r.voice.phase, 'recording');
  r.voice.receive({ type: 'text', text: 'new' });
  r.voice.receive({ type: 'done' });
  assert.equal(r.voice.view.confirm.text, 'new');
  assert.equal(r.voice.view.confirm.caretShown, false);
  r.voice.closeKeyboard();
  assert.equal(r.voice.phase, 'idle');
  recordAndConfirm(r, ['xyz']);
  r.voice.setCaret(1);
  r.voice.tapCancel();
  assert.equal(r.voice.phase, 'idle');
  assert.equal(r.voice.view.confirm, null);
  assert.equal(r.voice.beforeCaret, '');
  assert.deepEqual(r.committed, ['Hello world!']);
});

test('voice: a word tap in the English box puts the caret after the word, a second tap before it', () => {
  const text = "Let's meet at eight. Bring snacks, OK";
  assert.equal(wordCaret(text, 15, null), 19); // "eight." -> after "eight", before "."
  assert.equal(wordCaret(text, 15, 19), 14); // tapped again -> before "eight"
  assert.equal(wordCaret(text, 14, 14), 19); // and back after it
  assert.equal(wordCaret(text, 31, null), 33); // "snacks," -> before ","
  assert.equal(wordCaret(text, 13, null), 13); // a space: at the space
  assert.equal(wordCaret(text, 36, null), 37); // the last word
  assert.equal(wordCaret(text, 99, 3), 37); // past the end
  assert.equal(wordCaret('. . .', 2, null), 3); // punctuation alone keeps its end
  const r = rig({ installed: true, lang: 'en' });
  recordAndConfirm(r, ['at eight. OK']);
  assert.equal(r.voice.view.confirm.editHintQwerty, 'Tap a word for the cursor, ← → for one letter');
  r.voice.tapWord(10); // "OK": the caret waits unseen at the end, so the first tap still lands after it
  assert.equal(r.voice.view.confirm.caret, 12);
  r.voice.tapWord(10);
  assert.equal(r.voice.view.confirm.caret, 10);
  r.voice.tapWord(5);
  assert.equal(r.voice.view.confirm.caret, 8);
});
