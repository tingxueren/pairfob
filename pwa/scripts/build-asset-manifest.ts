import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { dependencyAssets, startupAssets, type BuildManifest } from "./performance-budget";

export function assetGraph(manifest: BuildManifest) {
  const path = (file: string) => {
    if (!/^assets\/[A-Za-z0-9_.-]+$/.test(file)) throw new Error(`Invalid build asset: ${file}`);
    return `/${file}`;
  };
  const chunks = Object.fromEntries(Object.keys(manifest).sort().map(key => [
    path(manifest[key].file), dependencyAssets(manifest, key).map(path),
  ]));
  return { schema: 1, startup: startupAssets(manifest).map(path), chunks };
}

/** Static files needed only once a saved or newly paired computer is opened. */
export function connectedAssets(manifest: BuildManifest): string[] {
  const initial = new Set(startupAssets(manifest));
  return dependencyAssets(manifest, "src/app/connected-runtime.ts")
    .filter(file => !initial.has(file) && /\.(?:js|css)$/.test(file))
    .map(file => {
      if (!/^assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(file)) throw new Error("Invalid connected asset");
      return `/${file}`;
    });
}

/** The cold-site reader can start one request before the main module runs. */
export async function largestScriptFirst(files: string[], bytes: (file: string) => Promise<number>): Promise<string[]> {
  const scripts = files.filter(file => file.endsWith(".js"));
  if (!scripts.length) return files;
  const sizes = await Promise.all(scripts.map(bytes));
  const first = scripts[sizes.indexOf(Math.max(...sizes))];
  return [first, ...files.filter(path => path !== first)];
}

/**
 * Run an existing, independently loadable static import as soon as it arrives.
 * The module map shares it with index. A fetch preload can issue two no-store
 * requests in WebKit. Native builds have no such chunk.
 */
export function scheduleOriginRequest(html: string, startup: string[]): string {
  const src = startup.find(path => /^\/assets\/origin-request-[a-zA-Z0-9_-]+\.js$/.test(path));
  if (!src || html.includes("data-pairfob-origin")) return html;
  const preload = `<link rel="modulepreload" crossorigin href="${src}">`;
  const entry = '<script type="module"';
  if (!html.includes(preload) || !html.includes(entry)) throw new Error("Missing origin request preload or entry");
  // Ordered modules let WebKit run the small one before the shared importer.
  const script = `<script type="module" crossorigin data-pairfob-origin src="${src}"></script>`;
  return html.replace(preload, "").replace(entry, `${script}\n    ${entry}`);
}

export async function writeAssetManifest(directory: string): Promise<string> {
  const manifest = JSON.parse(await readFile(resolve(directory, ".vite/manifest.json"), "utf8"));
  const graph = assetGraph(manifest);
  const assets = (await readdir(resolve(directory, "assets"))).filter(name => !name.startsWith("pwa-assets-"))
    .map(name => `/assets/${name}`).sort();
  const content = JSON.stringify({ ...graph, assets });
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const url = `/assets/pwa-assets-${hash}.json`;
  await writeFile(resolve(directory, url.slice(1)), content);
  const index = resolve(directory, "index.html");
  const html = (await readFile(index, "utf8")).replace(/\s*<meta name="pairfob-(?:connected-)?assets" content="[^"]*"\s*\/>/g, "");
  if (!html.includes("</head>")) throw new Error("Missing application HTML head");
  const session = await largestScriptFirst(connectedAssets(manifest), async file =>
    (await stat(resolve(directory, file.slice(1)))).size);
  const hints = [
    `<meta name="pairfob-assets" content="${url}" />`,
    `<meta name="pairfob-connected-assets" content="${session.join(" ")}" />`,
  ];
  const scheduled = scheduleOriginRequest(html, graph.startup);
  await writeFile(index, scheduled.replace("</head>", `  ${hints.join("\n    ")}\n  </head>`));
  return url;
}

if (import.meta.main) console.log(`Asset graph: ${await writeAssetManifest(resolve(process.argv[2] ?? "dist"))}`);
