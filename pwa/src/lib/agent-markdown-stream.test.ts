import { beforeEach, expect, test } from "bun:test";
import { resetTestDOM } from "../../test-support/boot-dom";
import { createMarkdownStream } from "./agent-markdown-stream";
import { renderMarkdown } from "./agent-markdown";

beforeEach(resetTestDOM);

const documents = [
  "# Result\n\nFirst **bold** and _emphasis_.\n\nSecond **still streaming",
  "Title\n======\n\nParagraph\n---\n\nAnother paragraph.",
  "- one\n\n- two\n  - nested\n\n    continuation\n\nEnd.",
  "1. first\n2. second\n\n   second paragraph\n\nEnd.",
  "> quote\n>\n> - list\n> - next\n\nparagraph\n\nnext",
  "```ts\nconst text = '**open';\n\nconsole.log(text);\n```\n\nAfter `code`.\n\nEnd",
  "~~~sh\necho done\n~~~\n\nEnd\n\nnext",
  "    first\n\n    second\n\nparagraph\n\nend",
  "| Item | Value |\n| --- | --- |\n| a | **b** |\n| c | `d` |\n\nEnd.",
  "- [ ] task\n- [x] done\n\nEnd\n\nlast",
  "See [later][ref].\n\nOther paragraph.\n\n[ref]: https://example.com \"title\"",
  "See [ref].\n\n> [ref]: https://example.com\n\nEnd.",
  "First\n\n<div>\n\n**inside**\n\n</div>\n\nEnd.",
  "Hello **unclosed\n\nNext **balanced**\n\nTail _unfinished",
  "Read `src/app.ts:12` and [file](/work/My%20Project/report.html).\n\nAfter.\n\nEnd",
  "中文 👨‍👩‍👧‍👦 é **结果**\r\n\r\n下一段\r\n\r\n结尾",
  "one\r\rtwo\r\rthree",
  "*emphasis\n\nother*\n\n**bold\n\nlast",
  "before `open\n\nnext `closed`\n\nend",
  "![image](https://example.com/a.png)\n\n**after**\n\nend",
  "A  \nline break\n\n***\n\nEnd.",
  "First\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\nEnd.",
];

for (const [index, document] of documents.entries()) {
  test(`streamed document ${index + 1} matches the whole renderer at every append`, () => {
    const update = createMarkdownStream(true);
    for (let end = 1; end <= document.length; end++) {
      const source = document.slice(0, end);
      expect(update(source, true).map(part => part.html).join(""), `prefix ${end} of ${JSON.stringify(document)}`)
        .toBe(renderMarkdown(source, true));
    }
    expect(update(document, false).map(part => part.html).join("")).toBe(renderMarkdown(document, true));
  });
}

test("completion keeps parts and a revised or shortened reply replaces its old content", () => {
  const update = createMarkdownStream();
  const source = "# Title\n\nFirst\n\nSecond\n\nTail";
  const parts = update(source, true);
  expect(update(source, false)).toBe(parts);
  for (const replacement of ["# Replaced\n\n**new**", "short", "", "a\n\nb\n\nc\n\nd"]) {
    expect(update(replacement, true).map(part => part.html).join("")).toBe(renderMarkdown(replacement));
  }
});

test("completed history stays a single sanitized document", () => {
  const update = createMarkdownStream();
  const source = "# Heading\n\nOne\n\nTwo\n\nThree";
  expect(update(source, false)).toEqual([{ start: 0, html: renderMarkdown(source) }]);
});

test("late definitions resolve links in earlier paragraphs and never retain unsafe URLs", () => {
  const update = createMarkdownStream(true);
  const source = "[ref]\n\nTwo\n\nThree\n\nEnd";
  update(source, true);
  expect(update(`${source}\n\n[ref]: https://example.com`, true)[0].html).toContain('href="https://example.com"');
  const html = update(`${source}\n\n[ref]: javascript:alert(1)`, true)[0].html;
  expect(html).not.toContain("javascript:");
  expect(html).toBe(renderMarkdown(`${source}\n\n[ref]: javascript:alert(1)`, true));
});

test("setext headings can reinterpret several adjacent blocks until a blank-line boundary", () => {
  for (const marker of ["***", "---", "___"]) for (const underline of ["===", "---"]) {
    const source = `Intro\n${marker}\nHeading\n${underline}\n\nBody\n\nTail`;
    const update = createMarkdownStream(true);
    for (let end = 1; end <= source.length; end++) {
      const text = source.slice(0, end);
      expect(update(text, true).map(part => part.html).join(""), `${marker}/${underline}, prefix ${end}`)
        .toBe(renderMarkdown(text, true));
    }
    expect(update(source, false).map(part => part.html).join("")).toBe(renderMarkdown(source, true));
    // A poll may deliver the divider before its setext underline, rather than
    // one character at a time. Completion must not retain that earlier parse.
    const batch = createMarkdownStream(true);
    batch(`Intro\n${marker}\nHeading`, true);
    const completed = `Intro\n${marker}\nHeading\n${underline}`;
    expect(batch(completed, false).map(part => part.html).join("")).toBe(renderMarkdown(completed, true));
  }
});
