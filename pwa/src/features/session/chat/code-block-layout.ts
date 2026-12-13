import { t } from "../../../lib/i18n";
import { layCopyFaces } from "../copy-confirm";

const pending = new Set<HTMLElement>();
const widths = new WeakMap<HTMLElement, number>();
const observers = new WeakMap<Document, ResizeObserver>();

export function copiedCode(text: string): string {
  return text.replace(/\r?\n$/, "");
}

export function flushCodeBlockLayout(): void {
  const roots = [...pending].filter(node => node.isConnected);
  pending.clear();
  const blocks = roots.flatMap(node => {
    widths.set(node, node.clientWidth);
    return [...node.querySelectorAll<HTMLElement>(".md-code")].flatMap(frame => {
      const pre = frame.querySelector("pre");
      const button = frame.querySelector<HTMLElement>(".md-copy");
      return pre && button ? [{ frame, pre, button, single: !copiedCode(pre.textContent ?? "").includes("\n") }] : [];
    });
  });
  for (const { frame, single } of blocks) frame.classList.toggle("is-inline", single);
  const singles = blocks.filter(block => block.single);
  const buttons = singles.map(({ button }) => button.offsetWidth);
  singles.forEach(({ frame }, index) => frame.style.setProperty("--md-copy-w", `${buttons[index]}px`));
  const overflowing = singles.filter(({ pre }) => pre.scrollWidth > pre.clientWidth + 1);
  for (const { frame } of overflowing) frame.classList.remove("is-inline");
}

function schedule(node: HTMLElement): void {
  if (!pending.size) queueMicrotask(flushCodeBlockLayout);
  pending.add(node);
}

export function observeCodeBlocks(node: HTMLElement): () => void {
  for (const pre of node.querySelectorAll("pre")) {
    if (pre.parentElement?.classList.contains("md-code")) continue;
    const frame = node.ownerDocument.createElement("div");
    frame.className = "md-code";
    const button = node.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "md-copy";
    layCopyFaces(button, t("reply.copyCode"), t("reply.copied"));
    pre.replaceWith(frame);
    frame.append(pre, button);
  }
  const document = node.ownerDocument;
  const Watch = document.defaultView?.ResizeObserver;
  let observer = observers.get(document);
  if (Watch && !observer) {
    observer = new Watch(entries => {
      for (const entry of entries) {
        const root = entry.target as HTMLElement;
        if (widths.has(root) && widths.get(root) !== root.clientWidth) schedule(root);
      }
    });
    observers.set(document, observer);
  }
  observer?.observe(node);
  schedule(node);
  return () => {
    observer?.unobserve(node);
    widths.delete(node);
    pending.delete(node);
  };
}
