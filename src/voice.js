// State machine behind voice input (the mic button, recording, confirm and the model download), drawn
// by ui.js. DOM-free (pure logic plus the `send` / `commit` side effects), so it is unit-testable
// without a popup document; built like update.js.
//
// Talks to the injector (frame_jp_keyboard_injector.py) over the CDP binding it adds with
// Runtime.addBinding: we call window.fjkVoice(json) with an action, and the injector calls
// window.__fjk.voice.receive(message) back (see main.js). Recognition runs on the Frame only;
// docs/voice-input-design_2026-12-16_21-29-29.md §4 is the protocol, §6 this page's behavior.
//
// Phases:
//   unavailable  the injector is too old (no fjkVoice binding): no mic at all
//   missing      the model is not downloaded (or not known yet); the mic shows a download badge
//   prompt       the "set up voice input" card is open
//   downloading  the model is being downloaded (its card can be closed; the download goes on)
//   error        the download failed; its card is open
//   ready        the download just finished; a short notice, then idle
//   idle         ready to record
//   recording    listening; the words arrive one utterance at a time
//   stopping     停止 was pressed; waiting for the last words and `done`
//   confirm      all words are in, in an editable box (a caret; main.js routes the keys' output here
//                instead of to the app); ⏎ (確定) types the box, もう一度話す records again, 取消 drops it
import { applyOps, EMPTY_MIRROR, mirrorOf, mirrorText } from './mirror.js';
import { VOICE_STRINGS } from './voice-strings.js';

/** How long the "ready" and error notices stay up before they clear themselves. */
export const NOTICE_MS = 5000;
/** Level bars kept for the recording view (10 per second from the injector). */
export const LEVEL_BARS = 28;
/**
 * The download's size when the injector has not said yet: the runtime, the model and the VAD
 * (3,515,311 + 323,258,208 + 1,238,624 B). The injector's totalBytes is what is still missing.
 */
export const DEFAULT_TOTAL_BYTES = 328_012_143;
/**
 * RMS above which a level counts as speech, for the "not written yet" dots (view.recording.pending).
 * 0.02 is about -34 dB: on levelToBar's -50..-10 dB scale a bar of 0.4, above the room noise a
 * headset mic picks up (around -50 to -45 dB, the empty end of the bars) and below quiet speech
 * (the injector measures speech at about 0.01..0.3 RMS, so soft words near 0.01 do not count:
 * only voice the recognizer will surely turn into text).
 */
export const SPEECH_RMS = 0.02;
/**
 * Consecutive speech levels (10 per second from the injector) that mark words still waiting to be
 * written: 3 = 0.3 s, longer than a click or a breath.
 */
export const SPEECH_MIN_SAMPLES = 3;
/** Keys the confirm box applies to its words (everything else typed there is text). */
const BOX_KEYS = new Set(['Backspace', 'ArrowLeft', 'ArrowRight']);
/** Keys that still reach the app while the box is open: closing the keyboard. */
export const BOX_PASS_KEYS = Object.freeze(['VKClose', 'VKDone']);
/** Punctuation that a word tap in the English box stops in front of ("eight." -> after "eight"). */
const WORD_TAIL = /[.,!?;:]+$/;
/** Progress samples older than this are not used for the time-left estimate. */
const RATE_WINDOW_MS = 5000;
/** The time left is shown once the estimate rests on at least this much time. */
const RATE_MIN_MS = 1000;

/**
 * @typedef {object} VoiceAction
 * @property {string} id - Action id: later / download / abort / close / again
 * @property {string} label - Button label
 * @property {boolean} [primary] - Accent button
 */

/**
 * @typedef {object} VoiceCard
 * @property {'prompt'|'downloading'|'error'|'ready'|'notice'} kind - Card layout
 * @property {string} title - Main line
 * @property {string} [body] - Paragraph under the title
 * @property {string} [bodyQwerty] - Paragraph under the title on the full-width pages, when it differs
 * @property {string} [meta] - Small grey line (sizes, resume point)
 * @property {number} [progress] - Download progress 0..1 (downloading)
 * @property {string} [progressText] - "116 / 323 MB" (downloading)
 * @property {string} [remaining] - "残り 約 40 秒" ("残り時間を計算中…" while unknown)
 * @property {string} [hint] - Small hint line
 * @property {boolean} [danger] - Draw the title in the error colour
 * @property {VoiceAction[]} actions - Buttons, left to right
 */

/**
 * @typedef {object} VoiceRecordingView
 * @property {boolean} stopping - 停止 was pressed; waiting for the last words
 * @property {string} title - "聞いています" or "文字にしています" (ui.js adds animated dots while stopping)
 * @property {string} elapsed - Recording time, "m:ss"
 * @property {number[]} levels - Bar heights 0..1, oldest first (LEVEL_BARS long; frozen after 停止)
 * @property {boolean} pending - Speech was heard (SPEECH_RMS for SPEECH_MIN_SAMPLES levels in a row) after
 *   the last text arrived: words not written yet, shown as animated dots after the text (recording only)
 * @property {string} hint - Hint shown in the word box until the first words arrive (kana page)
 * @property {string} text - Words received so far
 * @property {string} stop - Stop button label
 * @property {string} cancel - Cancel button label
 */

/**
 * @typedef {object} VoiceConfirmView
 * @property {string} title - Header ("音声入力の結果")
 * @property {string} duration - Recording length ("9 秒")
 * @property {string} text - The words in the box (as edited)
 * @property {number} caret - Caret in the box, in characters (code points)
 * @property {boolean} caretShown - The caret was placed or used (drawn, with an accent border); until
 *   then it waits invisibly at the end
 * @property {string} retry - Speak-again chip label
 * @property {string} cancel - Cancel chip label
 * @property {string} hint - "「確定」で入力" (kana box)
 * @property {string} editHint - "文字をタップしてキーで直せます" (kana box)
 * @property {string} hintQwerty - "⏎「確定」で入力" (English strip)
 * @property {string} editHintQwerty - "単語をタップでカーソル・← → で 1 文字" (English strip)
 */

/**
 * @typedef {object} VoiceView
 * @property {'unavailable'|'missing'|'prompt'|'downloading'|'error'|'ready'|'idle'|'recording'|'stopping'|'confirm'} phase - Phase
 * @property {boolean} available - Show the mic at all (the injector has fjkVoice)
 * @property {{label: string, badge: boolean, state: 'idle'|'rec'|'open'}} mic - Mic button: badge = model not downloaded,
 *   rec = red (recording), open = accent outline (a voice card is open)
 * @property {VoiceRecordingView|null} recording - Recording takeover (recording / stopping)
 * @property {VoiceConfirmView|null} confirm - Confirm takeover
 * @property {VoiceCard|null} card - Card or notice to draw
 * @property {string} header - Top-line text while a card is open (kana page)
 * @property {boolean} keysInert - Keys do nothing (recording; while confirming they edit the box)
 * @property {boolean} keysDim - Draw the keys dimmed (recording)
 * @property {string|null} enterLabel - Label of ⏎ while it commits the voice text, else null
 */

/**
 * Substitute the one %s placeholder.
 * @param {string} template - Format string with at most one %s
 * @param {string|number} value - Value to insert
 * @returns {string} Formatted string
 * @example
 * fmt('%s 秒', 9) // "9 秒"
 */
const fmt = (template, value) => template.replace('%s', String(value));

/** An ASCII letter or digit (a part starting with one may need a space before it). */
const ASCII_WORD = /[A-Za-z0-9]/;
/** What may end the previous part for a space to go in: an ASCII letter, digit or sentence mark. */
const ASCII_END = /[A-Za-z0-9.,!?;:]/;

/**
 * Join recognized utterances: one ASCII space when the previous part ends with an ASCII letter,
 * digit or sentence mark (. , ! ? ; :) and the next starts with an ASCII letter or digit, so English
 * sentences do not run together ("tonight.I'll"); otherwise (Japanese) they are joined directly.
 * @param {string[]} parts - Utterances, in order (already trimmed)
 * @returns {string} Joined text
 * @example
 * joinUtterances(['Hello', 'world.']) // "Hello world."
 * joinUtterances(['Hi.', 'OK']) // "Hi. OK"
 * joinUtterances(['今日は。', 'OK']) // "今日は。OK"
 */
export const joinUtterances = (parts) => parts.reduce((joined, part) => {
  if (!part) return joined;
  if (!joined) return part;
  const space = ASCII_END.test(joined.at(-1)) && ASCII_WORD.test(part[0]);
  return `${joined}${space ? ' ' : ''}${part}`;
}, '');

/**
 * Where a tap on a word of the English box puts the caret: after the word (in front of trailing
 * punctuation such as "." or ","), or before it when the caret is already there (a second tap); a
 * tap on a space puts it at that space, a tap past the end at the end.
 * @param {string} text - The box's words
 * @param {number} index - Tapped character (code point index)
 * @param {number|null} caret - Current caret, or null while it is not shown
 * @returns {number} New caret
 * @example
 * wordCaret('at eight. OK', 4, null) // 8 (after "eight", before ".")
 * wordCaret('at eight. OK', 4, 8) // 3 (before "eight")
 */
export const wordCaret = (text, index, caret) => {
  const chars = Array.from(text);
  if (index >= chars.length) return chars.length;
  const at = Math.max(0, index);
  if (/\s/.test(chars[at])) return at;
  let start = at;
  let end = at;
  while (start > 0 && !/\s/.test(chars[start - 1])) start -= 1;
  while (end < chars.length && !/\s/.test(chars[end])) end += 1;
  const tail = chars.slice(start, end).join('').match(WORD_TAIL)?.[0].length ?? 0;
  // A "word" of punctuation only (". . .") keeps its end.
  const after = end - tail > start ? end - tail : end;
  return caret === after ? start : after;
};

/**
 * Format a duration as m:ss.
 * @param {number} ms - Milliseconds
 * @returns {string} "m:ss"
 * @example
 * formatElapsed(67_000) // "1:07"
 */
export const formatElapsed = (ms) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/**
 * Map an RMS level (0..1 of full scale) to a bar height 0..1 on a dB scale: -50 dB and below is
 * empty, -10 dB and above is full, so quiet speech still moves the bars.
 * @param {number} rms - RMS level 0..1
 * @returns {number} Bar height 0..1
 * @example
 * levelToBar(0.1) // 0.75
 */
export const levelToBar = (rms) => {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 50) / 40));
};

/**
 * Megabytes (decimal, like the design's "323 MB") without decimals.
 * @param {number} bytes - Bytes
 * @returns {string} "323"
 * @example
 * megabytes(323_258_208) // "323"
 */
const megabytes = (bytes) => String(Math.round(Math.max(0, bytes) / 1e6));

/**
 * Gigabytes (decimal) with one decimal.
 * @param {number} bytes - Bytes
 * @returns {string} "8.1"
 * @example
 * gigabytes(8_100_000_000) // "8.1"
 */
const gigabytes = (bytes) => (Math.max(0, bytes) / 1e9).toFixed(1);

/**
 * A finite, non-negative number from a message field, or null.
 * @param {unknown} value - Field value
 * @returns {number|null} The number, or null
 * @example
 * byteCount('12') // null
 */
const byteCount = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/**
 * Create the voice input controller.
 * @param {object} deps - Dependencies
 * @param {'ja'|'en'} deps.lang - Display language (Steam's)
 * @param {boolean} deps.available - Whether the injector offers the fjkVoice binding
 * @param {(message: object) => void} deps.send - Send an action to the injector
 * @param {(text: string) => void} deps.commit - Type the confirmed text (main.js: the normal output path)
 * @param {() => void} deps.onChange - Called after any state change, to schedule a redraw
 * @param {() => 'auto'|'ja'|'en'} [deps.getLanguage] - Recognition language (settings.voiceLanguage)
 * @param {() => number} [deps.now] - Clock in ms (tests)
 * @param {(...args: unknown[]) => void} [deps.warn] - Logger for malformed messages
 * @returns {{
 *   readonly view: VoiceView,
 *   readonly phase: string,
 *   tapMic: () => void,
 *   tapStop: () => void,
 *   tapCancel: () => void,
 *   tapRetry: () => void,
 *   tapAction: (id: string) => void,
 *   commit: () => boolean,
 *   take: () => string,
 *   edit: (ops: import('./composer.js').OutputOp[]) => import('./composer.js').OutputOp[],
 *   setCaret: (index: number) => void,
 *   tapWord: (index: number) => void,
 *   readonly beforeCaret: string,
 *   closeKeyboard: () => void,
 *   destroy: () => void,
 *   receive: (message: object) => void,
 * }} The controller
 * @example
 * const voice = createVoice({ lang: 'ja', available: true, send, commit: (t) => ime.text(t), onChange: scheduleRender });
 * voice.tapMic(); // records (or opens the download card when the model is missing)
 */
export const createVoice = ({
  lang, available, send, commit, onChange, getLanguage = () => 'auto', now = () => Date.now(), warn = () => {},
}) => {
  const t = VOICE_STRINGS[lang] ?? VOICE_STRINGS.ja;
  /** @type {VoiceView['phase']} */
  let phase = available ? 'missing' : 'unavailable';
  /** @type {boolean|null} Whether the model is installed (null until the first status). */
  let installed = null;
  let freeBytes = null;
  let totalBytes = DEFAULT_TOTAL_BYTES;
  let doneBytes = 0;
  /** The download card is shown (the download itself goes on when it is closed). */
  let cardOpen = false;
  /** cancelDownload was sent: late progress messages must not reopen the download. */
  let aborted = false;
  /** Status requests sent, and status messages received (each request gets exactly one answer). */
  let statusAsked = 0;
  let statusHeard = 0;
  /** statusAsked when the current download was started: answers up to it describe the time before. */
  let statusAskedAtDownload = 0;
  /** @type {{t: number, bytes: number}[]} Recent progress samples (time-left estimate). */
  let samples = [];
  /** @type {string|null} Download error code (phase error). */
  let errorCode = null;
  /** @type {{kind: 'ready'|'notice', title: string, body?: string, bodyQwerty?: string}|null} Short notice shown in idle. */
  let notice = null;
  let session = 0;
  let startedAt = 0;
  let stoppedAt = 0;
  /** @type {string[]} Utterances of the current recording. */
  let parts = [];
  /** @type {import('./mirror.js').Mirror} The words being confirmed, as edited, with the caret. */
  let box = EMPTY_MIRROR;
  /** The box's caret has been placed or used (it is drawn from then on). */
  let caretShown = false;
  /** @type {number[]} */
  let levels = new Array(LEVEL_BARS).fill(0);
  /** Consecutive speech levels so far (SPEECH_RMS), and whether speech came after the last text. */
  let speechRun = 0;
  let pending = false;
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let noticeTimer;
  /** @type {ReturnType<typeof setInterval>|undefined} Redraws the elapsed time while recording. */
  let ticker;

  /**
   * Redraw.
   * @returns {void}
   * @example
   * changed()
   */
  const changed = () => onChange?.();

  /**
   * Run the 1 s redraw ticker only while recording (so nothing runs while the mic is idle).
   * @returns {void}
   * @example
   * syncTicker()
   */
  const syncTicker = () => {
    const want = phase === 'recording' || phase === 'stopping';
    if (want && ticker === undefined) ticker = setInterval(changed, 1000);
    if (!want && ticker !== undefined) {
      clearInterval(ticker);
      ticker = undefined;
    }
  };

  /**
   * Show a short notice (or none) and schedule it to clear itself.
   * @param {{kind: 'ready'|'notice', title: string, body?: string, bodyQwerty?: string}|null} value - Notice
   * @returns {void}
   * @example
   * setNotice({ kind: 'notice', title: 'マイクを使えませんでした' })
   */
  const setNotice = (value) => {
    clearTimeout(noticeTimer);
    noticeTimer = undefined;
    notice = value;
    if (value) {
      noticeTimer = setTimeout(() => {
        notice = null;
        if (phase === 'ready') phase = 'idle';
        changed();
      }, NOTICE_MS);
    }
  };

  /**
   * Move to a phase and redraw.
   * @param {VoiceView['phase']} next - Phase
   * @returns {void}
   * @example
   * go('idle')
   */
  const go = (next) => {
    phase = next;
    syncTicker();
    changed();
  };

  /**
   * Send an action to the injector.
   * @param {string} action - Action
   * @param {object} [extra] - More fields
   * @returns {void}
   * @example
   * request('status')
   */
  const request = (action, extra = {}) => {
    if (action === 'status') statusAsked += 1;
    send({ action, ...extra });
  };

  /**
   * Start a new recording.
   * @returns {void}
   * @example
   * startRecording()
   */
  const startRecording = () => {
    setNotice(null);
    session += 1;
    parts = [];
    box = EMPTY_MIRROR;
    caretShown = false;
    levels = new Array(LEVEL_BARS).fill(0);
    speechRun = 0;
    pending = false;
    startedAt = now();
    stoppedAt = 0;
    const language = getLanguage();
    request('start', { language: ['auto', 'ja', 'en'].includes(language) ? language : 'auto', session });
    go('recording');
  };

  /**
   * Start (or restart) the model download.
   * @returns {void}
   * @example
   * startDownload()
   */
  const startDownload = () => {
    aborted = false;
    statusAskedAtDownload = statusAsked;
    errorCode = null;
    samples = [];
    cardOpen = true;
    request('download');
    go('downloading');
  };

  /**
   * Leave the recording: back to idle (with an optional notice).
   * @param {string} [message] - Notice text
   * @returns {void}
   * @example
   * endRecording('マイクを使えませんでした')
   */
  const endRecording = (message) => {
    parts = [];
    box = EMPTY_MIRROR;
    caretShown = false;
    setNotice(message ? { kind: 'notice', title: message } : null);
    go('idle');
  };

  /**
   * The mic button.
   * @returns {void}
   * @example
   * voice.tapMic()
   */
  const tapMic = () => {
    switch (phase) {
      case 'missing':
        cardOpen = true;
        request('status'); // fresh free space for the card (and catches a model installed meanwhile)
        go('prompt');
        break;
      case 'prompt':
        cardOpen = false;
        go('missing');
        break;
      case 'downloading':
        cardOpen = !cardOpen;
        changed();
        break;
      case 'error':
        cardOpen = false;
        go('missing');
        break;
      case 'ready':
      case 'idle':
      case 'confirm':
        startRecording();
        break;
      case 'recording':
        tapStop();
        break;
      default:
        break; // unavailable, stopping
    }
  };

  /**
   * 停止: stop listening; the last words and `done` follow.
   * @returns {void}
   * @example
   * voice.tapStop()
   */
  const tapStop = () => {
    if (phase !== 'recording') return;
    stoppedAt = now();
    request('stop', { session });
    go('stopping');
  };

  /**
   * 取消: drop the recording (or the words waiting for 確定).
   * @returns {void}
   * @example
   * voice.tapCancel()
   */
  const tapCancel = () => {
    if (phase === 'recording' || phase === 'stopping') request('cancel', { session });
    else if (phase !== 'confirm') return;
    endRecording();
  };

  /**
   * もう一度話す: drop the words and record again.
   * @returns {void}
   * @example
   * voice.tapRetry()
   */
  const tapRetry = () => {
    if (phase === 'confirm') startRecording();
  };

  /**
   * A button on a card: later / download / abort / close / again.
   * @param {string} id - Action id
   * @returns {void}
   * @example
   * voice.tapAction('download')
   */
  const tapAction = (id) => {
    switch (id) {
      case 'download':
      case 'again':
        if (phase === 'prompt' || phase === 'error' || phase === 'missing') startDownload();
        break;
      case 'later':
      case 'close':
        if (phase === 'prompt' || phase === 'error') {
          cardOpen = false;
          go('missing');
        } else if (phase === 'downloading') {
          cardOpen = false;
          changed();
        }
        break;
      case 'abort':
        if (phase !== 'downloading') break;
        aborted = true;
        cardOpen = false;
        request('cancelDownload');
        go('missing');
        break;
      case 'dismiss':
        setNotice(null);
        if (phase === 'ready') phase = 'idle';
        changed();
        break;
      default:
        warn('voice: unknown card action', id);
    }
  };

  /**
   * 確定 for the caller to type: the box's words, and back to idle. main.js calls this inside the
   * input method's queue, so the words go out after everything typed into the box before ⏎.
   * @returns {string} The words ('' when not confirming, or when everything was deleted)
   * @example
   * voice.take() // "今日は。"
   */
  const take = () => {
    if (phase !== 'confirm') return '';
    const text = mirrorText(box);
    endRecording();
    return text;
  };

  /**
   * 確定 (⏎ while confirming): type the box's words through the normal output, then back to idle.
   * @returns {boolean} True when there was something to commit
   * @example
   * voice.commit()
   */
  const commitText = () => {
    const text = take();
    if (text) commit(text);
    return !!text;
  };

  /**
   * Apply output meant for the app to the box instead (main.js routes it here while confirming):
   * text goes in at the caret, ⌫ / ← / → edit and move; other keys (⏎, ↑ / ↓, chords) are dropped,
   * except closing the keyboard, which is handed back to go to the app.
   * @param {import('./composer.js').OutputOp[]} ops - Operations
   * @returns {import('./composer.js').OutputOp[]} Operations that must still go to the app
   * @example
   * voice.edit([{ key: 'Backspace' }, { text: '時' }]) // []
   */
  const edit = (ops) => {
    if (phase !== 'confirm') return ops;
    const own = ops.filter((op) => 'text' in op || ('key' in op && BOX_KEYS.has(op.key)));
    if (own.length) {
      box = applyOps(box, own).mirror;
      caretShown = true;
      changed();
    }
    return ops.filter((op) => 'key' in op && BOX_PASS_KEYS.includes(op.key));
  };

  /**
   * Put the box's caret before a character (a tap on the kana box).
   * @param {number} index - Caret position, 0..length (clamped)
   * @returns {void}
   * @example
   * voice.setCaret(3)
   */
  const setCaret = (index) => {
    if (phase !== 'confirm') return;
    const caret = Math.min(box.chars.length, Math.max(0, Math.trunc(index) || 0));
    box = { chars: box.chars, caret };
    caretShown = true;
    changed();
  };

  /**
   * A tap on a character of the English box: the caret goes after its word (see wordCaret).
   * @param {number} index - Tapped character
   * @returns {void}
   * @example
   * voice.tapWord(4)
   */
  const tapWord = (index) => {
    if (phase !== 'confirm') return;
    setCaret(wordCaret(mirrorText(box), index, caretShown ? box.caret : null));
  };

  /**
   * The keyboard closed: a recording is cancelled and unconfirmed words are dropped (like a kana
   * reading); an open card closes. A download goes on.
   * @returns {void}
   * @example
   * voice.closeKeyboard()
   */
  const closeKeyboard = () => {
    if (phase === 'recording' || phase === 'stopping' || phase === 'confirm') tapCancel();
    if (phase === 'prompt' || phase === 'error') {
      cardOpen = false;
      go('missing');
    }
    if (phase === 'downloading' && cardOpen) {
      cardOpen = false;
      changed();
    }
  };

  /**
   * Stop timers and any recording (the bundle is being replaced or removed).
   * @returns {void}
   * @example
   * voice.destroy()
   */
  const destroy = () => {
    if (phase === 'recording' || phase === 'stopping') request('cancel', { session });
    clearTimeout(noticeTimer);
    noticeTimer = undefined;
    phase = available ? 'missing' : 'unavailable';
    syncTicker();
  };

  /**
   * Handle a `status` message.
   * @param {object} message - `{installed, downloading, partialBytes, totalBytes, freeBytes}`
   * @returns {void}
   * @example
   * onStatus({ installed: false, freeBytes: 8.1e9 })
   */
  const onStatus = (message) => {
    freeBytes = byteCount(message.freeBytes) ?? freeBytes;
    totalBytes = byteCount(message.totalBytes) || totalBytes;
    const partial = byteCount(message.partialBytes);
    if (partial !== null && phase !== 'downloading') doneBytes = partial;
    aborted = false;
    statusHeard += 1;
    // The answer to a status asked before 「ダウンロード」 says nothing about this download yet.
    const predatesDownload = statusHeard <= statusAskedAtDownload;
    installed = !!message.installed;
    if (installed && ['missing', 'prompt', 'error', 'downloading'].includes(phase)) {
      cardOpen = false;
      go('idle');
    } else if (!installed && (phase === 'idle' || phase === 'ready')) {
      // The model was removed (install.sh --remove-voice-model).
      setNotice(null);
      go('missing');
    } else if (!installed && message.downloading === true && ['missing', 'prompt', 'error'].includes(phase)) {
      // A download already runs (started before this page was injected): follow it, card closed.
      if (phase !== 'prompt') cardOpen = false;
      if (partial !== null) doneBytes = partial;
      errorCode = null;
      samples = [];
      go('downloading');
    } else if (!installed && phase === 'downloading' && message.downloading !== true && !predatesDownload) {
      // The injector restarted mid-download (it sends status when it connects): the .part file is
      // kept and the next download resumes from it. Progress messages reopen it if it still runs.
      if (partial !== null) doneBytes = partial;
      cardOpen = false;
      go('missing');
    } else {
      changed();
    }
  };

  /**
   * Handle a `progress` message.
   * @param {object} message - `{doneBytes, totalBytes}`
   * @returns {void}
   * @example
   * onProgress({ doneBytes: 1e8, totalBytes: 323e6 })
   */
  const onProgress = (message) => {
    const done = byteCount(message.doneBytes);
    if (done === null) return;
    totalBytes = byteCount(message.totalBytes) || totalBytes;
    if (phase !== 'downloading') {
      // A download this page did not start (e.g. re-injected meanwhile): follow it, card closed.
      if (aborted || !['missing', 'prompt', 'error'].includes(phase)) return;
      if (phase !== 'prompt') cardOpen = false;
      errorCode = null;
      samples = [];
      phase = 'downloading';
    }
    doneBytes = done;
    const time = now();
    samples = [...samples.filter((s) => time - s.t <= RATE_WINDOW_MS && s.bytes <= done), { t: time, bytes: done }];
    changed();
  };

  /**
   * Handle an `error` message.
   * @param {object} message - `{code, during}`
   * @returns {void}
   * @example
   * onError({ code: 'network', during: 'download' })
   */
  const onError = (message) => {
    const code = typeof message.code === 'string' ? message.code : 'other';
    const recording = phase === 'recording' || phase === 'stopping';
    const during = message.during ?? (recording ? 'record' : 'download');
    if (during === 'record') {
      if (recording) endRecording(t.recordErrors[code] ?? t.recordErrors.other);
      return;
    }
    if (aborted && phase === 'missing') return; // the answer to our own cancelDownload
    if (!['downloading', 'prompt', 'missing'].includes(phase)) return;
    errorCode = code;
    cardOpen = true;
    go('error');
  };

  /**
   * Handle a message pushed from the injector.
   * @param {object} message - `{type, ...}` (design §4)
   * @returns {void}
   * @example
   * voice.receive({ type: 'text', text: '今日は。' })
   */
  const receive = (message) => {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
      warn('voice: malformed message from injector', message);
      return;
    }
    if (phase === 'unavailable') return;
    const recording = phase === 'recording' || phase === 'stopping';
    // Messages of an older recording (when the injector echoes the session) are dropped.
    const stale = typeof message.session === 'number' && message.session !== session;
    switch (message.type) {
      case 'status':
        onStatus(message);
        break;
      case 'progress':
        onProgress(message);
        break;
      case 'installed':
        installed = true;
        cardOpen = false;
        errorCode = null;
        if (['missing', 'prompt', 'downloading', 'error'].includes(phase)) {
          setNotice({ kind: 'ready', title: t.readyTitle, body: t.readyHint, bodyQwerty: t.readyHintQwerty });
          go('ready');
        } else {
          changed();
        }
        break;
      case 'listening':
        if (phase === 'recording' && !stale) {
          startedAt = now();
          changed();
        }
        break;
      case 'level':
        // After 停止 the bars stand still (the injector stops recording anyway).
        if (phase === 'recording' && !stale && typeof message.rms === 'number') {
          levels = [...levels.slice(1), levelToBar(message.rms)];
          speechRun = message.rms >= SPEECH_RMS ? speechRun + 1 : 0;
          if (speechRun >= SPEECH_MIN_SAMPLES) pending = true;
          changed();
        }
        break;
      case 'text': {
        const text = typeof message.text === 'string' ? message.text.trim() : '';
        if (recording && !stale && text) {
          parts = [...parts, text];
          // These are the words heard so far; speech from now on is pending again.
          pending = false;
          speechRun = 0;
          changed();
        }
        break;
      }
      case 'done':
        if (!recording || stale) break;
        if (!stoppedAt) stoppedAt = now(); // stopped by the injector (120 s limit)
        if (parts.length) {
          // The words become one editable text, the caret waiting (unseen) at its end.
          box = mirrorOf(joinUtterances(parts));
          caretShown = false;
          go('confirm');
        } else {
          endRecording(t.nothingHeard);
        }
        break;
      case 'cancelled':
        // during: 'download' answers our cancelDownload (already back to missing).
        if (recording && !stale && message.during !== 'download') endRecording();
        break;
      case 'error':
        if (!stale) onError(message);
        break;
      default:
        warn('voice: unknown message type', message.type);
    }
  };

  /**
   * Time left of the download, from recent progress.
   * @returns {string} "残り 約 40 秒", or "残り時間を計算中…" while the speed is not known yet
   * @example
   * remainingText()
   */
  const remainingText = () => {
    // The speed counts only bytes that came in while we watched: the first sample of a resumed
    // download already holds the .part file, and a start that has not moved yet (connecting) is
    // skipped, so the estimate is not inflated by the wait before the data flows.
    const base = samples.findLastIndex((s) => s.bytes === samples[0]?.bytes);
    const first = samples[base];
    const last = samples.at(-1);
    if (!first || first === last) return t.estimating;
    const span = last.t - first.t;
    const rate = (last.bytes - first.bytes) / span;
    if (span < RATE_MIN_MS || !(rate > 0)) return t.estimating;
    const seconds = Math.max(1, Math.round((totalBytes - last.bytes) / rate / 1000));
    return seconds > 90 ? fmt(t.minutesLeftFormat, Math.round(seconds / 60)) : fmt(t.secondsLeftFormat, seconds);
  };

  /**
   * The card (or notice) to draw now.
   * @returns {VoiceCard|null} Card
   * @example
   * currentCard()
   */
  const currentCard = () => {
    const total = megabytes(totalBytes);
    if (phase === 'prompt') {
      // A stopped download resumes from its .part file: say how much is left.
      const left = totalBytes - doneBytes;
      const meta = [doneBytes > 0 && left > 0 ? fmt(t.promptResumeFormat, megabytes(left)) : fmt(t.promptSizeFormat, total)];
      if (freeBytes !== null) meta.push(fmt(t.promptFreeFormat, gigabytes(freeBytes)));
      meta.push(t.promptMemory);
      return {
        kind: 'prompt', title: t.promptTitle, body: t.promptBody,
        // Keep each number with its unit ("0.5 GB" wrapped as "0.5" / "GB" on the headset).
        meta: meta.map((item) => item.replace(/ (?=[KMG]B\b)/g, '\u00a0')).join(' ・ '),
        actions: [{ id: 'later', label: t.later }, { id: 'download', label: t.download, primary: true }],
      };
    }
    if (phase === 'downloading' && cardOpen) {
      return {
        kind: 'downloading', title: t.downloadingTitle,
        progress: Math.min(1, doneBytes / totalBytes), progressText: `${megabytes(doneBytes)} / ${fmt(t.progressFormat, total)}`,
        remaining: remainingText(), hint: t.downloadingHint,
        actions: [{ id: 'abort', label: t.abort }],
      };
    }
    if (phase === 'error') {
      return {
        kind: 'error', title: t.errorTitle, danger: true,
        body: t.downloadErrors[errorCode] ?? t.downloadErrors.other,
        meta: doneBytes > 0 ? fmt(t.resumeFormat, `${megabytes(doneBytes)} / ${total}`) : undefined,
        actions: [{ id: 'close', label: t.close }, { id: 'again', label: t.again, primary: true }],
      };
    }
    if (notice) return { ...notice, actions: [] };
    return null;
  };

  /**
   * The mic button's look.
   * @returns {VoiceView['mic']} Mic
   * @example
   * micView()
   */
  const micView = () => {
    const missing = installed === false || ['prompt', 'downloading', 'error'].includes(phase);
    const open = phase === 'prompt' || phase === 'error' || (phase === 'downloading' && cardOpen);
    return {
      label: missing ? t.micMissing : t.mic,
      badge: missing && installed !== true,
      state: phase === 'recording' ? 'rec' : open ? 'open' : 'idle',
    };
  };

  /**
   * Build the view for ui.js.
   * @returns {VoiceView} View
   * @example
   * buildView().mic.badge
   */
  const buildView = () => {
    const recording = phase === 'recording' || phase === 'stopping';
    const confirm = phase === 'confirm';
    const text = joinUtterances(parts);
    return {
      phase,
      available: phase !== 'unavailable',
      mic: micView(),
      recording: recording ? {
        stopping: phase === 'stopping',
        title: phase === 'stopping' ? t.transcribing : t.listening,
        elapsed: formatElapsed((stoppedAt || now()) - startedAt),
        levels,
        pending: phase === 'recording' && pending,
        hint: t.recordHint,
        text,
        stop: t.stop,
        cancel: t.cancel,
      } : null,
      confirm: confirm ? {
        title: t.result,
        duration: fmt(t.secondsFormat, Math.max(1, Math.round((stoppedAt - startedAt) / 1000))),
        text: mirrorText(box),
        caret: box.caret,
        caretShown,
        retry: t.retry,
        cancel: t.cancel,
        hint: t.commitHint,
        editHint: t.editHint,
        hintQwerty: t.commitHintQwerty,
        editHintQwerty: t.editHintQwerty,
      } : null,
      card: currentCard(),
      header: t.header,
      keysInert: recording,
      keysDim: recording,
      enterLabel: confirm ? t.commit : null,
    };
  };

  if (available) request('status');

  return {
    get view() {
      return buildView();
    },
    get phase() {
      return phase;
    },
    tapMic,
    tapStop,
    tapCancel,
    tapRetry,
    tapAction,
    commit: commitText,
    take,
    edit,
    setCaret,
    tapWord,
    /** The box's words before the caret (main.js gives them to the direct composer, for ゛゜小). */
    get beforeCaret() {
      return box.chars.slice(0, box.caret).join('');
    },
    closeKeyboard,
    destroy,
    receive,
  };
};
