/**
 * Web Audio cue for critical notification pushes (task 4.5, ui-ux-hardening).
 *
 * Module-singleton AudioContext keeps at most one context alive; every
 * failure path (no Web Audio, suspended context, blocked vibration) is
 * swallowed so the cue can never throw during render or event handling.
 *
 * Requirements: 6.6.
 */

let _ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  try {
    if (!_ctx) _ctx = new AudioContext();
    return _ctx;
  } catch {
    return null;
  }
}

export function playCriticalCue(): void {
  try {
    (navigator as Navigator & { vibrate?: (pattern: number | number[]) => boolean }).vibrate?.([
      120,
    ]);
  } catch {
    // Vibration unsupported or blocked — ignore.
  }

  const ctx = getCtx();
  if (!ctx) return;

  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.18);
  } catch {
    // Audio failures must never surface to the operator UI.
  }
}
