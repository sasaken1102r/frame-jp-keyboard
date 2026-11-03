// Which mode the stock VR keyboard types in (minimal or buffered), decided the way Steam decides it.
// Pure logic; the Steam lookups it needs are passed in (see steam.js's probeVrTarget).
//
// Steam's VR keyboard picks its mode when it opens for an overlay: minimal = bMinimal || !toSteamVR,
// where toSteamVR = bDispatchEventsToSteamVR && !(running in gamescope && the target overlay is one
// of Steam's own popups or browser views). The mode stays until the keyboard opens for another
// overlay. Separately, every keypress checks toSteamVR again to pick the exit: true sends through
// SteamClient.OpenVR.Keyboard.SendText (to SteamVR), false through
// SteamClient.Input.ControllerKeyboardSendText (gamescope's input method). Buffered mode only
// happens when toSteamVR is true.
//
// When a value cannot be read, we lean to minimal mode (one call per commit): a value we do not
// know counts as "in gamescope" and "Steam's own overlay", both of which make toSteamVR false.

/**
 * @typedef {object} VrTargetProbe
 * @property {boolean|null} inGamescope - Steam's IN_GAMESCOPE flag (null = could not read it)
 * @property {boolean|null} steamOverlay - The target overlay is a Steam popup or browser view
 *   (null = could not check)
 */

/**
 * @typedef {object} VrModeDecision
 * @property {boolean} buffered - Buffered mode (false = minimal)
 * @property {boolean} toSteamVR - Steam's check for the exit (true = OpenVR.Keyboard.SendText)
 * @property {'ControllerKeyboardSendText'|'OpenVR.Keyboard.SendText'} exit - Where text goes out
 * @property {{bMinimal: boolean, dispatch: boolean, inGamescope: boolean|null, steamOverlay: boolean|null}} basis -
 *   The values the decision came from (null = unknown, counted as true)
 */

/**
 * Steam's toSteamVR check, with unknown values counted on the minimal side.
 * @param {{bDispatchEventsToSteamVR?: boolean}|null|undefined} status - VRKeyboardStatus
 * @param {VrTargetProbe} probe - Values read from Steam
 * @returns {boolean} True when Steam sends to SteamVR (OpenVR.Keyboard.SendText)
 * @example
 * toSteamVR({ bDispatchEventsToSteamVR: true }, { inGamescope: true, steamOverlay: false }) // true
 */
export const toSteamVR = (status, probe) => !!status?.bDispatchEventsToSteamVR
  && (probe.inGamescope === false || probe.steamOverlay === false);

/**
 * Decide the mode and the exit for a VR keyboard status, like Steam does when the keyboard opens.
 * @param {{bMinimal?: boolean, bDispatchEventsToSteamVR?: boolean}|null|undefined} status - VRKeyboardStatus
 * @param {VrTargetProbe} probe - Values read from Steam
 * @returns {VrModeDecision} Decision
 * @example
 * decideVrMode({ bMinimal: false, bDispatchEventsToSteamVR: false }, { inGamescope: true, steamOverlay: true }).buffered // false
 */
export const decideVrMode = (status, probe) => {
  const vr = toSteamVR(status, probe);
  return {
    buffered: !status?.bMinimal && vr,
    toSteamVR: vr,
    exit: vr ? 'OpenVR.Keyboard.SendText' : 'ControllerKeyboardSendText',
    basis: {
      bMinimal: !!status?.bMinimal,
      dispatch: !!status?.bDispatchEventsToSteamVR,
      inGamescope: probe.inGamescope,
      steamOverlay: probe.steamOverlay,
    },
  };
};

/**
 * Follow the VR keyboard's mode over time: the mode is fixed when the keyboard opens for an overlay
 * (like Steam's), the exit is checked again on every look.
 * @returns {{observe: (status: object|null|undefined, probe: (overlayKey: string) => VrTargetProbe) => VrModeDecision}}
 *   observe: call with the current VRKeyboardStatus and a probe for the target overlay
 * @example
 * const tracker = createVrModeTracker();
 * tracker.observe(statusStore.VRKeyboardStatus, probeVrTarget).buffered
 */
export const createVrModeTracker = () => {
  /** Overlay the mode was fixed for ('' = closed). */
  let openKey = '';
  /** Steam starts in minimal mode, and keeps the last mode while closed or without a target key. */
  let buffered = false;

  return {
    /**
     * Look at the current status.
     * @param {object|null|undefined} status - VRKeyboardStatus
     * @param {(overlayKey: string) => VrTargetProbe} probe - Reads Steam's values for the target overlay
     * @returns {VrModeDecision} The mode fixed at open, with today's exit and basis
     * @example
     * tracker.observe(status, probeVrTarget)
     */
    observe: (status, probe) => {
      const key = status?.bIsOpen ? String(status.sOverlayKey || '') : '';
      const now = decideVrMode(status, probe(key));
      if (key && key !== openKey) buffered = now.buffered;
      openKey = key;
      // The basis is today's values; the mode is the one fixed at open (they can differ only when
      // Steam changed the status without reopening the keyboard).
      return { ...now, buffered };
    },
  };
};
