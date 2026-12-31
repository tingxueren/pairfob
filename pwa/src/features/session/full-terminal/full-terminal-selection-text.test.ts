import { expect, test } from "bun:test";
import type { Terminal } from "@xterm/xterm";
import { cellRange, selectedText, tuiWraps } from "./full-terminal-selection-text";

function grid(text: string[], cols = 40, wrapped: number[] = []) {
  const lines = text.map((row, index) => {
    const cells = Array.from(row).flatMap(char => /[中🙂]/u.test(char) ? [char, ""] : [char]);
    return {
      isWrapped: wrapped.includes(index),
      getCell(column: number) {
        const char = cells[column] ?? " ";
        return { getChars: () => char, getWidth: () => char ? cells[column + 1] === "" ? 2 : 1 : 0 };
      },
      translateToString: (_trim: boolean, from?: number, to?: number) => cells.slice(from, to).join("").trimEnd(),
    };
  });
  return { cols, buffer: { active: { getLine: (index: number) => lines[index] } } } as unknown as Terminal;
}

test("trailing halves of wide cells select complete emoji and paths", () => {
  const term = grid(["🙂 中/tmp/file.ts hash"]);
  expect(selectedText(term, cellRange(term, 1, true))).toBe("🙂");
  expect(selectedText(term, cellRange(term, 4, true))).toBe("中/tmp/file.ts");
  expect(selectedText(term, cellRange(term, 18, true))).toBe("hash");
});

test("a URL across hard and native wraps uses cell widths and respects the last selected column", () => {
  const first = "中 https://example.org/".padEnd(39, "a");
  const term = grid([first, "  tail?param=123", "&more=456"], 40, [2]);
  expect(selectedText(term, { start: 3, end: 86 })).toBe(first.slice(2) + "tail?param=123&more=");
});

test("hard breaks only join a word that would not fit and preserve code, prompts and structure", () => {
  const left = "these are the last words";
  expect(tuiWraps(left, "before another line", 2)).toBe(" ");
  expect(tuiWraps("这是换行", "拼接测试", 1)).toBe("");
  expect(tuiWraps(left, "a line", 2)).toBeNull();
  expect(tuiWraps(left, "wrapping", 5)).toBeNull();
  expect(tuiWraps("https://one.example/path", "https://two.example/path", 0)).toBeNull();
  for (const row of ["", "    const value = 1", "  nested", "```ts", "1. example", ...Array.from("-*+>#|•·⏺⎿─│┌┐└┘├┤┬┴┼$%", char => `${char} body`)]) {
    expect(tuiWraps(left, row, 0)).toBeNull();
  }
  const rows = ["```", left, "before another line", "```", "", "  $ head"];
  expect(selectedText(grid(rows, left.length), { start: 0, end: left.length * rows.length })).toBe(rows.join("\n"));
});

test("URL continuations take priority over punctuation but not lists, prompts or commands", () => {
  const url = "https://example.org/path/".padEnd(40, "a");
  const rows = [url, "-suffix".padEnd(40, "b"), "#fragment".padEnd(40, "c"), "%20end"];
  expect(selectedText(grid(rows), { start: 0, end: 126 })).toBe(rows.join(""));
  for (const next of ["- item", "# title", "% prompt", "echo next", "git status", "https://second.example/"]) {
    expect(tuiWraps(url, next, 0)).toBeNull();
  }
  expect(tuiWraps(url, "-id", 3)).toBeNull();
  for (const command of ["echo", "printf", "git", "npm"]) {
    expect(tuiWraps(`${command} `.padEnd(40, "a"), "echo next", 0)).toBeNull();
    expect(tuiWraps(`${command} `.padEnd(40, "a"), "plain output", 0)).toBeNull();
  }
});

test("a hard break before a multiword command never becomes part of a URL or plain shell line", () => {
  const url = "curl https://example.org/".padEnd(40, "a");
  for (const next of ["docker ps", "mytool inspect", "-suffix other", "#fragment next", "%20text more"]) {
    expect(tuiWraps(url, next, 0)).toBeNull();
  }
  expect(tuiWraps(url, "-suffix", 0)).toBe("");
  expect(tuiWraps("docker run ".padEnd(40, "a"), "docker ps", 0)).toBeNull();
  expect(tuiWraps("tool run ".padEnd(40, "b"), "another status", 0)).toBeNull();
  expect(tuiWraps("this sentence wraps between words here", "without losing spaces", 2)).toBe(" ");
});

test("indentation does not turn commands or repeated command heads into prose", () => {
  for (const head of ["  systemctl start ", "  systemctl start the "]) {
    const lines = [head.padEnd(40, "x"), "  systemctl status app"];
    expect(selectedText(grid(lines), { start: 0, end: 80 })).toBe(lines.join("\n"));
  }
  expect(tuiWraps("  tool run something", "  another status", 0)).toBeNull();
  expect(tuiWraps("  this sentence wraps here", "  without losing spaces", 0)).toBe(" ");
});
