// Styles for the overlay. They live inside a shadow root, so they cannot leak into Steam's
// keyboard and Steam's styles cannot reach us. Class names are fjk- prefixed anyway.
//
// Look: a dark theme like common smartphone keyboards. High contrast and large glyphs,
// because the panel is small (854 x 239 CSS px) and read through a VR headset.
//
// Geometry of the 854 x 239 key panel (minimal mode):
//   padding 3 px top/bottom, 4 px left/right -> content 846 x 233
//   key rows: 4 x 56 px with 3 px gaps (every page uses the full height)
//   kana page: composition panel 336 px | gap 6 px | flick pad 504 px
//     flick pad columns (weights 1 : 1.35 : 1.35 : 1.35 : 1, 3 px gaps): 80.7 / 109 / 109 / 109 / 80.7 px
//     composition panel: preedit line 30 px, the candidate grid (35 px rows, 4 px gaps: 4 rows), then
//     a 36 px bar with the close button, cut / copy / paste, the mic, the update indicator and
//     "Steam ⌨" (32 px tall targets)
//   QWERTY and numbers: full width 846 px; suggestion strip 36 px + gap 3 px, then 4 key rows of
//     46.25 px (3 px gaps)
//   symbols (記号): full width, 4 x 56 px rows (8 symbols per row need the width)

export const OVERLAY_CSS = `
:host { all: initial; }
* { box-sizing: border-box; touch-action: none; user-select: none; -webkit-user-select: none; }
[hidden] { display: none !important; }
.fjk-root {
  --bg: #1b1c1f; --key: #3b3e43; --key-edge: #54585f; --side: #2a2c30; --side-edge: #43464c;
  --text: #f1f3f4; --dim: #9aa0a6; --pressed: #5f6368; --accent: #8ab4f8; --accent-text: #0b1b33;
  --pad: 504px;
  position: absolute; inset: 0; display: flex; flex-direction: column; padding: 3px 4px;
  background: var(--bg); color: var(--text);
  font-family: "Noto Sans CJK JP", "Noto Sans JP", "Motiva Sans", sans-serif;
  touch-action: none; overflow: hidden;
}
.fjk-main { flex: 1 1 auto; min-height: 0; display: flex; gap: 6px; }

/* Composition panel (kana page only): preedit on top, candidate grid below. */
.fjk-left {
  position: relative; flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 4px;
  border-radius: 8px; background: #202124; border: 1px solid #2f3236; padding: 0 4px 4px;
}
.fjk-topline {
  flex: 0 0 30px; height: 30px; min-height: 0; display: flex; align-items: center; gap: 6px; min-width: 0;
  border-bottom: 1px solid #33363b;
}
.fjk-preedit {
  flex: 0 1 auto; max-width: 100%; overflow: hidden; white-space: nowrap;
  display: flex; align-items: center; padding: 0 4px; font-size: 21px; line-height: 1;
}
.fjk-pre { text-decoration: underline; text-decoration-color: var(--dim); text-underline-offset: 4px; }
.fjk-seg {
  background: var(--accent); color: var(--accent-text); border-radius: 3px;
  text-decoration-color: var(--accent-text); padding: 1px 0;
}
.fjk-caret {
  display: inline-block; width: 2px; height: 22px; margin: 0 1px; background: var(--accent);
  animation: fjk-blink 1s steps(1) infinite;
}
@keyframes fjk-blink { 50% { opacity: 0; } }
.fjk-stock {
  flex: 0 0 auto; margin-left: auto; padding: 2px 10px; border-radius: 11px;
  font-size: 13px; color: var(--dim); border: 1px solid var(--side-edge);
}
.fjk-stock.fjk-pressed { background: var(--pressed); color: var(--text); }
/* Close-keyboard button: left end of the kana bar and of the English strip. */
.fjk-close {
  flex: 0 0 44px; width: 44px; height: 30px; display: flex; align-items: center; justify-content: center;
  border-radius: 8px; border: 1px solid var(--side-edge); color: #c7ccd3; background: var(--side);
}
.fjk-close .fjk-icon { width: 26px; height: 26px; }
.fjk-close.fjk-pressed { background: var(--pressed); color: var(--text); }
.fjk-cands {
  position: relative; flex: 1 1 0; min-height: 0; display: flex; flex-wrap: wrap; align-content: flex-start;
  gap: 4px; overflow: hidden;
}
.fjk-cand {
  flex: 0 0 auto; height: 35px; max-width: 100%; display: flex; align-items: center; padding: 0 12px;
  border-radius: 6px; background: #2a2c30; border: 1px solid #3a3d42;
  font-size: 20px; color: var(--text); white-space: nowrap; overflow: hidden;
}
.fjk-cand.fjk-selected { background: #394457; border-color: var(--accent); color: #fff; }
.fjk-cands.fjk-stale .fjk-cand { opacity: 0.4; }
.fjk-cand.fjk-pressed { background: var(--pressed); }
.fjk-placeholder {
  position: absolute; left: 0; right: 0; top: 34px; bottom: 44px; display: flex; align-items: center;
  justify-content: center; padding: 0 16px; text-align: center; font-size: 14px; color: #6f757c;
  pointer-events: none;
}

/* Key pages: the flick pad on the right of the kana page, full width otherwise. */
.fjk-right { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 3px; }
.fjk-split .fjk-right { flex: 0 0 var(--pad); width: var(--pad); }
.fjk-pages { flex: 1 1 auto; display: flex; min-height: 0; min-width: 0; }

/* Strip above the full-width pages: close | English word and suggestions | update, Steam ⌨. */
.fjk-suggest {
  flex: 0 0 36px; height: 36px; min-height: 0; display: flex; align-items: stretch; gap: 6px;
  border-bottom: 1px solid #33363b;
}
.fjk-sugg-list { flex: 1 1 0; min-width: 0; display: flex; align-items: stretch; overflow: hidden; }
.fjk-sugg {
  flex: 1 1 0; min-width: 64px; max-width: 240px; display: flex; align-items: center; justify-content: center;
  padding: 0 8px; border-radius: 6px; font-size: 21px; color: var(--text); white-space: nowrap; overflow: hidden;
}
.fjk-sugg + .fjk-sugg { box-shadow: -1px 0 0 #33363b; }
.fjk-sugg.fjk-sugg-typed { color: var(--dim); font-style: italic; }
.fjk-sugg.fjk-sugg-correction { color: #c9d7f2; }
.fjk-sugg.fjk-pressed { background: var(--pressed); }
.fjk-sugg.fjk-sugg-comp {
  flex: 0 0 auto; max-width: 45%; justify-content: flex-start; padding: 0 14px; font-size: 22px;
  background: #202124; border-radius: 6px; box-shadow: none;
}
.fjk-sugg.fjk-sugg-comp + .fjk-sugg-list { border-left: 1px solid #33363b; }
.fjk-page { flex: 1 1 auto; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.fjk-row { flex: 1 1 0; display: flex; gap: 3px; min-height: 0; }
.fjk-spacer { flex: 1 1 0; }
.fjk-key {
  position: relative; flex: 1 1 0; min-width: 0; display: flex; align-items: center; justify-content: center;
  border-radius: 8px; background: var(--key); border: 1px solid var(--key-edge);
  box-shadow: 0 2px 0 rgba(0, 0, 0, 0.45);
  font-size: 32px; line-height: 1; cursor: pointer; color: var(--text);
  transition: background-color 60ms linear;
}
.fjk-key.fjk-side { background: var(--side); border-color: var(--side-edge); font-size: 22px; color: #dde1e5; }
.fjk-key.fjk-pressed { background: var(--pressed); box-shadow: none; transform: translateY(1px); }
.fjk-key.fjk-long { background: var(--accent); color: var(--accent-text); }
.fjk-key.fjk-accent { background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 700; }
.fjk-key.fjk-accent.fjk-pressed { background: #aecbfa; }
.fjk-key.fjk-on { border-color: var(--accent); color: var(--accent); }
.fjk-key.fjk-lock { background: #394457; }
/* An armed one-shot Ctrl / Alt is filled, so it is hard to miss before the next key. */
.fjk-key.fjk-on[data-fjk-id="ctrl"], .fjk-key.fjk-on[data-fjk-id="alt"] { background: #394457; }
.fjk-page-kana .fjk-key[data-fjk-id="punct"], .fjk-page-kana .fjk-key[data-fjk-id="modify"] { font-size: 22px; }
.fjk-page-kana .fjk-key[data-fjk-id="space"], .fjk-page-kana .fjk-key[data-fjk-id="enter"] { font-size: 20px; }
.fjk-char { font-size: 28px; }
.fjk-key.fjk-symbol { font-size: 26px; }
.fjk-page-qwerty .fjk-key[data-fjk-id="space"], .fjk-page-num .fjk-key[data-fjk-id="space"],
.fjk-page-num2 .fjk-key[data-fjk-id="space"] { font-size: 18px; color: var(--dim); }
.fjk-page-sym1 .fjk-key[data-fjk-id="space"], .fjk-page-sym2 .fjk-key[data-fjk-id="space"] { font-size: 20px; }
.fjk-root.fjk-composing .fjk-key[data-fjk-id="space"] { color: var(--text); font-size: 20px; }
.fjk-icon {
  width: 30px; height: 30px; display: block; fill: none; stroke: currentColor;
  stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round;
}
.fjk-page-qwerty .fjk-icon, .fjk-page-num .fjk-icon, .fjk-page-num2 .fjk-icon,
.fjk-page-sym1 .fjk-icon, .fjk-page-sym2 .fjk-icon { width: 26px; height: 26px; }
.fjk-up { position: absolute; top: 3px; right: 6px; font-size: 13px; color: var(--dim); }
.fjk-m-kana, .fjk-m-en { color: var(--dim); font-size: 17px; }
.fjk-key[data-mode="kana"] .fjk-m-kana, .fjk-key[data-mode="qwerty"] .fjk-m-en { color: var(--text); font-size: 23px; font-weight: 700; }

/* Flick guide. */
.fjk-guide { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; }
.fjk-cell {
  position: absolute; display: flex; align-items: center; justify-content: center;
  border-radius: 8px; background: #4a4e55; color: #fff; font-size: 30px;
  border: 1px solid #6b7078; box-shadow: 0 3px 10px rgba(0, 0, 0, 0.6);
}
.fjk-cell.fjk-empty { opacity: 0.35; }
.fjk-cell.fjk-active { background: var(--accent); color: var(--accent-text); border-color: var(--accent); transform: scale(1.08); }

/* Kana page: bar under the candidates with the close button (left), the update indicator and
   "Steam ⌨" (right). */
.fjk-kbar {
  flex: 0 0 36px; height: 36px; min-height: 0; display: flex; align-items: center; gap: 6px;
  padding-top: 3px; border-top: 1px solid #33363b;
}
.fjk-kbar-space { flex: 1 1 0; }
/* Panel buttons, identical in the kana bar and the English strip (.fjk-btnrow): 32 px tall
   targets, easier to hit with a VR laser. */
.fjk-btnrow .fjk-close { flex: 0 0 52px; width: 52px; height: 32px; align-self: center; }
.fjk-btnrow .fjk-stock {
  flex: 0 0 auto; margin-left: 0; height: 32px; align-self: center; display: flex; align-items: center;
  padding: 0 14px; border-radius: 8px; background: var(--side); color: #c7ccd3; font-size: 14px;
}

/* Update indicator: a dot inside a 52 px button, in the kana bar and in the English strip; see
   ui.js's renderUpdate. Hidden while something is being typed (update.js's isIndicatorShown). */
.fjk-update { display: flex; align-items: center; justify-content: center; cursor: pointer; }
.fjk-update-dot {
  width: 14px; height: 14px; border-radius: 50%;
  background: rgba(255, 255, 255, 0.14); border: 1px solid var(--side-edge);
}
.fjk-update.fjk-update-badge .fjk-update-dot { background: var(--accent); border-color: var(--accent); box-shadow: 0 0 4px var(--accent); }
.fjk-btnrow .fjk-update {
  flex: 0 0 52px; height: 32px; align-self: center; border-radius: 8px; border: 1px solid var(--side-edge);
  background: var(--side);
}
.fjk-btnrow .fjk-update.fjk-pressed { background: var(--pressed); }
/* Cut / copy / paste icon buttons: 52 px in the English strip, 42 px in the kana bar (below). */
.fjk-clips { flex: 0 0 auto; display: flex; gap: 6px; align-self: center; margin-left: 10px; }
.fjk-clip {
  width: 52px; height: 32px; display: flex; align-items: center; justify-content: center; border-radius: 8px;
  border: 1px solid var(--side-edge); background: var(--side); color: #c7ccd3; font-size: 14px; cursor: pointer;
}
.fjk-clip.fjk-pressed { background: var(--pressed); color: var(--text); }
/* The kana bar is narrow (326 px inside): icon buttons, 36 px wide (room for the mic), and slightly
   smaller neighbours. "Steam ⌨" may shrink (clipped) rather than push past the panel with a wider font. */
.fjk-kbar { gap: 4px; }
.fjk-kbar .fjk-clips { margin-left: 0; gap: 4px; }
.fjk-clip .fjk-icon { width: 22px; height: 22px; }
.fjk-kbar .fjk-clip { width: 36px; }
.fjk-kbar .fjk-close { flex: 0 0 42px; width: 42px; }
.fjk-kbar .fjk-update { flex: 0 0 32px; width: 32px; }
.fjk-kbar .fjk-stock { flex: 0 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; padding: 0 6px; font-size: 13px; }
/* The banner (checking / confirm / manual / error): just above the kana bar on the kana page,
   under the strip's right end (where the indicator is) on the full-width pages. */
.fjk-update-banner {
  position: absolute; right: 6px; top: 42px; z-index: 5; max-width: 300px;
  padding: 8px 10px; border-radius: 8px; background: #202124; border: 1px solid #3a3d42;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.55); font-size: 13px; line-height: 1.35; color: var(--text);
}
.fjk-split .fjk-update-banner { right: auto; top: auto; left: 10px; bottom: 48px; }
.fjk-update-detail { margin-top: 4px; color: var(--dim); font-size: 11px; }
.fjk-update-actions { display: flex; gap: 6px; margin-top: 6px; }
.fjk-update-btn {
  flex: 1 1 0; text-align: center; padding: 5px 0; border-radius: 6px; font-size: 12px;
  background: var(--key); border: 1px solid var(--key-edge); color: var(--text); cursor: pointer;
}
.fjk-update-btn.fjk-update-yes { background: var(--accent); color: var(--accent-text); border-color: var(--accent); font-weight: 700; }

/* Voice input (voice.js, ui.js's renderVoice). The mic: left of the update indicator, in the kana bar
   and the English strip; red while recording, an accent outline while a voice card is open, and a
   small download badge while the model is not downloaded. */
.fjk-mic { position: relative; display: flex; align-items: center; justify-content: center; cursor: pointer; color: #c7ccd3; }
.fjk-btnrow .fjk-mic {
  flex: 0 0 52px; width: 52px; height: 32px; align-self: center; border-radius: 8px;
  border: 1px solid var(--side-edge); background: var(--side);
}
.fjk-kbar .fjk-mic { flex: 0 0 36px; width: 36px; }
.fjk-mic .fjk-icon { width: 22px; height: 22px; }
.fjk-mic.fjk-pressed { background: var(--pressed); color: var(--text); }
.fjk-mic.fjk-mic-open { border-color: var(--accent); color: var(--accent); }
.fjk-mic.fjk-mic-rec { background: #b3261e; border-color: #e0574b; color: #fff; }
.fjk-mic-badge {
  display: none; position: absolute; top: -5px; right: -5px; width: 15px; height: 15px; border-radius: 50%;
  background: var(--accent); color: var(--accent-text); align-items: center; justify-content: center;
}
.fjk-mic.fjk-mic-missing .fjk-mic-badge { display: flex; }
.fjk-mic-badge .fjk-icon { width: 11px; height: 11px; stroke-width: 3.4; }
/* Recording / confirm on the kana page: the candidate area, the top line and the bar change. */
.fjk-left.fjk-voicing .fjk-cands, .fjk-left.fjk-voicing .fjk-placeholder,
.fjk-root.fjk-vline-on .fjk-preedit { display: none; }
/* The top line's header (confirm, cards). */
.fjk-vline {
  flex: 1 1 auto; min-width: 0; height: 100%; display: flex; align-items: center; gap: 8px; padding: 0 4px;
  overflow: hidden; white-space: nowrap; font-size: 13px; color: var(--dim);
}
.fjk-vline-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.fjk-vline-meta { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
.fjk-vpanel { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; padding: 6px 6px 0; overflow: hidden; }
.fjk-vrec, .fjk-vconf { display: flex; flex-direction: column; min-height: 0; }
.fjk-vrec { flex: 1 1 0; padding-bottom: 6px; }
.fjk-vconf { flex: 1 1 0; gap: 8px; padding-bottom: 6px; }
.fjk-vhead { display: flex; align-items: center; gap: 7px; font-size: 14px; white-space: nowrap; }
.fjk-velapsed { margin-left: auto; color: var(--dim); font-variant-numeric: tabular-nums; }
.fjk-vdot { flex: 0 0 9px; width: 9px; height: 9px; border-radius: 50%; background: #e0574b; animation: fjk-pulse 1.2s ease-in-out infinite; }
.fjk-vstopping .fjk-vdot { animation: none; background: var(--dim); }
/* "The model is working": three dots lit in turn (CSS only; still with reduced motion). In place
   of the waveform while transcribing, and after the words while speech waits to be written (pending). */
.fjk-vdots { flex: 0 0 auto; display: inline-flex; align-items: center; align-self: center; gap: 3px; margin-left: 4px; }
.fjk-vdots > span {
  width: 4px; height: 4px; border-radius: 50%; background: currentColor; opacity: 0.25;
  animation: fjk-vdots 1.2s ease-in-out infinite;
}
.fjk-vdots > span:nth-child(2) { animation-delay: 0.2s; }
.fjk-vdots > span:nth-child(3) { animation-delay: 0.4s; }
@keyframes fjk-vdots { 0%, 60%, 100% { opacity: 0.25; } 30% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .fjk-vdots > span { animation: none; opacity: 0.7; } }
.fjk-vhead .fjk-vdots { display: none; }
.fjk-vhead.fjk-vstopping .fjk-vdots { display: inline-flex; }
/* After 停止 the dots take the waveform's place. */
.fjk-vhead-mini.fjk-vstopping .fjk-vlevels-mini { display: none; }
/* Same width as the 14 bars (14 x 4 px + 13 x 2 px), so the words beside them do not move. */
.fjk-vhead-mini .fjk-vdots { width: 82px; margin-left: 0; justify-content: center; }
@keyframes fjk-pulse { 50% { opacity: 0.3; } }
.fjk-vlevel { background: #e8eaed; transition: height 90ms linear; }
/* The kana panel's top line while recording: the listening line, the time at the right end. */
.fjk-topline .fjk-vhead { flex: 1 1 auto; min-width: 0; height: 100%; padding: 0 4px; }
/* The words fill the rest of the candidate area; longer text scrolls (a laser drag, like the
   candidate grid: see ui.js's moveGesture), starting at the end. */
.fjk-vtext {
  flex: 0 1 auto; min-height: 0; overflow: hidden; padding: 6px 9px; border-radius: 8px; background: #24262a;
  border: 1px solid #3c4043; font-size: 15px; line-height: 1.45; color: var(--text);
}
/* While recording the words take the whole candidate area; the hint shows until the first words. */
.fjk-vtext.fjk-vrec-text { flex: 1 1 0; }
/* Words scrolled out above: the top edge fades (only then; see ui.js's syncRecordFade). */
.fjk-vtext.fjk-vrec-text.fjk-vfade {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 28px);
  mask-image: linear-gradient(to bottom, transparent 0, #000 28px);
}
.fjk-vtext .fjk-vdots { vertical-align: middle; }
.fjk-vhint { font-size: 13px; line-height: 1.55; color: var(--dim); }
/* The words being confirmed, editable: one span per character (taps place the caret, see ui.js's
   boxIndexAt); the border turns accent once the caret is placed or a reading is typed into it. */
.fjk-vbox { position: relative; white-space: pre-wrap; overflow-wrap: anywhere; cursor: text; }
.fjk-vbox.fjk-vediting { border-color: var(--accent); }
.fjk-vcaret, .fjk-vbox .fjk-caret {
  display: inline-block; width: 2px; height: 1.15em; margin: 0 -1px; vertical-align: -0.2em;
  background: var(--accent); animation: fjk-blink 1s steps(1) infinite;
}
.fjk-vbox .fjk-pre { color: var(--accent); text-decoration-color: var(--accent); text-decoration-thickness: 2px; }
.fjk-vbox .fjk-seg { color: var(--accent-text); text-decoration-color: var(--accent-text); }
@media (prefers-reduced-motion: reduce) { .fjk-vcaret, .fjk-vbox .fjk-caret { animation: none; } }
.fjk-vchips { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; }
.fjk-vbtn {
  flex: 0 0 auto; height: 30px; padding: 0 10px; display: flex; align-items: center; justify-content: center; gap: 5px;
  border-radius: 8px; border: 1px solid var(--side-edge); background: var(--side); color: #e8eaed;
  font-size: 13px; white-space: nowrap; cursor: pointer;
}
.fjk-vbtn .fjk-icon { width: 16px; height: 16px; }
.fjk-vbtn.fjk-pressed { background: var(--pressed); color: var(--text); }
.fjk-btnrow .fjk-vbtn { height: 32px; align-self: center; padding: 0 14px; font-size: 14px; }
.fjk-vbtn.fjk-vstop { min-width: 100px; background: #b3261e; border-color: #e0574b; color: #fff; font-weight: 700; }
.fjk-vbtn.fjk-vstop.fjk-pressed { background: #8c1d18; }
.fjk-vbtn.fjk-vdisabled { opacity: 0.45; }
.fjk-vsquare { width: 10px; height: 10px; border-radius: 2px; background: currentColor; }
.fjk-vcommit-hint { flex: 1 1 auto; min-width: 0; text-align: right; font-size: 11px; line-height: 1.3; color: var(--dim); white-space: nowrap; }
.fjk-vhint-line { display: block; overflow: hidden; text-overflow: ellipsis; }
/* The kana panel is narrow: the first line of its hint wraps (evenly) rather than being cut. */
.fjk-vchips .fjk-vhint-line { white-space: normal; text-wrap: balance; }
/* A reading typed into the kana box: the box keeps about three lines at the top, the candidates
   fill the space below it, and もう一度話す / 取消 step aside until the reading is committed. */
.fjk-left.fjk-vcomposing > .fjk-topline { order: -2; }
.fjk-left.fjk-vcomposing > .fjk-vpanel { order: -1; flex: 0 1 auto; }
.fjk-left.fjk-voicing.fjk-vcomposing .fjk-cands { display: flex; }
.fjk-vcomposing .fjk-vconf { flex: 0 1 auto; padding-bottom: 0; }
.fjk-vcomposing .fjk-vchips { display: none; }
.fjk-vcomposing .fjk-vconf > .fjk-vtext { max-height: 78px; }
/* Keys while recording: dimmed (and inert, see ui.js's startGesture). */
.fjk-root.fjk-voice-dim .fjk-pages { opacity: 0.4; }
/* Recording / confirm on the full-width pages: the strip shows only the voice line. */
.fjk-suggest.fjk-voicing > :not(.fjk-vstrip) { display: none !important; }
.fjk-suggest:not(.fjk-voicing) > .fjk-vstrip { display: none; }
.fjk-vstrip { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 6px; }
.fjk-vstrip .fjk-vhead { flex: 0 0 auto; padding: 0 6px; }
/* Mini waveform in the strip (in place of "聞いています"): 14 bars, fixed width. */
.fjk-vlevels-mini { flex: 0 0 auto; height: 24px; display: flex; align-items: center; gap: 2px; }
.fjk-vlevels-mini .fjk-vlevel { flex: 0 0 4px; width: 4px; height: 3px; border-radius: 2px; }
.fjk-vstrip-text {
  flex: 1 1 0; min-width: 0; height: 32px; line-height: 30px; padding: 0 10px; border-radius: 8px;
  background: #202124; border: 1px solid #2f3236; font-size: 17px; white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis;
}
/* Confirming: the strip grows to two lines; the words wrap in their box, もう一度話す / 取消 and
   the hint stand at its right. */
.fjk-suggest.fjk-vconfirm { flex-basis: 64px; height: 64px; }
.fjk-vstrip-box {
  flex: 1 1 0; min-width: 0; align-self: stretch; margin: 3px 0; padding: 3px 10px;
  font-size: 17px; line-height: 1.4;
}
.fjk-vstrip-side { flex: 0 0 auto; display: flex; flex-direction: column; justify-content: center; gap: 4px; }
.fjk-vstrip-side-row { display: flex; justify-content: flex-end; gap: 6px; }
.fjk-vstrip-side .fjk-vbtn { height: 28px; }
/* Recording: the newest words stay in view; the start is cut at the left. */
.fjk-vstrip-text.fjk-vtail { display: flex; justify-content: flex-end; text-overflow: clip; }
.fjk-vstrip-words { flex: 0 0 auto; }
/* Voice cards (download prompt, progress, error) over the left part of the keys, or over the
   candidate area on the kana page; short notices (ready, a recording error) use the same place. */
.fjk-vcard {
  position: absolute; z-index: 4; left: 4px; top: 42px; bottom: 3px; width: 336px; padding: 10px 12px;
  display: flex; flex-direction: column; gap: 6px; overflow: hidden; border-radius: 10px;
  background: #24262a; border: 1px solid #3c4043; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); color: var(--text);
}
.fjk-split .fjk-vcard { top: 35px; bottom: 46px; }
.fjk-vcard-title { font-size: 15px; font-weight: 700; line-height: 1.3; }
.fjk-vcard-danger { color: #f6aea9; }
.fjk-vcard-body { font-size: 12px; line-height: 1.5; color: #e8eaed; }
.fjk-vcard-meta { font-size: 11px; line-height: 1.4; color: var(--dim); }
.fjk-vprogress { flex: 0 0 7px; height: 7px; border-radius: 4px; background: #3b3e43; overflow: hidden; }
.fjk-vprogress-fill { height: 100%; border-radius: 4px; background: var(--accent); }
.fjk-vcard-numbers { display: flex; font-size: 12px; font-variant-numeric: tabular-nums; }
.fjk-vcard-done { flex: 1 1 auto; }
.fjk-vcard-left { color: var(--dim); }
.fjk-vcard-actions { margin-top: auto; display: flex; gap: 6px; justify-content: flex-end; }
.fjk-vcard-btn {
  flex: 0 0 auto; height: 30px; min-width: 64px; padding: 0 12px; display: flex; align-items: center;
  justify-content: center; border-radius: 8px; background: var(--side); border: 1px solid var(--side-edge);
  color: #e8eaed; font-size: 13px; cursor: pointer;
}
.fjk-vcard-btn.fjk-vcard-primary { min-width: 104px; background: var(--accent); border-color: var(--accent); color: var(--accent-text); font-weight: 700; }
.fjk-vcard-ready, .fjk-vcard-notice { bottom: auto; min-height: 96px; align-items: center; justify-content: center; text-align: center; }
.fjk-split .fjk-vcard-ready, .fjk-split .fjk-vcard-notice { bottom: 46px; background: #202124; border-color: transparent; box-shadow: none; }
.fjk-vcard-check {
  width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
  background: var(--accent); color: var(--accent-text);
}
.fjk-vcard-check .fjk-icon { width: 18px; height: 18px; stroke-width: 2.6; }

.fjk-reenable {
  position: absolute; right: 2px; top: 2px; width: 44px; height: 26px; border-radius: 13px;
  display: flex; align-items: center; justify-content: center;
  background: rgba(138, 180, 248, 0.9); color: #0b1b33; font-size: 15px; font-weight: 700; cursor: pointer;
  font-family: "Noto Sans CJK JP", "Noto Sans JP", sans-serif; touch-action: none;
}
`;
