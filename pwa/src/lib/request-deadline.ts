// Keep the deadline independent of translated errors. The first web request
// can start before the rest of the application (including i18n) has loaded.
export const HTTP_REQUEST_TIMEOUT_MS = 12_000;
export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type RequestOptions = { timeoutMs?: number; signal?: AbortSignal };
export class RequestDeadlineExceeded extends Error {}

/**
 * Give small control-plane requests a real deadline while preserving a caller's
 * cancellation signal. AbortSignal.any is deliberately avoided for older iOS.
 */
export async function beforeRequestDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
  options: RequestOptions = {},
): Promise<T> {
  const controller = new AbortController();
  const callerSignal = options.signal;
  if (callerSignal?.aborted) throw callerSignal.reason ?? new DOMException("Aborted", "AbortError");

  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? HTTP_REQUEST_TIMEOUT_MS);

  try {
    const response = await request(controller.signal);
    if (timedOut) throw new RequestDeadlineExceeded();
    return response;
  } catch (error) {
    if (timedOut) throw new RequestDeadlineExceeded();
    throw error;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}
