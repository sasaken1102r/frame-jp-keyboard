// Lookups into Steam's runtime objects (SharedJSContext). Everything here only reads Valve's
// objects or calls their public-ish methods; no Valve code is copied. Every lookup is by
// unminified names (method names, m_ fields, string literals), and returns null when missing.
import { log, warn } from './log.js';
import { DEFAULT_SETTLE_MS, createPacer, planCalls } from './output-plan.js';

/**
 * Gap between calls in buffered VR mode. The buffer component computes each insert from its last
 * render, so it has to re-render between our calls.
 */
const BUFFERED_CALL_GAP_MS = 40;

/**
 * Wait a number of milliseconds (no-op for 0 or less).
 * @param {number} ms - Delay
 * @returns {Promise<void>} Resolves after the delay
 * @example
 * await sleep(50)
 */
const sleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
/** True while our output is inside a HandleVirtualKeyDown call or a chord (tells our calls from stock ones). */
let sending = false;
/** @type {{waited: number, mode: object|undefined}|null} The call our output is making (for the debug recorder). */
let currentSend = null;

/**
 * Whether the current HandleVirtualKeyDown call comes from our keyboard (for the debug recorder).
 * @returns {boolean} True inside our own call
 * @example
 * isOurCall() // false
 */
export const isOurCall = () => sending;

/**
 * The call our output is making right now: how long it waited, and the mode it was planned for
 * (for the debug recorder; no text).
 * @returns {{waited: number, mode: object|undefined}|null} Null outside our calls
 * @example
 * ourSendInfo()?.waited // 0
 */
export const ourSendInfo = () => (sending ? currentSend : null);

/**
 * Get every VirtualKeyboardManager (one per Steam UI window), in window order.
 * @returns {any[]} Managers
 * @example
 * getKeyboardManagers().length
 */
export const getKeyboardManagers = () => getSteamUIWindows()
  .map((w) => w?.VirtualKeyboardManager)
  .filter((m) => m && typeof m.HandleVirtualKeyDown === 'function');

/** VR overlay key of the stock keyboard popup ("SteamVR - Keyboard"). */
export const KEYBOARD_OVERLAY_KEY = 'valve.steam.gamepadui.keyboard';

/**
 * Get webpack's require function from Steam's chunk registry.
 * Pushing a chunk with an unknown id makes the runtime call our callback with `require`.
 * @returns {((id: string) => any) & {m: Record<string, Function>}|null} The require function, or null
 * @example
 * getWebpackRequire()?.m // module factories
 */
export const getWebpackRequire = () => {
  try {
    const registry = globalThis.webpackChunksteamui;
    if (!registry?.push) return null;
    let req = null;
    registry.push([[Symbol('fjk')], {}, (r) => {
      req = r;
    }]);
    return req?.m ? req : null;
  } catch (error) {
    warn('webpack require lookup failed', error);
    return null;
  }
};

/**
 * What we look up in Steam's webpack modules: a marker in the module source, and a test for the
 * export. Only modules whose source mentions a marker are required, so no unrelated module runs;
 * the ones we look for are loaded at startup.
 */
const STEAM_EXPORTS = {
  /** The store that exposes `VRKeyboardStatus` ({bIsOpen, bMinimal, sOverlayKey, ...}). */
  vrStatusStore: {
    marker: 'get VRKeyboardStatus()',
    pick: (value) => 'VRKeyboardStatus' in value && typeof value.VRKeyboardStatus?.bIsOpen === 'boolean',
  },
  /** Steam's client configuration (IN_GAMESCOPE, PLATFORM, ...). */
  clientConfig: {
    marker: 'IN_GAMESCOPE:',
    pick: (value) => typeof value.IN_GAMESCOPE === 'boolean',
  },
};

/**
 * Find the Steam objects of STEAM_EXPORTS in one pass over the webpack modules.
 * @param {((id: string) => any) & {m: Record<string, Function>}|null} req - webpack require
 * @returns {{vrStatusStore: {VRKeyboardStatus: {bIsOpen: boolean, bMinimal: boolean}}|null, clientConfig: {IN_GAMESCOPE: boolean}|null}}
 *   The objects (null when not found)
 * @example
 * findSteamExports(getWebpackRequire()).vrStatusStore?.VRKeyboardStatus.bIsOpen
 */
export const findSteamExports = (req) => {
  /** @type {Record<string, any>} */
  const found = Object.fromEntries(Object.keys(STEAM_EXPORTS).map((name) => [name, null]));
  if (!req) return found;
  for (const id of Object.keys(req.m)) {
    const missing = Object.entries(STEAM_EXPORTS).filter(([name]) => !found[name]);
    if (!missing.length) break;
    try {
      const source = String(req.m[id]);
      const wanted = missing.filter(([, spec]) => source.includes(spec.marker));
      if (!wanted.length) continue;
      const values = Object.values(req(id) ?? {}).filter((value) => value && typeof value === 'object');
      for (const [name, spec] of wanted) found[name] = values.find((value) => spec.pick(value)) ?? null;
    } catch {
      // Keep looking.
    }
  }
  return found;
};

/**
 * Whether a VR overlay key belongs to one of Steam's own windows: a Steam popup, or a browser view
 * (store page, overlay browser) inside one. The same lookup Steam does before it decides whether
 * the VR keyboard sends to SteamVR (see vr-mode.js).
 * @param {string} key - VR overlay key
 * @param {object} [scope=globalThis] - Where g_PopupManager and BrowserAndBackstackInstances live
 * @returns {boolean|null} True or false, or null when Steam's objects are missing
 * @example
 * isSteamOverlayKey('valve.steam.gamepadui.main') // true
 * isSteamOverlayKey('gamescope.gamescope-0.window.72') // false
 */
export const isSteamOverlayKey = (key, scope = globalThis) => {
  if (!key) return false;
  try {
    const popups = scope.g_PopupManager;
    if (typeof popups?.GetPopupForVROverlayKey !== 'function') return null;
    if (popups.GetPopupForVROverlayKey(key)?.window) return true;
    const views = scope.BrowserAndBackstackInstances;
    if (typeof popups.GetPopups !== 'function' || !Array.isArray(views)) return null;
    const owners = views.filter((view) => view?.strManualVROverlayKey === key).map((view) => view.m_browserView);
    if (!owners.length) return false;
    for (const popup of popups.GetPopups()) {
      if (popup?.window && popup.childBrowserViews?.some((view) => owners.includes(view))) return true;
    }
    return false;
  } catch {
    return null;
  }
};

/**
 * Get the Steam UI window instances (each has a VirtualKeyboardManager).
 * @returns {any[]} Window instances (empty when not available yet)
 * @example
 * getSteamUIWindows().length
 */
export const getSteamUIWindows = () => {
  try {
    const windows = globalThis.SteamUIStore?.WindowStore?.SteamUIWindows;
    return Array.isArray(windows) ? windows : [];
  } catch {
    return [];
  }
};

/**
 * Pick the VirtualKeyboardManager the stock VR keyboard is currently typing into.
 *
 * While the VR keyboard is shown, Steam sets a text handler on the manager of the window it types
 * for (`m_fnVROnTextEnteredOverride`), so that manager is the one to use. Falls back to the first
 * window's manager.
 * @returns {any|null} The manager, or null when none exists
 * @example
 * pickKeyboardManager()?.HandleVirtualKeyDown('あ', false)
 */
export const pickKeyboardManager = () => {
  const managers = getKeyboardManagers();
  return managers.find((m) => typeof m.m_fnVROnTextEnteredOverride === 'function') ?? managers[0] ?? null;
};

/**
 * Get the window of the stock VR keyboard popup.
 * @returns {Window|null} The popup window, or null when it does not exist (yet)
 * @example
 * getKeyboardPopupWindow()?.document
 */
export const getKeyboardPopupWindow = () => {
  try {
    const popup = globalThis.g_PopupManager?.GetPopupForVROverlayKey?.(KEYBOARD_OVERLAY_KEY);
    const win = popup?.m_popup || popup?.window || null;
    if (!win || win.closed || !win.document) return null;
    return win;
  } catch {
    return null;
  }
};

/**
 * Check the objects the keyboard cannot work without.
 * @returns {string[]} Names of missing prerequisites (empty = all present)
 * @example
 * missingPrerequisites() // []
 */
export const missingPrerequisites = () => {
  const missing = [];
  if (typeof globalThis.g_PopupManager?.GetPopupForVROverlayKey !== 'function') missing.push('g_PopupManager.GetPopupForVROverlayKey');
  if (!pickKeyboardManager()) missing.push('SteamUIStore.WindowStore.SteamUIWindows[].VirtualKeyboardManager.HandleVirtualKeyDown');
  return missing;
};

/*
 * How committed text reaches the target: we call the manager's public entry point
 * HandleVirtualKeyDown(text, shift) with text or with a key name ("Backspace", "Enter", "Tab",
 * "ArrowLeft", ...). The manager then deals with everything that depends on the target (Enter
 * handling, the VR keyboard's buffered and minimal modes, and how the text is delivered). How text
 * is split into calls depends on the mode; see output-plan.js. Kana-kanji conversion runs in the
 * injector (libanthy, see anthy-client.js); only committed text arrives here.
 */

/**
 * Whether the VR keyboard is typing for another overlay than the manager's own Steam window (for
 * example a gamescope app window): the keyboard's target overlay key differs from the window's, and the
 * running app id does not match either.
 * @param {{bIsOpen?: boolean, sOverlayKey?: string, unAppID?: number}|null|undefined} status - VRKeyboardStatus
 * @param {string|undefined} windowKey - The Steam window's VR overlay key
 * @param {number|undefined} windowAppId - The Steam window's main running app id
 * @returns {boolean} True only when the keyboard is open for a known, different overlay
 * @example
 * isForeignKeyboardTarget({ bIsOpen: true, sOverlayKey: 'gamescope.gamescope-0.window.72', unAppID: 0 }, 'valve.steam.gamepadui.main', undefined) // true
 */
export const isForeignKeyboardTarget = (status, windowKey, windowAppId) => {
  if (!status?.bIsOpen || !status.sOverlayKey) return false;
  if (status.sOverlayKey === windowKey) return false;
  return !(status.unAppID && status.unAppID === windowAppId);
};

/**
 * Whether an Enter would be swallowed by a Steam UI field's Enter hook that does not belong to the
 * keyboard's target. A focused field in Steam's own window can register an Enter handler with the
 * manager (`m_ActiveElementProps.onEnterKeyPress`), and HandleVirtualKeyDown('Enter') gives the Enter
 * to that handler. When the VR keyboard types into another window (a gamescope app), such a handler
 * is left over from the Steam field, and the app would never get the Enter.
 * @param {any} manager - VirtualKeyboardManager
 * @param {object|null|undefined} status - VRKeyboardStatus
 * @returns {boolean} True when the Enter should skip the hook and go straight to DispatchKeypress
 * @example
 * enterHookIsForeign(pickKeyboardManager(), status) // true while typing into a gamescope app
 */
export const enterHookIsForeign = (manager, status) => {
  try {
    if (!manager?.m_ActiveElementProps?.onEnterKeyPress || typeof manager.DispatchKeypress !== 'function') return false;
    const window = getSteamUIWindows().find((w) => w?.VirtualKeyboardManager === manager);
    return isForeignKeyboardTarget(status, window?.GetVROverlayKey?.(), window?.MainRunningAppID);
  } catch {
    return false;
  }
};

/*
 * Key chords (Esc, Ctrl+C, Alt+F4, ...; see key-chords.js) cannot go through HandleVirtualKeyDown,
 * which only takes text and a few key names. They are pressed and released with the same key-state
 * call Steam's own Paste key uses (SteamClient.Input.ControllerKeyboardSetKeyState), which reaches
 * the focused window at the OS level and never types anything into a Steam text field.
 */

/** Keys we pressed and have not released yet; only non-empty while sendKeyEvents runs. */
const heldKeys = new Set();
/** The missing key-state call is reported once, not on every chord. */
let reportedNoKeyState = false;

/**
 * Steam's key-state call, or null when this Steam client does not have it.
 * @returns {((code: number, down: boolean) => void)|null} Press (true) or release (false) a key
 * @example
 * getSetKeyState()?.(41, true)
 */
const getSetKeyState = () => {
  const input = globalThis.SteamClient?.Input;
  if (typeof input?.ControllerKeyboardSetKeyState !== 'function') return null;
  return (code, down) => input.ControllerKeyboardSetKeyState(code, down);
};

/**
 * Release every key we still hold (last pressed first). Called after every chord, even a failed
 * one, and on uninstall, so a modifier can never stay pressed in the OS.
 * @returns {void}
 * @example
 * releaseHeldKeys()
 */
export const releaseHeldKeys = () => {
  if (!heldKeys.size) return;
  const setKeyState = getSetKeyState();
  const codes = [...heldKeys].reverse();
  heldKeys.clear();
  for (const code of codes) {
    try {
      setKeyState?.(code, false);
    } catch {
      // Nothing more we can do; the next chord releases again.
    }
  }
};

/**
 * Press and release keys in order (one chord; see key-chords.js's planChord).
 * @param {[number, boolean][]} events - [code, down] pairs
 * @returns {boolean} False when the chord could not be sent (nothing stays pressed either way)
 * @example
 * sendKeyEvents([[103, true], [6, true], [6, false], [103, false]]) // Ctrl+C
 */
export const sendKeyEvents = (events) => {
  const setKeyState = getSetKeyState();
  if (!setKeyState) {
    if (!reportedNoKeyState) warn('this Steam client has no key-state call; Esc, Ctrl, Alt and copy/paste do nothing');
    reportedNoKeyState = true;
    return false;
  }
  try {
    for (const [code, down] of events) {
      if (down) heldKeys.add(code);
      setKeyState(code, down);
      if (!down) heldKeys.delete(code);
    }
    return true;
  } catch (error) {
    warn('key chord failed', error);
    return false;
  } finally {
    releaseHeldKeys();
  }
};

/**
 * Create the output function that delivers operations to the active VirtualKeyboardManager.
 *
 * Every delivery runs in one queue, in order. In minimal mode the calls are paced (see
 * output-plan.js's createPacer): after non-ASCII text, other output waits up to `settleMs`, so the
 * app can read the keys of the commit before gamescope changes its keymap again. Buffered mode is
 * not paced: each call there sends the VR keyboard's whole buffer (non-ASCII again) through
 * OpenVR.Keyboard.SendText, so there is no ASCII shortcut to wait for, and gamescope's
 * switch back to US after 100 ms is not on that path; its calls are spaced by BUFFERED_CALL_GAP_MS.
 * Minimal mode is paced on both exits: when Steam sends it to SteamVR, gamescope still types the
 * text with temporary keymaps (in parts of 7 bytes), and key-state calls still switch it to US.
 * @param {() => {buffered: boolean, vrStatus?: object, settleMs?: number, mode?: object}} [getMode] -
 *   Reports whether the VR keyboard is in buffered mode, the VRKeyboardStatus, the wait after
 *   non-ASCII text (ms, 0 = off; default DEFAULT_SETTLE_MS) and the mode decision (for the recorder)
 * @param {{now?: () => number}} [options] - Clock (ms), for tests
 * @returns {(ops: ({text: string}|{key: string})[]) => boolean} Queues the ops; false when nothing could be sent
 * @example
 * const send = createOutput();
 * send([{ text: 'あ' }, { key: 'Backspace' }]);
 */
export const createOutput = (getMode = () => ({ buffered: false }), { now } = {}) => {
  /** Deliveries run one after another, so spaced (buffered, paced) calls never interleave. */
  let queue = Promise.resolve();
  const pacer = createPacer({ now });

  /**
   * Make the calls for one batch of operations.
   * @param {any} manager - VirtualKeyboardManager
   * @param {(string|{keys: [number, boolean][]})[]} calls - Strings for HandleVirtualKeyDown, and chords
   * @param {{buffered: boolean, vrStatus?: object, settleMs?: number, mode?: object}} mode - From getMode
   * @returns {Promise<void>} Resolves when all calls are made
   * @example
   * await deliver(manager, ['かんじ', 'Enter'], { buffered: false })
   */
  const deliver = async (manager, calls, { buffered, vrStatus, settleMs = DEFAULT_SETTLE_MS, mode }) => {
    for (const [i, call] of calls.entries()) {
      let waited = 0;
      if (buffered) {
        if (i > 0) waited = BUFFERED_CALL_GAP_MS;
      } else {
        waited = pacer.waitBefore(call, settleMs);
      }
      await sleep(waited);
      sending = true;
      currentSend = { waited, mode };
      try {
        if (typeof call === 'object') {
          sendKeyEvents(call.keys);
        } else if (call === 'Enter' && enterHookIsForeign(manager, vrStatus)) {
          log("enter: sent past a Steam field's Enter handler (the keyboard types into another window)");
          manager.DispatchKeypress('Enter');
        } else {
          manager.HandleVirtualKeyDown(call, false);
        }
      } finally {
        sending = false;
        currentSend = null;
        pacer.sent(call);
      }
    }
  };

  return (ops) => {
    if (!ops.length) return true;
    const manager = pickKeyboardManager();
    if (!manager) {
      warn(`no VirtualKeyboardManager; dropping ${ops.length} op(s)`);
      return false;
    }
    const mode = getMode();
    const calls = planCalls(ops, { buffered: mode.buffered });
    queue = queue
      .then(() => deliver(manager, calls, mode))
      .catch((error) => warn('HandleVirtualKeyDown failed', error));
    return true;
  };
};
