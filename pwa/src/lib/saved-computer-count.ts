/**
 * How many credential records this browser last saw, kept beside IndexedDB.
 * A suspended Android browser can answer a read with an empty store; the
 * count tells that apart from a browser that never paired. Only a number.
 */
export const SAVED_COUNT_KEY = "pairfob.saved-computers.v1";

export function savedComputerCount(): number {
  try {
    const value = Number(localStorage.getItem(SAVED_COUNT_KEY));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function rememberSavedCount(count: number): void {
  try {
    if (count > 0) localStorage.setItem(SAVED_COUNT_KEY, String(count));
    else localStorage.removeItem(SAVED_COUNT_KEY);
  } catch {
    // A stale positive count would hold boot on a store that is really empty.
    try { localStorage.removeItem(SAVED_COUNT_KEY); } catch { /* storage unavailable */ }
  }
}

/** The reader chose to pair again although saved computers were expected. */
export function forgetSavedComputerCount(): void {
  rememberSavedCount(0);
}
