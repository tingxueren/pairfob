import type { IBufferLine, Terminal } from "@xterm/xterm";

export type CellRange = { start: number; end: number };
type Grid = Pick<Terminal, "buffer" | "cols">;

export function cellRange(grid: Grid, index: number, word = false): CellRange {
  const column = index % grid.cols;
  const offset = index - column;
  const line = grid.buffer.active.getLine(offset / grid.cols);
  if (!line) return { start: index, end: index + 1 };
  const lead = (position: number) => position > 0 && line.getCell(position)?.getWidth() === 0 ? position - 1 : position;
  const token = (position: number) => /^[\p{L}\p{M}\p{N}_./:@~?&%+=#$!\-]+$/u.test(line.getCell(position)?.getChars() ?? "");
  const width = (position: number) => line.getCell(position)?.getWidth() || 1;
  let start = lead(column);
  let end = start + width(start);
  if (word && token(start)) {
    while (start > 0 && token(lead(start - 1))) start = lead(start - 1);
    while (end < grid.cols && token(end)) end += width(end);
  }
  return { start: offset + start, end: offset + end };
}

const boundary = /^(?:[-*+>#|•·⏺⎿─│┌┐└┘├┤┬┴┼$%❯›]|```|~~~|\d+[.)]\s)/u;
const code = /^(?:const|var|let|import|export|return|def|fn|func|class|if|for|while|SELECT|FROM|WHERE|INFO|WARN|DEBUG|ERROR|TRACE)\b|[{};`]|\s=\s|\s{2,}/u;
const east = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const urlTail = /https?:\/\/[^\s<>"']+$/iu;
const command = /^(?:docker|podman|kubectl|echo|printf|cat|ls|cd|pwd|git|grep|rg|sed|awk|tail|head|curl|wget|sudo|ssh|npm|npx|pnpm|yarn|bun|node|python3?|go|cargo|make|bash|sh)(?:\s|$)|\s--?\w/u;
const prose = /\b(?:a|an|the|this|these|those|that|it|is|are|was|were|of|to|in|and|for|with|from|you|your|we|our)\b/iu;

export function tuiWraps(previous: string, next: string, remaining: number, continuingUrl = false): string | null {
  const left = previous.trimStart();
  const right = next.trimStart();
  const indent = previous.length - left.length;
  const nextIndent = next.length - right.length;
  if (!left || !right || remaining > 4 || nextIndent < indent || nextIndent >= 4) return null;
  const first = right.match(/^\S+/u)?.[0] ?? "";
  const firstWidth = Array.from(first).reduce((width, char) => width + (east.test(char) ? 2 : 1), 0);
  if (firstWidth <= remaining) return null;
  if (command.test(right) || /^https?:\/\//iu.test(right)) return null;
  if (continuingUrl || urlTail.test(left)) {
    if (right.trimEnd() !== first) return null;
    if (/^(?:[-#][\w./?&=~]|%[\da-f]{2})/iu.test(first)) return "";
    if (!boundary.test(right) && !code.test(right) && /^[\w./:?&=~@!'()+,]/u.test(first)) return "";
    return null;
  }
  if (boundary.test(right) || boundary.test(left) || code.test(left) || code.test(right) || command.test(left)) return null;
  if (nextIndent !== indent || /[=<>|/\\]/u.test(right)) return null;
  if (east.test(left.slice(-1)) && east.test(right[0])) return "";
  if (!prose.test(left) || left.split(" ", 1)[0] === first) return null;
  if (/^[\p{L}][\p{L}\p{M} ,.'’!?-]+$/u.test(left) && left.includes(" ")
    && /\p{L}$/u.test(left) && /^\p{Ll}/u.test(right)) return " ";
  return null;
}

function remainingColumns(line: IBufferLine, cols: number): number {
  for (let column = cols - 1; column >= 0; column--) {
    const cell = line.getCell(column);
    if (cell?.getChars().trim()) return Math.max(0, cols - column - cell.getWidth());
  }
  return cols;
}

export function selectedText(grid: Grid, range: CellRange): string {
  const { cols } = grid;
  const buffer = grid.buffer.active;
  let output = "";
  let previous = "";
  let remaining = cols;
  let fenced = false;
  let url = false;
  const first = Math.floor(range.start / cols);
  for (let row = first; row * cols < range.end; row++) {
    const line = buffer.getLine(row);
    if (!line) return "";
    const full = line.translateToString(true);
    const piece = line.translateToString(true, Math.max(0, range.start - row * cols), Math.min(cols, range.end - row * cols));
    const join: string | null = !fenced && cols <= 64 && !line.isWrapped ? tuiWraps(previous, full, remaining, url) : null;
    if (row !== first && !line.isWrapped) output += join ?? "\n";
    output += join === null ? piece : piece.trimStart();
    url = urlTail.test(full) || (url && (join === "" || line.isWrapped) && !/\s/.test(full.trimStart()));
    if (/^\s*(?:```|~~~)/.test(full)) fenced = !fenced;
    previous = full;
    remaining = remainingColumns(line, cols);
  }
  return output;
}
