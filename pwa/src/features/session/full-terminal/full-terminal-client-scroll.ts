import type { Terminal } from "@xterm/xterm";
import { followCursor } from "./full-terminal-lift";
import { dispatchEncoderWheel, reportsWheel, type ScrollAt } from "./full-terminal-scroll";

/** A raw attach stream's history belongs to the viewer, not the remote PTY. */
export const CLIENT_TERMINAL_HISTORY = 1000;

export function reportsLiveWheel(terminal: Terminal): boolean {
  const buffer = terminal.buffer.active;
  return !(buffer.type === "normal" && buffer.viewportY < buffer.baseY) && reportsWheel(terminal.modes.mouseTrackingMode);
}

export function canGlideHistory(terminal: Terminal, direction: "up" | "down"): boolean {
  const buffer = terminal.buffer.active;
  return buffer.type === "normal" && !reportsWheel(terminal.modes.mouseTrackingMode)
    && (direction === "up" ? buffer.viewportY > 0 : buffer.viewportY < buffer.baseY);
}

export function scrollHistory(terminal: Terminal, lines: number): void {
  const buffer = terminal.buffer.active;
  const inHistory = buffer.viewportY < buffer.baseY;
  terminal.scrollLines(lines);
  if (inHistory !== (buffer.viewportY < buffer.baseY)) followCursor(terminal.element?.parentElement ?? null, terminal);
}

/**
 * Raw-stream viewers scroll their own main buffer. A TUI that requested mouse
 * input gets xterm's own encoder, which knows its current mouse protocol.
 * Never let xterm's no-scrollback fallback type arrows into a shell or editor.
 */
export function scrollClientTerminal(
  terminal: Terminal,
  host: HTMLElement,
  direction: "up" | "down",
  lines: number,
  source: "wheel" | "page_key",
  at?: ScrollAt,
): boolean {
  const delta = direction === "up" ? -1 : 1;
  const count = Math.min(160, Math.max(1, Math.round(lines)));
  if (source === "page_key") {
    const hostScroll = terminal.buffer.active.type === "normal"
      && terminal.modes.mouseTrackingMode === "none"
      // Bracketed paste keeps shell line editors local; e.g. less -X wants keys.
      && (!terminal.modes.applicationCursorKeysMode || terminal.modes.bracketedPasteMode);
    if (hostScroll) scrollHistory(terminal, delta * count);
    else terminal.input(direction === "up" ? "\x1b[5~" : "\x1b[6~");
    return true;
  }
  if (reportsLiveWheel(terminal)) {
    const screen = host.querySelector<HTMLElement>(".xterm-screen");
    if (!screen) return false;
    const box = screen.getBoundingClientRect();
    const column = Math.min(terminal.cols - 1, Math.max(0, at?.column ?? 0));
    const row = Math.min(terminal.rows - 1, Math.max(0, at?.row ?? 0));
    for (let line = 0; line < count; line++) dispatchEncoderWheel(screen, new WheelEvent("wheel", {
      bubbles: true, cancelable: true, deltaMode: 1, deltaY: delta,
      clientX: box.left + (column + 0.5) * box.width / terminal.cols,
      clientY: box.top + (row + 0.5) * box.height / terminal.rows,
    }));
    return true;
  }
  if (terminal.buffer.active.type === "normal") {
    scrollHistory(terminal, delta * count);
    return true;
  }
  return false;
}
