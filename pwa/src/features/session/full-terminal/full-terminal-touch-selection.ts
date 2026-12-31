import type { IMarker, Terminal } from "@xterm/xterm";
import { showError, showStatus } from "../../../app/notices-store";
import { t } from "../../../lib/i18n";
import { appendTerminalSelection } from "./full-terminal-compose";
import { clamp, terminalCellAt } from "./full-terminal-fit";
import { cellRange, selectedText, type CellRange } from "./full-terminal-selection-text";

export function selectionMenuTop(start: { y: number }, end: { y: number }, top: number, bottom: number, height: number): number {
  const above = start.y - 26 - height;
  const below = end.y + 26;
  if (above >= top + 4) return above;
  if (below + height <= bottom - 4) return below;
  if (end.y - start.y >= height + 52) return (start.y + end.y - height) / 2;
  if (start.y + end.y < top + bottom) {
    const edge = bottom - height - 4;
    end.y = Math.min(end.y, edge - 26);
    start.y = Math.min(start.y, end.y);
    return edge;
  }
  start.y = Math.max(start.y, top + height + 30);
  end.y = Math.max(end.y, start.y);
  return top + 4;
}

export function separateHandles(start: { x: number; y: number }, end: { x: number; y: number }, width: number): void {
  if (Math.abs(start.y - end.y) >= 44 || Math.abs(start.x - end.x) >= 44) return;
  const center = clamp((start.x + end.x) / 2, 44, width - 44);
  start.x = center - 22;
  end.x = center + 22;
}

export function alignSelection(range: CellRange, anchor: CellRange | null, cols: number,
  position: ReturnType<Terminal["getSelectionPosition"]>, marker?: IMarker): boolean {
  if (!position || marker?.isDisposed || (marker && marker.line !== position.start.y)) return false;
  const shift = position.start.y * cols + position.start.x - range.start;
  if (shift > 0 || shift % cols || position.end.y * cols + position.end.x !== range.end + shift) return false;
  range.start += shift;
  range.end += shift;
  if (anchor && anchor !== range) {
    anchor.start += shift;
    anchor.end += shift;
  }
  return true;
}

export function terminalTouchSelection(host: HTMLElement, terminal: Terminal, version: () => number) {
  const doc = host.ownerDocument;
  const layer = doc.createElement("div");
  layer.className = "terminal-selection";
  const menu = doc.createElement("div");
  menu.className = "selection-menu";
  let range: CellRange | null = null;
  let marker: IMarker | undefined;
  let anchor: CellRange | null = null;
  let owner = 0;
  let frame = 0;
  let lastScroll = 0;
  let pointer: number | null = null;
  const release = () => {
    anchor = null;
    pointer = null;
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const clear = () => {
    if (!range) return;
    release();
    layer.remove();
    range = null;
    marker?.dispose();
    marker = undefined;
    terminal.clearSelection();
  };
  const current = () => {
    if (range && (owner !== version() || !host.isConnected
      || !alignSelection(range, anchor, terminal.cols, terminal.getSelectionPosition(), marker))) clear();
    return range;
  };
  const button = (text: string, action: () => void) => {
    const node = doc.createElement("button");
    node.type = "button";
    node.textContent = text;
    node.onpointerup = event => {
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      const hit = doc.elementFromPoint(event.clientX, event.clientY);
      if (node.contains(hit)) action();
    };
    node.onclick = event => {
      if (!("pointerType" in event) || event.pointerType !== "touch") action();
    };
    menu.append(node);
    return node;
  };
  const copy = button("", async () => {
    const target = current();
    if (!target) return;
    try {
      await navigator.clipboard.writeText(selectedText(terminal, target));
      if (current() !== target) return;
      clear();
      showStatus(t("rowbar.copied"));
    } catch {
      if (current() === target) showError(t("empty.copyFailed"));
    }
  });
  const draft = button("", () => {
    const target = current();
    const root = host.closest(".full-terminal-root");
    if (target && root && appendTerminalSelection(root, selectedText(terminal, target))) clear();
  });
  const cancel = button("✕", clear);
  const handle = (edge: "start" | "end") => {
    const node = doc.createElement("div");
    node.className = `selection-handle is-${edge}`;
    node.onpointerdown = event => {
      const target = current();
      if (!target || pointer !== null) return;
      pointer = event.pointerId;
      node.setPointerCapture(pointer);
      anchor = cellRange(terminal, edge === "start" ? target.end - 1 : target.start);
    };
    return node;
  };
  const startHandle = handle("start");
  const endHandle = handle("end");
  layer.append(startHandle, endHandle, menu);
  const bounds = () => {
    const pan = host.querySelector(".full-terminal-pan")?.getBoundingClientRect() ?? host.getBoundingClientRect();
    const pad = host.parentElement?.querySelector(".pad-panel, .keyboard-strip.is-shown");
    return { top: pan.top, bottom: Math.min(pan.bottom, pad?.getBoundingClientRect().top ?? Infinity) };
  };
  const place = () => {
    const target = current();
    const screen = target && host.querySelector(".xterm-screen")?.getBoundingClientRect();
    if (!target || !screen) return;
    const box = layer.getBoundingClientRect();
    const { cols, rows } = terminal;
    const pitch = screen.height / rows;
    const { top, bottom } = bounds();
    const position = (index: number, end: boolean) => {
      const row = Math.floor(index / cols) - terminal.buffer.active.viewportY;
      const left = screen.left - box.left + (index % cols + Number(end)) * screen.width / cols;
      const edge = screen.top + (row + Number(end)) * pitch;
      return { x: clamp(left, 22, box.width - 22), y: clamp(edge + (end ? 15 : -15), top + 22, bottom - 22) };
    };
    const start = position(target.start, false);
    const end = position(target.end - 1, true);
    const gridBottom = Math.min(bottom, screen.bottom);
    const menuBottom = gridBottom - top >= menu.offsetHeight + 96 ? gridBottom : bottom;
    const menuTop = selectionMenuTop(start, end, top, menuBottom, menu.offsetHeight);
    separateHandles(start, end, box.width);
    startHandle.style.left = `${start.x}px`;
    endHandle.style.left = `${end.x}px`;
    startHandle.style.top = `${start.y - box.top}px`;
    endHandle.style.top = `${end.y - box.top}px`;
    const center = (start.x + end.x) / 2;
    menu.style.left = `${clamp(center - menu.offsetWidth / 2, 6, box.width - menu.offsetWidth - 6)}px`;
    menu.style.top = `${menuTop - box.top}px`;
  };
  const select = (next: CellRange) => {
    range = next;
    const row = Math.floor(next.start / terminal.cols);
    const buffer = terminal.buffer.active;
    if (marker?.line !== row) {
      marker?.dispose();
      marker = terminal.registerMarker?.(row - buffer.baseY - buffer.cursorY);
    }
    terminal.select(next.start % terminal.cols, row, next.end - next.start);
    place();
  };
  const hit = (clientX: number, clientY: number, word = false) => {
    const cell = terminalCellAt(host, terminal, clientX, clientY);
    if (!cell) return null;
    return cellRange(terminal, (terminal.buffer.active.viewportY + cell.row) * terminal.cols + cell.column, word);
  };
  const start = (clientX: number, clientY: number) => {
    if (!host.isConnected || !terminal.select) return false;
    const token = hit(clientX, clientY, true);
    if (!token) return false;
    owner = version();
    copy.textContent = t("rowbar.copy");
    draft.textContent = t("ft.draftSelection");
    cancel.setAttribute("aria-label", t("cancel"));
    host.append(layer);
    anchor = token;
    select(token);
    return true;
  };
  const drag = (clientX: number, clientY: number) => {
    if (!current() || !anchor) return;
    cancelAnimationFrame(frame);
    const { top, bottom } = bounds();
    const direction = clientY < top + 28 ? -1 : clientY > bottom - 28 ? 1 : 0;
    const buffer = terminal.buffer.active;
    if (direction && (direction < 0 ? buffer.viewportY > 0 : buffer.viewportY < buffer.baseY)) {
      const now = performance.now();
      if (now - lastScroll >= 55) {
        terminal.scrollLines(direction);
        lastScroll = now;
      }
      frame = requestAnimationFrame(() => drag(clientX, clientY));
    }
    const cell = hit(clientX, clamp(clientY, top, bottom - 1));
    if (!cell || !anchor) return;
    select({ start: Math.min(anchor.start, cell.start), end: Math.max(anchor.end, cell.end) });
  };
  layer.onpointerdown = event => {
    event.stopPropagation();
    event.preventDefault();
    if (event.target === layer) layer.setPointerCapture(event.pointerId);
  };
  layer.onpointermove = event => {
    if (event.pointerId === pointer) drag(event.clientX, event.clientY);
  };
  layer.onpointerup = event => {
    if (pointer === event.pointerId) release();
    else if (event.target === layer) clear();
  };
  layer.onpointercancel = release;
  layer.addEventListener("touchstart", event => {
    event.stopPropagation();
    event.preventDefault();
  }, { passive: false });
  layer.oncontextmenu = event => event.preventDefault();
  const wheel = (event: WheelEvent) => {
    if (!range || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  host.addEventListener("wheel", wheel, { capture: true, passive: false });
  const subscriptions = [terminal.onResize(clear), terminal.onScroll?.(place), terminal.onSelectionChange?.(place),
    terminal.onWriteParsed?.(place)];
  const dispose = () => {
    host.removeEventListener("wheel", wheel, true);
    clear();
    for (const subscription of subscriptions) subscription?.dispose();
  };
  return { start, drag, release, clear, dispose };
}
