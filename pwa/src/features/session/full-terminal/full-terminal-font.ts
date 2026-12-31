import { clamp, FULL_TERM_FONT_MAX, FULL_TERM_FONT_MIN } from "./full-terminal-fit";

const preference = "pairfob:terminal-pinch:v1";

export function readTerminalFont(): number | null {
  try {
    const value = Number(localStorage.getItem(preference));
    return Number.isFinite(value) && value > 0 ? clamp(value, FULL_TERM_FONT_MIN, FULL_TERM_FONT_MAX) : null;
  } catch { return null; }
}

export function storeTerminalFont(value: number | null): void {
  try {
    if (value === null) localStorage.removeItem(preference);
    else localStorage.setItem(preference, String(value));
  } catch { return; }
}
