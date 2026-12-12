import { t } from "./i18n.ts";
import { ProtocolError } from "./protocol/errors.ts";
import { beforeRequestDeadline, RequestDeadlineExceeded, type FetchLike, type RequestOptions } from "./request-deadline.ts";

export { HTTP_REQUEST_TIMEOUT_MS, type FetchLike } from "./request-deadline.ts";

export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: RequestOptions = {},
): Promise<Response> {
  try {
    return await beforeRequestDeadline(signal => fetchImpl(input, { ...init, signal }), options);
  } catch (error) {
    if (error instanceof RequestDeadlineExceeded) throw new ProtocolError("timeout", t("err.timeoutNetwork"));
    throw error;
  }
}
