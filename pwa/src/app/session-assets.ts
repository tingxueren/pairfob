import { isNativeRuntime } from "../lib/runtime-config";
import { HTTP_REQUEST_TIMEOUT_MS, type FetchLike } from "../lib/request-deadline";
import { savedComputerCount } from "../lib/saved-computer-count";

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

/**
 * On a cold site with a saved computer, overlap just the largest session script
 * with startup. This is a normal read, never a module import. The usual checks
 * still validate the status, MIME type and complete body before execution.
 */
export function primeSessionScript(list: string, read: FetchLike, timeoutMs = HTTP_REQUEST_TIMEOUT_MS) {
  const files = list.trim().split(/\s+/);
  const file = files[0];
  if (!file.endsWith(".js") || !files.every(path => asset.test(path))) return;
  const started = Date.now();
  const controller = new AbortController();
  let pending: Promise<Response> | undefined = read(file, { mode: "same-origin", priority: "low", signal: controller.signal });
  void pending.catch(() => undefined);
  const expire = setTimeout(() => { pending = undefined; controller.abort(); }, timeoutMs);

  return (expected: string) => {
    const response = pending;
    if (!response) return;
    pending = undefined;
    clearTimeout(expire);
    const elapsed = Date.now() - started;
    if (expected !== list || elapsed < 0 || elapsed >= timeoutMs) {
      controller.abort();
      return;
    }
    let used = false;
    const take: FetchLike = (path, init) => {
      if (path !== file || used) return read(path, init);
      used = true;
      // The body is now under ensureSessionFiles' common deadline.
      init?.signal?.addEventListener("abort", () => controller.abort(), { once: true });
      return response;
    };
    return { read: take, elapsed, release: () => { if (!used) controller.abort(); } };
  };
}

function primeColdSite() {
  try {
    if (typeof document === "undefined" || !document.querySelector?.("script[data-pairfob-origin]") ||
      isNativeRuntime() || !navigator.serviceWorker || navigator.serviceWorker.controller || !savedComputerCount()) return;
    const list = sessionAssetList();
    if (list) return primeSessionScript(list, fetch);
  } catch { /* The ordinary path owns errors, including denied storage. */ }
}

function sessionAssetList() {
  return document.querySelector<HTMLMetaElement>('meta[name="pairfob-connected-assets"]')?.content;
}

const takeFirstScript = primeColdSite();

export async function prepareSessionAssets(): Promise<void> {
  if (typeof document === "undefined" || isNativeRuntime()) return;
  const list = sessionAssetList();
  if (!list) return; // Vite development and earlier HTML shells have no hint.
  const workers = navigator.serviceWorker;
  const copies = workers && !workers.controller ? new Map<string, Response>() : undefined;
  const first = takeFirstScript?.(list);
  const started = Date.now();
  try {
    await ensureSessionFiles(list, first?.read ?? fetch, async file =>
      workers?.controller ? globalThis.caches?.match(file) : undefined, HTTP_REQUEST_TIMEOUT_MS, copies);
  } finally {
    first?.release();
  }
  if (workers && copies?.size) {
    // Even a local read can finish before the worker has installed. Allow
    // time for claim(), finishing as soon as both prerequisites are met.
    // Bound a stalled install to one second, including any early head start.
    const grace = Math.min(1_000, 500 + (first?.elapsed ?? 0), Math.max(350, Date.now() - started));
    try { await shareWithInstallingWorker(workers, copies, globalThis.caches, grace); }
    catch { /* Some private contexts deny even access to Cache Storage. */ }
  }
}
