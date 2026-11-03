import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVrModeTracker, decideVrMode, toSteamVR } from '../src/vr-mode.js';
import { findSteamExports, isSteamOverlayKey } from '../src/steam.js';

const APP = 'gamescope.gamescope-0.window.72';
const MAIN = 'valve.steam.gamepadui.main';

test('decideVrMode: minimal = bMinimal || !toSteamVR, like Steam', () => {
  const app = { inGamescope: true, steamOverlay: false };
  const steam = { inGamescope: true, steamOverlay: true };
  // Not dispatched to SteamVR: minimal, through gamescope's input method, whatever bMinimal says.
  assert.equal(decideVrMode({ bMinimal: false, bDispatchEventsToSteamVR: false }, app).buffered, false);
  assert.equal(decideVrMode({ bMinimal: false, bDispatchEventsToSteamVR: false }, app).exit, 'ControllerKeyboardSendText');
  // Dispatched, but the target is Steam's own window in gamescope: minimal (the case the old check got wrong).
  assert.equal(decideVrMode({ bMinimal: false, bDispatchEventsToSteamVR: true }, steam).buffered, false);
  assert.equal(decideVrMode({ bMinimal: false, bDispatchEventsToSteamVR: true }, steam).exit, 'ControllerKeyboardSendText');
  // Dispatched to another overlay: buffered unless the Minimal flag is set; the exit is SteamVR either way.
  assert.equal(decideVrMode({ bMinimal: false, bDispatchEventsToSteamVR: true }, app).buffered, true);
  assert.equal(decideVrMode({ bMinimal: true, bDispatchEventsToSteamVR: true }, app).buffered, false);
  assert.equal(decideVrMode({ bMinimal: true, bDispatchEventsToSteamVR: true }, app).exit, 'OpenVR.Keyboard.SendText');
  // Outside gamescope, Steam's own overlays count as SteamVR targets too.
  assert.equal(decideVrMode({ bMinimal: false, bDispatchEventsToSteamVR: true }, { inGamescope: false, steamOverlay: true }).buffered, true);
  assert.deepEqual(decideVrMode({ bMinimal: true, bDispatchEventsToSteamVR: true }, app).basis,
    { bMinimal: true, dispatch: true, inGamescope: true, steamOverlay: false });
  assert.equal(decideVrMode(null, app).buffered, false);
});

test('toSteamVR: values that could not be read lean to minimal', () => {
  const status = { bDispatchEventsToSteamVR: true };
  assert.equal(toSteamVR(status, { inGamescope: null, steamOverlay: null }), false);
  assert.equal(toSteamVR(status, { inGamescope: true, steamOverlay: null }), false);
  assert.equal(toSteamVR(status, { inGamescope: null, steamOverlay: false }), true);
  assert.equal(toSteamVR(status, { inGamescope: false, steamOverlay: null }), true);
});

test('createVrModeTracker: the mode is fixed when the keyboard opens for an overlay; the exit is live', () => {
  const tracker = createVrModeTracker();
  let steamOverlay = false;
  const probe = () => ({ inGamescope: true, steamOverlay });
  assert.equal(tracker.observe({ bIsOpen: false }, probe).buffered, false); // Steam starts minimal
  const open = { bIsOpen: true, bMinimal: false, bDispatchEventsToSteamVR: true, sOverlayKey: APP };
  assert.equal(tracker.observe(open, probe).buffered, true);
  // A change without reopening keeps the mode (Steam decides only on open) but not the exit.
  steamOverlay = true;
  const later = tracker.observe(open, probe);
  assert.equal(later.buffered, true);
  assert.equal(later.exit, 'ControllerKeyboardSendText');
  // Another target: decided again.
  assert.equal(tracker.observe({ ...open, sOverlayKey: MAIN }, probe).buffered, false);
  // Closed: the last mode stays; reopening for the same overlay decides again.
  steamOverlay = false;
  assert.equal(tracker.observe({ bIsOpen: false }, probe).buffered, false);
  assert.equal(tracker.observe({ ...open, sOverlayKey: MAIN }, probe).buffered, true);
  assert.equal(createVrModeTracker().observe(undefined, probe).buffered, false);
});

test('isSteamOverlayKey: Steam popups and browser views inside them, like Steam\'s own check', () => {
  const view = {};
  const popup = { window: {}, childBrowserViews: [view] };
  const scope = {
    g_PopupManager: {
      GetPopupForVROverlayKey: (key) => (key === MAIN ? { window: {} } : undefined),
      GetPopups: () => [popup].values(),
    },
    BrowserAndBackstackInstances: [{ strManualVROverlayKey: 'valve.steam.browserview_store_1', m_browserView: view }],
  };
  assert.equal(isSteamOverlayKey(MAIN, scope), true);
  assert.equal(isSteamOverlayKey('valve.steam.browserview_store_1', scope), true);
  assert.equal(isSteamOverlayKey(APP, scope), false);
  assert.equal(isSteamOverlayKey('', scope), false);
  // A browser view whose popup has no window is not counted (Steam needs the window).
  popup.window = null;
  assert.equal(isSteamOverlayKey('valve.steam.browserview_store_1', scope), false);
  // Steam's objects missing: unknown.
  assert.equal(isSteamOverlayKey(APP, {}), null);
  assert.equal(isSteamOverlayKey(APP, { g_PopupManager: { GetPopupForVROverlayKey: () => null } }), null);
});

test('findSteamExports: finds the VR keyboard status store and the client config in one pass, requiring only marked modules', () => {
  const required = [];
  const status = { VRKeyboardStatus: { bIsOpen: false } };
  const config = { IN_GAMESCOPE: true };
  const modules = {
    1: () => 'other module',
    2: function vr() { return 'get VRKeyboardStatus()'; },
    3: function cfg() { return '{IN_GAMESCOPE:!1}'; },
  };
  const exportsById = { 2: { qL: status }, 3: { TS: config } };
  const req = Object.assign((id) => {
    required.push(id);
    return exportsById[id];
  }, { m: modules });
  const found = findSteamExports(req);
  assert.equal(found.vrStatusStore, status);
  assert.equal(found.clientConfig, config);
  assert.deepEqual(required, ['2', '3']);
  assert.deepEqual(findSteamExports(null), { vrStatusStore: null, clientConfig: null });
});
