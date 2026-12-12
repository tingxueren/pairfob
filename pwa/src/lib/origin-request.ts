import { beforeRequestDeadline, HTTP_REQUEST_TIMEOUT_MS, type FetchLike } from "./request-deadline.ts";
import { isNativeRuntime, relayOrigin, relayURLFor } from "./runtime-config.ts";

// A relay can send headers and then stall. Keep the body under the same
// deadline. Protocol validation and translated errors still belong to boot.
export function readOriginText(fetchImpl: FetchLike, origin: string, timeoutMs = HTTP_REQUEST_TIMEOUT_MS): Promise<string> {
  return beforeRequestDeadline(async signal => {
    const response = await fetchImpl(relayURLFor(origin, "/api/config"), { cache: "no-store", signal });
    if (!response.ok) throw new Error("Origin unavailable");
    return response.text();
  }, { timeoutMs });
}

// One response belongs to one document's first boot. Even a failed request
// is consumed exactly once. A retry, another origin or a suspended startup
// past the deadline must make a new live request.
export function earlyOriginRequest(fetchImpl: FetchLike, origin: string, now = Date.now) {
  const started = now();
  let pending: Promise<string> | undefined = readOriginText(fetchImpl, origin);
  // Boot will handle the original rejection after locale initialization.
  void pending.catch(() => undefined);
  return (reader: FetchLike, target: string): Promise<string> => {
    const first = pending;
    pending = undefined;
    const elapsed = now() - started;
    return first && reader === fetchImpl && target === origin && elapsed >= 0 && elapsed < HTTP_REQUEST_TIMEOUT_MS
      ? first : readOriginText(reader, target);
  };
}

// Only the built web application opts in. No requests on import in the
// native shell, demo, test harness, Vite development or fixture pages.
export const requestOriginConfig = typeof document !== "undefined" &&
  document.querySelector?.("script[data-pairfob-origin]") && !isNativeRuntime()
  ? earlyOriginRequest(fetch, relayOrigin())
  : readOriginText;
