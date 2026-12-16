// How output operations are split into VirtualKeyboardManager.HandleVirtualKeyDown calls, and how
// long each call waits. Pure logic.
//
// Minimal mode: Steam delivers the text to apps through gamescope's input method. For a call with
// characters the normal (US) keymap cannot type, gamescope assigns temporary keycodes in a fixed
// order (KEY_1, KEY_2, ..., 47 in all), sends a temporary keymap with the keys, and switches back to
// the US keymap 100 ms after the last call (at once when another key source, such as a key-state
// call, types). An app that reads the keys only after the switch back sees the US meaning of those
// keycodes: the n-th character becomes "n". So:
//   - Text with any non-ASCII character goes out as one call, ASCII included (one keymap change per
//     commit). Up to MAX_KEYMAP_CHARS characters per call, and a pause between such calls once
//     that many are in use, so a slow app reads every key before gamescope switches back.
//   - ASCII-only text stays one call per character: gamescope types a lone ASCII character from the
//     US keymap without changing it, but only when no temporary keys are in use (see createPacer).
//
// Buffered VR mode: the VR keyboard keeps its own text buffer and moves its cursor by one character
// per call, so there we send one grapheme per call and let it update in between (see steam.js).

/** Printable ASCII: typed from the default keymap. */
const ASCII = /^[\x20-\x7e]$/;
/** Any character outside ASCII. */
const NON_ASCII = /[^\x00-\x7f]/;

/**
 * Most characters per text call that gamescope types with temporary keycodes, and per gamescope
 * reset (see createPacer). Two limits: gamescope has 47 keycodes and reuses the oldest past that;
 * and it switches back to the US keymap 100 ms after the call whether or not the app has read the
 * keys. Chrome on the headset read only the first 31 keys of a 40-character voice commit in time:
 * from the 32nd on it typed the US keys ("配するために生まれ" became "kl;'\"\\zxc"). 16 keeps a
 * call well inside what it read in time; longer text goes out in chunks with a pause in between.
 */
export const MAX_KEYMAP_CHARS = 16;

/** Default wait after a non-ASCII call before the next other output (settings.nonAsciiSettleMs). */
export const DEFAULT_SETTLE_MS = 200;

/**
 * gamescope frees the temporary keycodes 100 ms after the last call; past this many ms since our
 * last non-ASCII call we count them as free (a margin for the time the call takes to get there).
 */
const GAMESCOPE_RESET_MS = 150;

/**
 * Split text into user-perceived characters (graphemes), like Steam's buffer does.
 * @param {string} text - Text
 * @returns {string[]} Graphemes
 * @example
 * graphemes('が👍🏽') // ["が", "👍🏽"]
 */
export const graphemes = (text) => {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    return Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text), (s) => s.segment);
  }
  return Array.from(text);
};

/**
 * Number of characters (code points) gamescope types one by one for a text.
 * @param {string} text - Text
 * @returns {number} Code points
 * @example
 * codePoints('👍🏽') // 2
 */
export const codePoints = (text) => Array.from(text).length;

/**
 * Whether a call is text with a non-ASCII character (key names and ASCII text are not).
 * @param {unknown} call - A planned call
 * @returns {boolean} True for non-ASCII text
 * @example
 * isNonAsciiCall('漢字2025') // true
 * isNonAsciiCall('Enter') // false
 */
export const isNonAsciiCall = (call) => typeof call === 'string' && NON_ASCII.test(call);

/**
 * Split graphemes into chunks of at most `max` code points (a longer grapheme is a chunk alone).
 * @param {string[]} parts - Graphemes
 * @param {number} max - Most code points per chunk
 * @returns {string[]} Chunks
 * @example
 * chunkGraphemes(['あ', 'い', 'う'], 2) // ["あい", "う"]
 */
const chunkGraphemes = (parts, max) => {
  const chunks = [];
  let chunk = '';
  let size = 0;
  for (const part of parts) {
    const n = codePoints(part);
    if (size && size + n > max) {
      chunks.push(chunk);
      chunk = '';
      size = 0;
    }
    chunk += part;
    size += n;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
};

/**
 * Split ASCII-only text: one call per printable character, control characters (rare) in runs.
 * @param {string[]} parts - Graphemes
 * @returns {string[]} Calls
 * @example
 * splitAscii(['h', 'i']) // ["h", "i"]
 */
const splitAscii = (parts) => {
  const calls = [];
  let run = '';
  for (const part of parts) {
    if (ASCII.test(part)) {
      if (run) calls.push(run);
      run = '';
      calls.push(part);
    } else {
      run += part;
    }
  }
  if (run) calls.push(run);
  return calls;
};

/**
 * Plan the HandleVirtualKeyDown calls for output operations. Key chords ({keys}, see key-chords.js)
 * are not HandleVirtualKeyDown calls; they pass through in order as they are.
 * @param {({text: string}|{key: string}|{keys: [number, boolean][]})[]} ops - Output operations
 * @param {{buffered: boolean}} mode - Whether the VR keyboard is in buffered mode
 * @returns {(string|{keys: [number, boolean][]})[]} One string per call (key names such as
 *   "Backspace" stay as they are), and the chords
 * @example
 * planCalls([{ text: 'かんじ' }], { buffered: false }) // ["かんじ"]
 * planCalls([{ text: 'hi' }], { buffered: false }) // ["h", "i"]
 * planCalls([{ text: 'Aあいb' }], { buffered: false }) // ["Aあいb"]
 * planCalls([{ text: 'かんじ' }], { buffered: true }) // ["か", "ん", "じ"]
 */
export const planCalls = (ops, { buffered }) => {
  const calls = [];
  for (const op of ops) {
    if ('key' in op) {
      calls.push(op.key);
      continue;
    }
    if ('keys' in op) {
      calls.push({ keys: op.keys });
      continue;
    }
    const parts = graphemes(op.text);
    if (buffered) {
      calls.push(...parts);
    } else if (NON_ASCII.test(op.text)) {
      calls.push(...chunkGraphemes(parts, MAX_KEYMAP_CHARS));
    } else {
      calls.push(...splitAscii(parts));
    }
  }
  return calls;
};

/**
 * Create the pacing of minimal-mode calls. After a non-ASCII call, any other output (key names such
 * as Enter, Backspace and the arrows, key chords, ASCII text) waits until `settleMs` have passed:
 *   - a key name right after it makes gamescope build the temporary keymap again;
 *   - a key-state call (chords) can switch gamescope back to the US keymap at once;
 *   - an ASCII character only takes the US-keymap shortcut once the temporary keys are freed.
 * Each of these is one more keymap change while the app may still be reading the keys of the commit.
 * Likewise, non-ASCII text waits until `settleMs` after other output, so the switch to the temporary
 * keymap does not catch US keys the app has not read yet.
 *
 * Non-ASCII calls in a row do not wait: within gamescope's 100 ms, the next call continues the
 * keycode order (next_keycode_index) and its keymap still holds the earlier characters, so a key the
 * app reads late keeps its meaning. Waiting would instead add a switch back to US between them. The
 * exception is the 47-keycode limit: when the characters since gamescope's last reset would pass
 * MAX_KEYMAP_CHARS (a long commit split into chunks, or many commits in a row), the call waits
 * until gamescope has freed the keycodes, so none is reused while the app may still read it.
 * @param {{now?: () => number}} [options] - Clock (ms)
 * @returns {{
 *   waitBefore: (call: string|object, settleMs: number) => number,
 *   sent: (call: string|object) => void,
 *   sinceNonAscii: () => number|null,
 * }} waitBefore: ms to wait before a call (0 = go); sent: record a call right after it was made;
 *   sinceNonAscii: ms since the last non-ASCII call (null = none yet)
 * @example
 * const pacer = createPacer();
 * pacer.sent('漢字');
 * pacer.waitBefore('Enter', 200) // about 200
 */
export const createPacer = ({ now = () => performance.now() } = {}) => {
  let lastNonAsciiAt = -Infinity;
  /** When the last other call (ASCII text, key names, chords: the US keymap) was made. */
  let lastOtherAt = -Infinity;
  /** Characters typed with temporary keycodes since gamescope's last reset (an upper bound). */
  let assigned = 0;
  let resetMs = GAMESCOPE_RESET_MS;

  return {
    /**
     * How long to wait before a call.
     * @param {string|object} call - The planned call
     * @param {number} settleMs - Wait after non-ASCII text (0 = off)
     * @returns {number} Milliseconds (0 = send now)
     * @example
     * pacer.waitBefore('Enter', 200)
     */
    waitBefore: (call, settleMs) => {
      const settle = Math.max(0, Number(settleMs) || 0);
      if (!settle) return 0;
      resetMs = Math.max(settle, GAMESCOPE_RESET_MS);
      const elapsed = now() - lastNonAsciiAt;
      if (!isNonAsciiCall(call)) return Math.max(0, Math.ceil(settle - elapsed));
      // The other way round too: non-ASCII text right after other output switches to the temporary
      // keymap, which has no meaning for the US keycodes just typed, so an app that reads them late
      // drops them (seen on the headset: the "a" of "かきくけこ" + "a" + "かきくけこ" went missing).
      let wait = lastOtherAt > lastNonAsciiAt ? settle - (now() - lastOtherAt) : 0;
      if (elapsed < resetMs && assigned && assigned + codePoints(call) > MAX_KEYMAP_CHARS) {
        wait = Math.max(wait, resetMs - elapsed);
      }
      return Math.max(0, Math.ceil(wait));
    },
    /**
     * Record a call right after it was made.
     * @param {string|object} call - The call
     * @returns {void}
     * @example
     * pacer.sent('漢字')
     */
    sent: (call) => {
      const t = now();
      if (!isNonAsciiCall(call)) {
        lastOtherAt = t;
        return;
      }
      if (t - lastNonAsciiAt >= resetMs) assigned = 0;
      assigned += codePoints(call);
      lastNonAsciiAt = t;
    },
    /**
     * Time since the last non-ASCII call.
     * @returns {number|null} Milliseconds, or null before the first one
     * @example
     * pacer.sinceNonAscii() // 120
     */
    sinceNonAscii: () => (lastNonAsciiAt === -Infinity ? null : Math.round(now() - lastNonAsciiAt)),
  };
};
