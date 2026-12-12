import { isNativeRuntime } from "../lib/runtime-config";
import { HTTP_REQUEST_TIMEOUT_MS, type FetchLike } from "../lib/request-timeout";

/**
 * A failed dynamic import may stay failed in WebKit even after a page reload.
 * Ordinary reads can be retried. Check only this build's additional session
 * files before asking the browser to instantiate any of the session modules.
 */
export class SessionAssetsUnavailable extends Error {}

const asset = /^\/assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css)$/;
function usable(file: string, response?: Response): response is Response {
  if (response?.status !== 200 || response.headers.get("content-length") === "0") return false;
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  return file.endsWith(".css") ? mime === "text/css" : /^(?:application|text)\/(?:javascript|ecmascript)$/.test(mime);
}

export async function ensureSessionFiles(
  list: string,
  read: FetchLike,
  match: (file: string) => Promise<Response | undefined>,
  timeoutMs = HTTP_REQUEST_TIMEOUT_MS,
  copies?: Map<string, Response>,
): Promise<void> {
  const files = list.trim().split(/\s+/);
  if (!files.every(file => asset.test(file))) throw new Error("Invalid session asset list");
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = async (file: string) => {
    const hit = await match(file).catch(() => undefined);
    if (usable(file, hit)) return;
    if (signal.aborted) throw new SessionAssetsUnavailable();
    const response = await read(file, { signal, mode: "same-origin" });
    if (!usable(file, response)) throw new SessionAssetsUnavailable();
    const copy = copies && response.type === "basic" && !response.redirected ? response.clone() : null;
    // Headers alone do not establish that the download finished.
    if (!(await response.arrayBuffer()).byteLength) throw new SessionAssetsUnavailable();
    if (copy) copies?.set(file, copy);
  };
  try {
    await Promise.race([
      Promise.all([...new Set(files)].map(check)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SessionAssetsUnavailable()), timeoutMs);
      }),
    ]);
  } catch {
    controller.abort();
    throw new SessionAssetsUnavailable();
  } finally {
    clearTimeout(timer);
  }
}

// First use after site data eviction can begin with a saved credential but
// no controlling worker. Keep checked same-origin bytes in the worker's own
// cache so a controller taking over between fetch and import can reuse them.
export const INSTALL_SHELL_CACHE = "pairfob-shell-v13";

export async function shareWithInstallingWorker(
  workers: ServiceWorkerContainer,
  copies: Map<string, Response>,
  storage: CacheStorage,
  graceMs: number,
): Promise<void> {
  if (!copies.size) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changed: (() => void) | undefined;
  try {
    const claimed = new Promise<void>(resolve => {
      if (workers.controller) return resolve();
      changed = () => { if (workers.controller) resolve(); };
      workers.addEventListener("controllerchange", changed);
    });
    const save = storage.open(INSTALL_SHELL_CACHE).then(cache =>
      Promise.all([...copies].map(([file, response]) => cache.put(file, response))));
    await Promise.race([
      Promise.all([claimed, save]),
      new Promise<void>(resolve => { timer = setTimeout(resolve, graceMs); }),
    ]);
  } catch {
    // Denied or full storage must never turn a successful live read into a failure.
  } finally {
    clearTimeout(timer);
    if (changed) workers.removeEventListener("controllerchange", changed);
  }
}

export async function prepareSessionAssets(): Promise<void> {
  if (typeof document === "undefined" || isNativeRuntime()) return;
  const list = document.querySelector<HTMLMetaElement>('meta[name="pairfob-connected-assets"]')?.content;
  if (!list) return; // Vite development and earlier HTML shells have no hint.
  const workers = navigator.serviceWorker;
  const copies = workers && !workers.controller ? new Map<string, Response>() : undefined;
  const started = Date.now();
  await ensureSessionFiles(list, fetch, async file =>
    workers?.controller ? globalThis.caches?.match(file) : undefined, HTTP_REQUEST_TIMEOUT_MS, copies);
  if (workers && copies?.size) {
    // On a fast first load WebKit may finish the check just before claim().
    // Bound the handoff by the cost of downloading the same files twice.
    const grace = Math.min(500, Math.max(0, Date.now() - started));
    try { await shareWithInstallingWorker(workers, copies, globalThis.caches, grace); }
    catch { /* Some private contexts deny even access to Cache Storage. */ }
  }
}
