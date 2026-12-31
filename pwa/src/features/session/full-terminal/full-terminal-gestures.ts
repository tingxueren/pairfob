import type { Terminal } from "@xterm/xterm";
import { termFontPx } from "../../settings/preferences-store";
import { bindTerminalCopyKey } from "./full-terminal-copy";
import { followCursor } from "./full-terminal-lift";
import { canGlideHistory, reportsLiveWheel, scrollHistory } from "./full-terminal-client-scroll";
import { terminalTouchSelection } from "./full-terminal-touch-selection";
import { bindFontPinch, cssCellOf, terminalCellAt } from "./full-terminal-fit";
import { bindHostScroll, reportsWheel, type RemoteScroll } from "./full-terminal-scroll";

export function bindTerminalGestures(host: HTMLElement, terminal: Terminal, options: {
  scroll: RemoteScroll;
  pageLines: () => number;
  version: () => number;
  local: () => boolean;
  font: () => number | null;
  zoom: (px: number) => void;
  resize: () => void;
}) {
  let pinchResizeTimer = 0;
  const selection = terminalTouchSelection(host, terminal, options.version);
  const cellAt = (clientX: number, clientY: number) => terminalCellAt(host, terminal, clientX, clientY);
  const history: RemoteScroll = (direction, lines) => scrollHistory(terminal, direction === "up" ? -lines : lines);
  const unbindScroll = bindHostScroll(host, options.scroll, cellAt, {
    scrollOwner: () => `${options.version()}:${options.local()}:${terminal.buffer.active.type}:${terminal.modes.mouseTrackingMode}`,
    historyScroll: () => options.local() && terminal.buffer.active.type === "normal" && !reportsLiveWheel(terminal) ? history : undefined,
    canGlide: direction => options.local() && canGlideHistory(terminal, direction),
    selection,
    panXScroller: () => host.classList.contains("is-pan") ? host.querySelector<HTMLElement>(".full-terminal-pan") : null,
    wheelReported: () => options.local() ? reportsLiveWheel(terminal) : reportsWheel(terminal.modes.mouseTrackingMode),
    linePx: () => cssCellOf(terminal)?.height ?? 0,
    pageLines: options.pageLines,
  });
  const unbindCopy = bindTerminalCopyKey(host, () => terminal);
  const unbindPinch = bindFontPinch(host, () => options.font() ?? terminal.options.fontSize ?? termFontPx(), px => {
    options.zoom(px);
    window.clearTimeout(pinchResizeTimer);
    pinchResizeTimer = window.setTimeout(options.resize, 120);
  });
  const cancel = () => {
    unbindScroll.cancel();
    selection.clear();
  };
  const bufferChange = terminal.buffer?.onBufferChange?.(cancel);
  const viewport = terminal.onScroll?.(() => followCursor(terminal.element?.parentElement ?? null, terminal));
  const dispose = () => {
    window.clearTimeout(pinchResizeTimer);
    bufferChange?.dispose();
    viewport?.dispose();
    unbindScroll();
    selection.dispose();
    unbindCopy();
    unbindPinch();
  };
  return { cancel, dispose };
}
