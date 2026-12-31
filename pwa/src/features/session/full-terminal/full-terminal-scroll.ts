import { isPageZoomed } from "../../../lib/gesture-boundary";
import { tapAsMouse } from "./full-terminal-input";
import { PanVelocity, startGlide } from "./full-terminal-momentum";

/** Pixels of wheel travel that map to one remote TUI line. A notch is not finger travel. */
export const SCROLL_LINE_PX = 36;
const ENGAGE_PX = 8;
const PAN_LINE_THRESHOLD = 0.6;
/** A wheel that reports lines instead of pixels pans this far per line. */
const WHEEL_LINE_PX = 32;
const WHEEL_IDLE_MS = 160;
const REPEAT_DELAY_MS = 380;
const REPEAT_EVERY_MS = 90;
const hosts = new WeakMap<HTMLElement, HostScrollOptions>();
const encoderWheels = new WeakSet<WheelEvent>();

export function dispatchEncoderWheel(screen: HTMLElement, event: WheelEvent): void {
  encoderWheels.add(event);
  screen.dispatchEvent(event);
}
/** A still press held this long is a hold, not a tap: it opens no link. */
const TAP_HOLD_MS = 500;

export type ScrollAt = { column: number; row: number };
export type RemoteScroll = (
  direction: "up" | "down",
  lines: number,
  source: "wheel" | "page_key",
  at?: ScrollAt,
) => void;

export type HostScrollOptions = {
  scrollOwner?: () => string;
  historyScroll?: () => RemoteScroll | undefined;
  canGlide?: (direction: "up" | "down") => boolean;
  selection?: {
    start: (clientX: number, clientY: number) => boolean;
    drag: (clientX: number, clientY: number) => void;
    release: () => void;
  };
  /** When false, touch starts are not canceled before a pan is captured. */
  grabTouch?: boolean;
  /** Active horizontal scroller for an explicit touch/pen pan. */
  panXScroller?: () => HTMLElement | null;
  /** Return false to leave this gesture to the host scroller. */
  capturePan?: (fingerDy: number) => boolean;
  /** Synthesize xterm mouse clicks on a still touch tap. */
  tapAsClick?: boolean;
  /** Return false for a pointer type whose drag belongs to something else (a mouse selecting text). */
  pansWith?: (pointerType: string) => boolean;
  /** True while the app in the terminal asked for mouse reports that include the wheel. */
  wheelReported?: () => boolean;
  /** Height of one rendered row. A hand pan then moves the view as far as the finger. */
  linePx?: () => number;
  /** Visible rows minus the overlap row, for a DOM_DELTA_PAGE wheel. */
  pageLines?: () => number;
};

/** Whether xterm reports the wheel to the app under this mouse protocol; X10 reports presses only. */
export function reportsWheel(mouseTrackingMode: string | undefined): boolean {
  return mouseTrackingMode === "vt200" || mouseTrackingMode === "drag" || mouseTrackingMode === "any";
}

export function pageLineCount(viewportRows: number): number {
  if (!Number.isFinite(viewportRows)) return 1;
  return Math.max(1, Math.round(viewportRows) - 1);
}

export function bindHostScroll(
  host: HTMLElement,
  scroll: RemoteScroll,
  cellAt: (x: number, y: number) => ScrollAt | undefined,
  opts: HostScrollOptions = {},
): (() => void) & { cancel: () => void } {
  const grabTouch = opts.grabTouch !== false;
  hosts.set(host, opts);
  const tapAsClick = opts.tapAsClick !== false;
  let source: "pointer" | "touch" | null = null;
  let pointer: number | null = null;
  let touch: number | null = null;
  let lastX = 0;
  let lastY = 0;
  let panRemainder = 0;
  let wheelRemainder = 0;
  let wheelOwner: string | undefined;
  let gestureOwner: string | undefined;
  let panScroll = scroll;
  let wheelHistory: RemoteScroll | undefined;
  let wheelUntil = 0;
  let wheelBlocked = false;
  let panLinePx = SCROLL_LINE_PX;
  let engaged = false;
  let horizontal = false;
  let panXScroller: HTMLElement | null = null;
  let at: ScrollAt | undefined;
  let startedAt = 0;
  let finger = false;
  let caught = false;
  let selecting = false;
  let holdTimer = 0;
  const velocity = new PanVelocity();
  let stopGlide: (() => void) | null = null;
  const brake = () => {
    stopGlide?.();
    stopGlide = null;
  };
  const release = () => {
    if (!engaged || horizontal || !finger || !opts.canGlide || gestureOwner !== opts.scrollOwner?.()) return;
    const speed = velocity.release(performance.now());
    const direction = speed < 0 ? "up" : "down";
    if (!speed || !opts.canGlide(direction)) return;
    const anchor = at;
    const owner = gestureOwner;
    const advance = panScroll;
    stopGlide = startGlide(speed, panLinePx, lines => {
      if (owner !== opts.scrollOwner?.() || !opts.canGlide?.(direction)) return false;
      if (lines) advance(direction, Math.abs(lines), "wheel", anchor);
      return true;
    }, () => { stopGlide = null; });
  };

  const resetGesture = () => {
    window.clearTimeout(holdTimer);
    if (selecting) opts.selection?.release();
    selecting = false;
    source = null;
    pointer = null;
    touch = null;
    engaged = false;
    horizontal = false;
    panXScroller = null;
    panRemainder = 0;
    at = undefined;
  };

  const beginGesture = (
    nextSource: "pointer" | "touch",
    id: number,
    point: Pick<PointerEvent, "clientX" | "clientY">,
    canPanX: boolean,
    isFinger: boolean,
  ) => {
    caught = !!stopGlide || (nextSource === "touch" && source === "pointer" && caught);
    brake();
    resetGesture();
    gestureOwner = opts.scrollOwner?.();
    panScroll = opts.historyScroll?.() ?? scroll;
    source = nextSource;
    if (nextSource === "pointer") pointer = id;
    else touch = id;
    lastX = point.clientX;
    lastY = point.clientY;
    startedAt = performance.now();
    finger = isFinger;
    velocity.reset(startedAt);
    if (finger && !caught && opts.selection) {
      holdTimer = window.setTimeout(() => {
        if (source && !engaged && gestureOwner === opts.scrollOwner?.() && !isPageZoomed(host.ownerDocument)) {
          selecting = !!opts.selection?.start(lastX, lastY);
        }
      }, 450);
    }
    panRemainder = 0;
    // Read once per gesture: one row of this screen is one line of the remote TUI.
    const measured = opts.linePx?.() ?? 0;
    panLinePx = measured > 0 ? measured : SCROLL_LINE_PX;
    at = cellAt(point.clientX, point.clientY);
    if (canPanX) {
      const candidate = opts.panXScroller?.() ?? null;
      if (candidate && candidate.scrollWidth > candidate.clientWidth) panXScroller = candidate;
    }
  };

  const moveGesture = (clientX: number, clientY: number): boolean => {
    if (gestureOwner !== opts.scrollOwner?.()) {
      resetGesture();
      return true;
    }
    if (selecting) {
      opts.selection?.drag(clientX, clientY);
      return true;
    }
    const dx = clientX - lastX;
    const dy = clientY - lastY;
    if (!engaged) {
      if (finger && opts.selection && Math.hypot(dx, dy) < 10) return false;
      if (Math.hypot(dx, dy) >= 10) window.clearTimeout(holdTimer);
      if (Math.abs(dy) < ENGAGE_PX && Math.abs(dx) < ENGAGE_PX) return false;
      if (Math.abs(dy) < Math.abs(dx) * 1.2) {
        if (!panXScroller) {
          resetGesture();
          return false;
        }
        horizontal = true;
      } else if (opts.capturePan && !opts.capturePan(dy)) {
        resetGesture();
        return false;
      }
      engaged = true;
      window.clearTimeout(holdTimer);
    }
    lastX = clientX;
    lastY = clientY;
    if (horizontal && panXScroller) {
      panXScroller.scrollLeft -= dx;
      return true;
    }
    if (finger) velocity.move(-dy, performance.now());
    panRemainder -= dy;
    const lines = Math.floor(Math.abs(panRemainder) / panLinePx + (1 - PAN_LINE_THRESHOLD));
    if (!lines) return true;
    const direction = panRemainder < 0 ? "up" : "down";
    panRemainder -= Math.sign(panRemainder) * lines * panLinePx;
    panScroll(direction, Math.min(lines, 40), "wheel", at);
    return true;
  };

  const onDown = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" && isPageZoomed(host.ownerDocument)) return;
    if (source !== null || !event.isPrimary || event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest?.("button")) return;
    if (opts.pansWith?.(event.pointerType) === false) return;
    beginGesture(
      "pointer",
      event.pointerId,
      event,
      event.pointerType === "touch" || event.pointerType === "pen",
      event.pointerType === "touch",
    );
    if (grabTouch && (event.pointerType === "touch" || event.pointerType === "pen")) event.preventDefault();
  };

  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" && isPageZoomed(host.ownerDocument)) {
      resetGesture();
      return;
    }
    if (source !== "pointer" || event.pointerId !== pointer) return;
    const wasEngaged = engaged;
    if (!moveGesture(event.clientX, event.clientY)) return;
    if (!wasEngaged && engaged) {
      try {
        host.setPointerCapture?.(event.pointerId);
      } catch {
        // A canceled or synthetic pointer can lose capture eligibility. The
        // host still receives the current move, so panning can continue.
      }
    }
    event.preventDefault();
  };

  const isTap = (point: Pick<PointerEvent, "clientX" | "clientY">) => tapAsClick && !engaged && !caught && !selecting
    && gestureOwner === opts.scrollOwner?.()
    && Math.abs(point.clientX - lastX) < ENGAGE_PX && Math.abs(point.clientY - lastY) < ENGAGE_PX
    && !isPageZoomed(host.ownerDocument);

  const onUp = (event: PointerEvent) => {
    if (source !== "pointer" || event.pointerId !== pointer) return;
    const tap = event.type === "pointerup" && isTap(event)
      && (event.pointerType === "touch" || event.pointerType === "pen");
    const held = performance.now() - startedAt >= TAP_HOLD_MS;
    if (event.type === "pointerup") release();
    resetGesture();
    if (tap) tapAsMouse(host, event, held);
  };

  // A trackpad's sideways swipe, or Shift turning a mouse wheel on its side,
  // pans columns the host cannot show.
  const panSideways = (event: WheelEvent): boolean => {
    const scroller = opts.panXScroller?.();
    if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return false;
    const sideways = event.shiftKey && !event.deltaX ? event.deltaY
      : Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : 0;
    if (!sideways) return false;
    const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? scroller.clientWidth : 1;
    scroller.scrollLeft += sideways * unit;
    return true;
  };

  // Capture: xterm keeps no scrollback here, so a wheel it is not reporting to
  // the app it answers by typing an arrow key per notch, and stops the event.
  // That walks shell history or moves an editor's cursor, so the host takes
  // the wheel before xterm sees it and scrolls the pane on the computer.
  const onWheel = (event: WheelEvent) => {
    if (encoderWheels.has(event)) return;
    brake();
    const owner = opts.scrollOwner?.();
    const now = performance.now();
    const zoom = event.ctrlKey || event.metaKey;
    if (!zoom && panSideways(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // An app that asked for the mouse gets the wheel from xterm, as reports.
    if (!zoom && event.deltaY) {
      if (now >= wheelUntil) {
        wheelRemainder = 0;
        wheelBlocked = false;
        wheelOwner = owner;
        wheelHistory = opts.historyScroll?.();
      }
      wheelUntil = now + WHEEL_IDLE_MS;
      if (wheelBlocked || owner !== wheelOwner) {
        wheelBlocked = true;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (!wheelHistory && opts.wheelReported?.()) return;
    event.stopPropagation();
    // A pinch or a browser zoom stays the browser's.
    if (zoom) return;
    if (opts.panXScroller?.() && Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    if (opts.capturePan && !opts.capturePan(-event.deltaY)) {
      wheelRemainder = 0;
      return;
    }
    event.preventDefault();
    const unit = event.deltaMode === 1 ? SCROLL_LINE_PX
      : event.deltaMode === 2 ? SCROLL_LINE_PX * (opts.pageLines?.() ?? pageLineCount(24)) : 1;
    if (wheelRemainder * event.deltaY < 0) wheelRemainder = 0;
    wheelRemainder += event.deltaY * unit;
    const lines = Math.trunc(Math.abs(wheelRemainder) / SCROLL_LINE_PX);
    if (!lines) return;
    const direction = wheelRemainder < 0 ? "up" : "down";
    wheelRemainder %= SCROLL_LINE_PX;
    const route = wheelHistory ?? scroll;
    route(direction, Math.min(lines, event.deltaMode === 2 ? 160 : 40), "wheel", cellAt(event.clientX, event.clientY));
  };

  const findTouch = (list: TouchList, identifier: number): Touch | null => {
    for (let index = 0; index < list.length; index++) {
      if (list[index].identifier === identifier) return list[index];
    }
    return null;
  };

  const onTouchStart = (event: TouchEvent) => {
    if (isPageZoomed(host.ownerDocument)) {
      resetGesture();
      return;
    }
    if (!grabTouch) {
      if (event.touches.length > 1) resetGesture();
      return;
    }
    if (event.touches.length !== 1) {
      brake();
      resetGesture();
      return;
    }
    if ((event.target as HTMLElement | null)?.closest?.("button")) return;
    const point = event.touches[0];
    beginGesture("touch", point.identifier, point, true, true);
    event.preventDefault();
  };

  const onTouchMove = (event: TouchEvent) => {
    if (isPageZoomed(host.ownerDocument)) {
      resetGesture();
      return;
    }
    if (source !== "touch" || touch === null) return;
    if (event.touches.length !== 1) {
      resetGesture();
      return;
    }
    const point = findTouch(event.touches, touch);
    if (!point) return;
    event.preventDefault();
    moveGesture(point.clientX, point.clientY);
  };

  const onTouchEnd = (event: TouchEvent) => {
    if (source !== "touch" || touch === null) return;
    const point = findTouch(event.changedTouches, touch);
    if (!point) return;
    const tap = isTap(point);
    const held = performance.now() - startedAt >= TAP_HOLD_MS;
    release();
    resetGesture();
    if (tap) tapAsMouse(host, point, held);
  };

  const onTouchCancel = () => {
    if (source === "touch") resetGesture();
  };

  const focusRoot = host.closest(".full-terminal-root") ?? host;
  const controlPress = (event: Event) => {
    if ((event.target as Element)?.closest?.(".full-terminal-scroll, .full-terminal-pan-bar, .full-terminal-live-focus")) brake();
  };
  const controlEvents = ["pointerdown", "touchstart", "click", "keydown"] as const;
  for (const type of controlEvents) focusRoot.addEventListener(type, controlPress, { capture: true, passive: true });
  if (opts.canGlide) focusRoot.addEventListener("focusin", brake);
  host.addEventListener("pointerdown", onDown, { passive: false });
  host.addEventListener("pointermove", onMove, { passive: false, capture: true });
  host.addEventListener("pointerup", onUp);
  host.addEventListener("pointercancel", onUp);
  host.addEventListener("lostpointercapture", onUp);
  host.addEventListener("wheel", onWheel, { passive: false, capture: true });
  host.addEventListener("touchstart", onTouchStart, { passive: false });
  host.addEventListener("touchmove", onTouchMove, { passive: false });
  host.addEventListener("touchend", onTouchEnd);
  host.addEventListener("touchcancel", onTouchCancel);
  const cancel = () => {
    brake();
    resetGesture();
    wheelBlocked = true;
    wheelHistory = undefined;
    wheelRemainder = 0;
  };
  const dispose = () => {
    cancel();
    hosts.delete(host);
    for (const type of controlEvents) focusRoot.removeEventListener(type, controlPress, true);
    focusRoot.removeEventListener("focusin", brake);
    host.removeEventListener("pointerdown", onDown);
    host.removeEventListener("pointermove", onMove, { capture: true } as AddEventListenerOptions);
    host.removeEventListener("pointerup", onUp);
    host.removeEventListener("pointercancel", onUp);
    host.removeEventListener("lostpointercapture", onUp);
    host.removeEventListener("wheel", onWheel, { capture: true } as AddEventListenerOptions);
    host.removeEventListener("touchstart", onTouchStart);
    host.removeEventListener("touchmove", onTouchMove);
    host.removeEventListener("touchend", onTouchEnd);
    host.removeEventListener("touchcancel", onTouchCancel);
  };
  return Object.assign(dispose, { cancel });
}

/**
 * Press-and-hold repeat for a scroll-rail button. Returns a disposer that
 * clears timers and removes listeners; React hosts must call it on unmount
 * instead of waiting for detached-element polling.
 */
export function bindScrollHold(element: HTMLElement, fire: () => void): () => void {
  let hold: number | null = null;
  let tick: number | null = null;
  const stop = () => {
    if (hold !== null) window.clearTimeout(hold);
    if (tick !== null) window.clearInterval(tick);
    hold = null;
    tick = null;
  };
  // A rail press is only a scroll command. Consume the complete gesture,
  // including compatibility mouse events, so it cannot focus the terminal.
  const consume = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const onDown = (event: PointerEvent) => {
    consume(event);
    stop();
    const host = element.closest(".full-terminal-scroll")?.parentElement;
    const options = host && hosts.get(host);
    const owner = options?.scrollOwner?.();
    const local = !!options?.historyScroll?.();
    const stillOwned = () => !host || (options === hosts.get(host) && owner === options?.scrollOwner?.()
      && local === !!options?.historyScroll?.());
    fire();
    hold = window.setTimeout(() => {
      if (!element.isConnected) return;
      tick = window.setInterval(() => {
        // A detached button never receives pointerup; see session/keys.ts.
        if (!element.isConnected || !stillOwned()) {
          stop();
          return;
        }
        fire();
      }, REPEAT_EVERY_MS);
    }, REPEAT_DELAY_MS);
  };
  const onClick = (event: MouseEvent) => {
    consume(event);
    // Pointer activation already fired on pointerdown so the press can repeat.
    // Keyboard and programmatic button activation produce a zero-detail click.
    if (event.detail !== 0) return;
    fire();
  };
  const onEnd = (event: Event) => {
    consume(event);
    stop();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Some embedded browsers do not synthesize a click for Space on buttons.
    // Own both key phases so no native click or page scroll can duplicate it.
    if (event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    fire();
  };
  const endTypes = ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"] as const;
  const touchEndTypes = ["touchend", "touchcancel"] as const;
  const consumedTypes = ["touchstart", "mousedown", "mouseup"] as const;
  element.addEventListener("pointerdown", onDown);
  element.addEventListener("click", onClick);
  element.addEventListener("keydown", onKeyDown);
  element.addEventListener("keyup", onKeyUp);
  for (const type of consumedTypes) element.addEventListener(type, consume, { passive: false });
  for (const type of endTypes) element.addEventListener(type, onEnd);
  for (const type of touchEndTypes) element.addEventListener(type, onEnd, { passive: false });
  return () => {
    stop();
    element.removeEventListener("pointerdown", onDown);
    element.removeEventListener("click", onClick);
    element.removeEventListener("keydown", onKeyDown);
    element.removeEventListener("keyup", onKeyUp);
    for (const type of consumedTypes) element.removeEventListener(type, consume);
    for (const type of endTypes) element.removeEventListener(type, onEnd);
    for (const type of touchEndTypes) element.removeEventListener(type, onEnd);
  };
}
