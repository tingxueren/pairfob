import { useLayoutEffect, type RefObject } from "react";

type ListPlace = { y: number; rows: Array<{ paneId: string; offset: number }> };
const places = new Map<string, ListPlace>();
const LIMIT = 64;

export function listOffset(scope: string): number {
  return places.get(scope)?.y ?? 0;
}

export function useListPosition(root: RefObject<HTMLElement | null>, scope: string, page: boolean, loaded: boolean): void {
  useLayoutEffect(() => {
    const holder = root.current;
    const rail = holder?.querySelector<HTMLElement>(".rail-list");
    if (!holder || !loaded || !page && !rail) return;
    const target = page ? window : rail!;
    const read = () => page ? window.scrollY : rail!.scrollTop;
    const move = (value: number) => {
      if (page) window.scrollTo(0, Math.max(0, value));
      else rail!.scrollTop = Math.max(0, value);
    };
    const edge = () => page ? holder.querySelector(".herd-head")?.getBoundingClientRect().bottom ?? 0 : rail!.getBoundingClientRect().top;
    const rows = () => [...holder.querySelectorAll<HTMLElement>(".card-main[data-pane-id]")]
      .filter(node => !node.closest('[inert], .is-leaving') && node.getClientRects().length > 0);
    let settling = true;
    let firstFrame = 0;
    let secondFrame = 0;
    let recordFrame = 0;
    const record = () => {
      if (settling || !holder.isConnected || holder.closest("[inert]") || document.querySelector("dialog[open]")) return;
      const top = edge();
      const visible = rows().filter(node => node.getBoundingClientRect().bottom > top + 1).slice(0, 5);
      places.delete(scope);
      places.set(scope, { y: read(), rows: visible.map(node => ({ paneId: node.dataset.paneId!, offset: node.getBoundingClientRect().top - top })) });
      if (places.size > LIMIT) places.delete(places.keys().next().value!);
    };
    const saved = places.get(scope);
    const restore = () => {
      if (!settling || !holder.isConnected) return;
      move(saved?.y ?? 0);
      if (!saved?.y) return;
      const cards = rows();
      for (const anchor of saved.rows) {
        const card = cards.find(node => node.dataset.paneId === anchor.paneId);
        if (!card) continue;
        move(read() + card.getBoundingClientRect().top - edge() - anchor.offset);
        break;
      }
    };
    const finish = () => { settling = false; };
    const recordSoon = () => {
      cancelAnimationFrame(recordFrame);
      recordFrame = requestAnimationFrame(record);
    };
    restore();
    firstFrame = requestAnimationFrame(() => {
      restore();
      secondFrame = requestAnimationFrame(restore);
    });
    const timer = window.setTimeout(() => { restore(); finish(); record(); }, 350);
    const gestures = ["pointerdown", "touchstart", "wheel", "keydown"];
    for (const event of gestures) target.addEventListener(event, finish, { capture: true, passive: true });
    target.addEventListener("scroll", recordSoon, { passive: true });
    // Folding the sticky header changes the rows' offsets after the scroll
    // event. Save the settled boxes so returning does not apply that change twice.
    const Watch = holder.ownerDocument.defaultView?.ResizeObserver;
    const header = holder.querySelector(".herd-head");
    const observer = Watch && page && header ? new Watch(recordSoon) : null;
    if (header) observer?.observe(header);
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      cancelAnimationFrame(recordFrame);
      observer?.disconnect();
      window.clearTimeout(timer);
      target.removeEventListener("scroll", recordSoon);
      for (const event of gestures) target.removeEventListener(event, finish, true);
    };
  }, [root, scope, page, loaded]);
}
