import { marked, type Token } from "marked";
import remend from "remend";
import { renderMarkdown, renderMarkdownTokens } from "./agent-markdown";

export type MarkdownPart = { start: number; html: string };
type Block = { start: number; end: number; token: Token };

/** Top-level blocks only. Lists, quotes, tables and fenced code stay intact. */
function blocks(text: string): Block[] | null {
  const tokens = marked.lexer(text);
  const result: Block[] = [];
  let end = 0;
  for (const token of tokens) {
    // Lexer preprocessing must never leave our source offsets out of step.
    if (!text.startsWith(token.raw, end)) return null;
    const start = end;
    end += token.raw.length;
    if (token.type !== "space") result.push({ start, end, token });
    else if (result.length) result[result.length - 1].end = end;
  }
  return end === text.length ? result : null;
}

/**
 * One reply owns its settled blocks and the small cache for its growing end.
 * Only blank-line boundaries between completed top-level blocks can settle.
 * Marked can reinterpret several adjacent blocks as one setext heading, so
 * retaining just the last completed-line block is insufficient.
 *
 * Repair still sees the whole document. If it changes any settled source we
 * discard that split. HTML and reference definitions also use the whole
 * document, since their meaning can cross otherwise completed block edges.
 */
export function createMarkdownStream(files = false): (source: string, streaming: boolean) => readonly MarkdownPart[] {
  let previous = "";
  let parts: readonly MarkdownPart[] = [];
  let settled = "";
  let head: MarkdownPart[] = [];
  let tailCache = new Map<string, string>();
  let growing = false;

  function reset(): void {
    settled = "";
    head = [];
    tailCache.clear();
  }

  return (source, streaming) => {
    if (source === previous) return parts;
    const appended = source.startsWith(previous);
    if (!appended) { reset(); growing = false; }
    previous = source;
    growing ||= streaming;
    // History that never streamed has no fragments to preserve.
    if (!growing || source.includes("<") || source.includes("]:")) {
      reset();
      return parts = source.trim() ? [{ start: 0, html: renderMarkdown(source, files) }] : [];
    }
    const text = remend(source.trimEnd()).replace(/\r\n?/g, "\n");
    if (!text.startsWith(settled)) reset();
    const offset = settled.length;
    const rest = text.slice(offset);
    const complete = rest.slice(0, rest.lastIndexOf("\n") + 1);
    const pending = blocks(rest);
    const closed = pending && pending.length > 1 ? blocks(complete) : [];
    if (!closed || !pending) {
      reset();
      return parts = [{ start: 0, html: renderMarkdown(source, files) }];
    }
    const draw = (block: Block): MarkdownPart => {
      const raw = rest.slice(block.start, block.end);
      const html = tailCache.get(raw) ?? renderMarkdownTokens([block.token], files);
      return { start: offset + block.start, html };
    };
    // Only boundaries agreed on by both lexes can be retained. The last
    // completed-line block can still gain syntax from the unfinished line.
    const boundary = closed.length > 1 ? closed[closed.length - 1].start : 0;
    let fixedCount = 0;
    for (let index = 0; index < pending.length && pending[index].end <= boundary; index++) {
      const block = pending[index];
      if (/\n[ \t]*\n[ \t\n]*$/.test(rest.slice(block.start, block.end))) fixedCount = index + 1;
    }
    const fixed = pending.slice(0, fixedCount);
    const mutable = pending.slice(fixedCount);
    const newHead = fixed.map(draw);
    const newTail = mutable.map(draw);
    head = [...head, ...newHead];
    if (fixed.length) settled = text.slice(0, offset + fixed[fixed.length - 1].end);
    tailCache = new Map(newTail.map((part, index) => [rest.slice(mutable[index].start, mutable[index].end), part.html]));
    parts = [...head, ...newTail];
    return parts;
  };
}
