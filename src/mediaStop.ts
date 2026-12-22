/**
 * Tiny indirection so views can stop native HLS without importing hlsPlayer
 * (hlsPlayer imports helpers for `log`).
 */
let stopNative: ((key?: string) => void) | null = null;
let suspended = false;

export function registerNativeStop(fn: (key?: string) => void): void {
  stopNative = fn;
}

/** Stop one instance by key, or every native player when `key` is omitted. */
export function stopNativePlayback(key?: string): void {
  stopNative?.(key);
}

/** The page is going away: stop everything, and let nothing fail over to a new stream. */
export function suspendPlayback(): void {
  suspended = true;
  stopNative?.();
}

export function resumePlayback(): void {
  suspended = false;
}

export function isPlaybackSuspended(): boolean {
  return suspended;
}
