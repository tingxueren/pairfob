import { expect, test } from "bun:test";
import { assetGraph, connectedAssets, largestScriptFirst, scheduleOriginRequest } from "./build-asset-manifest";

test("the session hint adds only new static scripts and styles to the startup closure", () => {
  const key = "src/app/connected-runtime.ts";
  const manifest = {
    "index.html": { isEntry: true, file: "assets/app.js", imports: ["common"], dynamicImports: [key] },
    common: { file: "assets/shared.js", css: ["assets/base.css"] },
    [key]: { file: "assets/session.js", imports: ["common", "input"], css: ["assets/session.css"], dynamicImports: ["terminal"] },
    input: { file: "assets/input.js", css: ["assets/input.css"], assets: ["assets/photo.png"] },
    terminal: { file: "assets/xterm.js" },
  };
  expect(connectedAssets(manifest)).toEqual(["/assets/input.css", "/assets/input.js", "/assets/session.css", "/assets/session.js"]);
  expect(() => connectedAssets({ ...manifest, input: { file: "../outside.js" } })).toThrow();
});

test("startup excludes deferred features while every chunk carries its own offline dependencies", () => {
  const graph = assetGraph({
    "index.html": { isEntry: true, file: "assets/app-a.js", imports: ["shared"], dynamicImports: ["session"] },
    shared: { file: "assets/shared-b.js", css: ["assets/base-b.css"] },
    session: { file: "assets/session-c.js", imports: ["shared"], css: ["assets/session-c.css"], dynamicImports: ["scanner"] },
    scanner: { file: "assets/scanner-d.js" },
  });
  expect(graph.startup).toEqual(["/assets/app-a.js", "/assets/base-b.css", "/assets/shared-b.js"]);
  expect(graph.chunks["/assets/session-c.js"]).toEqual([
    "/assets/base-b.css", "/assets/session-c.css", "/assets/session-c.js", "/assets/shared-b.js",
  ]);
  expect(graph.chunks["/assets/session-c.js"]).not.toContain("/assets/scanner-d.js");
});

test("a missing dependency or a path outside generated assets fails the build", () => {
  expect(() => assetGraph({ "index.html": { isEntry: true, file: "assets/a.js", imports: ["missing"] } })).toThrow();
  expect(() => assetGraph({ "index.html": { isEntry: true, file: "../secret.js" } })).toThrow();
});

test("the icon faces are cacheable files that no chunk waits for", () => {
  const face = "assets/symbols-nerd-font-bmp-BZeCxFc0.woff2";
  const graph = assetGraph({
    "index.html": { isEntry: true, file: "assets/app-a.js", css: ["assets/app-a.css"], assets: [face], dynamicImports: ["session"] },
    session: { file: "assets/session-c.js", imports: ["index.html"], assets: [face] },
    "src/shared/ui/fonts/symbols-nerd-font-bmp.woff2": { file: face },
  });
  expect(graph.startup).toEqual(["/assets/app-a.css", "/assets/app-a.js"]);
  expect(graph.chunks["/assets/session-c.js"]).toEqual(["/assets/app-a.css", "/assets/app-a.js", "/assets/session-c.js"]);
  expect(graph.chunks[`/${face}`]).toEqual([`/${face}`]);
});

test("the config module runs before index with one hashed URL, inside the startup graph", () => {
  const src = "/assets/origin-request-A_bc-123.js";
  const entry = '<script type="module" crossorigin src="/assets/main-app.js"></script>';
  const preload = '<link rel="modulepreload" crossorigin href="' + src + '">';
  const page = "<head>" + entry + preload + "</head>";
  const result = scheduleOriginRequest(page, [src]);
  expect(result.indexOf("data-pairfob-origin")).toBeGreaterThan(0);
  expect(result.indexOf("data-pairfob-origin")).toBeLessThan(result.indexOf(entry));
  expect(result.split(src)).toHaveLength(2);
  expect(result).not.toContain("async");
  expect(result).not.toContain("/api/config");
  expect(scheduleOriginRequest(result, [src])).toBe(result);
  expect(scheduleOriginRequest(entry, [])).toBe(entry); // native
  expect(scheduleOriginRequest(page, ["https://other.test" + src])).toBe(page);
  expect(() => scheduleOriginRequest(entry, [src])).toThrow();
  expect(() => scheduleOriginRequest(preload, [src])).toThrow();
});

test("the cold hint starts with one largest session script and preserves all other files in order", async () => {
  const files = ["/assets/main.css", "/assets/a.js", "/assets/b.js", "/assets/c.js"];
  const size = async (file: string) => {
    expect(file.endsWith(".js")).toBeTrue();
    return file === files[1] ? 45 : 90;
  };
  expect(await largestScriptFirst(files, size)).toEqual([files[2], files[0], files[1], files[3]]);
  expect(await largestScriptFirst([files[0]], size)).toEqual([files[0]]);
  expect(await largestScriptFirst([], size)).toEqual([]);
});
