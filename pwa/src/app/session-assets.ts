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
    // Headers alone do not establish that the download finished.
    if (!(await response.arrayBuffer()).byteLength) throw new SessionAssetsUnavailable();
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

export async function prepareSessionAssets(): Promise<void> {
  if (typeof document === "undefined" || isNativeRuntime()) return;
  const list = document.querySelector<HTMLMetaElement>('meta[name="pairfob-connected-assets"]')?.content;
  if (!list) return; // Vite development and earlier HTML shells have no hint.
  // The installed worker serves these same hashed paths from Cache Storage.
  // Before it controls the page, let the browser use its regular HTTP cache.
  await ensureSessionFiles(list, fetch, async file =>
    navigator.serviceWorker?.controller ? globalThis.caches?.match(file) : undefined);
}
