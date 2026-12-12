import { useEffect, type RefObject } from "react";

/** The create form scrolls inside its own sheet. Only move that scroller,
 * including when a sticky footer covers the focused field after a resize.
 * Never dismiss the keyboard, refocus, or scroll the page underneath. */
export function useCreateKeyboard(form: RefObject<HTMLFormElement | null>): void {
  useEffect(() => {
    const node = form.current;
    const viewport = window.visualViewport;
    if (!node || !viewport) return;
    let frame = 0;
    let timer = 0;
    const reveal = () => {
      // A focus pan can consume nearly the entire bottom inset. The height
      // loss before that pan still tells us to fit the sheet to the viewport.
      const visible = Math.round(viewport.height * (viewport.scale || 1));
      node.toggleAttribute("data-vv-reduced", visible > 0 && window.innerHeight - visible >= 120);
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement) || !node.contains(field)) return;
      const body = field.closest<HTMLElement>(".sheet-body");
      if (!body) return;
      const bounds = body.getBoundingClientRect();
      const footer = body.querySelector(".create-footer")?.getBoundingClientRect();
      const top = Math.max(bounds.top, viewport.offsetTop) + 4;
      const bottom = Math.min(bounds.bottom, viewport.height + viewport.offsetTop, footer?.top ?? Infinity) - 4;
      const box = field.getBoundingClientRect();
      if (bottom <= top || !box.height) return;
      if (box.top < top) body.scrollTop += box.top - top;
      else if (box.bottom > bottom) body.scrollTop += box.bottom - bottom;
    };
    // A focus pan may follow the resize. One last pass also catches the
    // settled keyboard style and the expanded directory or worktree fields.
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(reveal);
      window.clearTimeout(timer);
      timer = window.setTimeout(reveal, 320);
    };
    schedule();
    node.addEventListener("focusin", schedule);
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(node);
    return () => {
      node.removeEventListener("focusin", schedule);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      observer?.disconnect();
      node.removeAttribute("data-vv-reduced");
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [form]);
}
