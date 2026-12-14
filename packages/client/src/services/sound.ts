// ============================================================================
// @mind-sculptor/client — Zero-Asset Web Audio API Sound Synthesizer
// ============================================================================

export type SoundCue = 'cast' | 'resolve' | 'attack' | 'turn' | 'prompt' | 'draw';

const STORAGE_KEY = 'mindsculptor_sound_enabled';

let audioCtx: AudioContext | null = null;
let enabledCache: boolean | null = null;

export function isSoundEnabled(): boolean {
  if (enabledCache !== null) return enabledCache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    enabledCache = raw === null ? true : raw === '1';
  } catch {
    enabledCache = true;
  }
  return enabledCache;
}

export function setSoundEnabled(next: boolean): boolean {
  enabledCache = next;
  try {
    localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {}
  return next;
}

export function toggleSound(): boolean {
  return setSoundEnabled(!isSoundEnabled());
}

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  endFreq: number,
  startOffset: number,
  duration: number,
  type: OscillatorType,
  gainPeak: number
): void {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
  }
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function playSound(cue: SoundCue): void {
  if (!isSoundEnabled()) return;
  const ctx = getCtx();
  if (!ctx) return;

  try {
    switch (cue) {
      case 'cast':
        playTone(ctx, 330, 520, 0, 0.12, 'triangle', 0.06);
        playTone(ctx, 495, 660, 0.06, 0.14, 'sine', 0.045);
        break;
      case 'resolve':
        playTone(ctx, 523.25, 523.25, 0, 0.09, 'sine', 0.045);
        playTone(ctx, 659.25, 783.99, 0.06, 0.15, 'triangle', 0.05);
        break;
      case 'attack':
        playTone(ctx, 180, 95, 0, 0.14, 'sawtooth', 0.05);
        break;
      case 'draw':
        playTone(ctx, 420, 600, 0, 0.07, 'sine', 0.03);
        break;
      case 'turn':
        playTone(ctx, 392, 587.33, 0, 0.16, 'triangle', 0.045);
        break;
      case 'prompt':
        playTone(ctx, 587.33, 587.33, 0, 0.08, 'sine', 0.05);
        playTone(ctx, 880, 880, 0.09, 0.13, 'sine', 0.05);
        break;
    }
  } catch {
    // Ignore Web Audio autoplay blocks cleanly
  }
}
