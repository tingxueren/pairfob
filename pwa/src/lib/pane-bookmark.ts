/** One local, short-lived bookmark. The digest covers identity only. */
export const RETURN_KEY = "pairfob:last-pane:v1";
export const RETURN_TTL = 24 * 60 * 60 * 1000;

export type PaneBookmark = {
  daemonId: string;
  deviceId: string;
  paneId: string;
  digest: string;
  at: number;
};

export async function identityDigest(identity: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function readBookmark(now = Date.now()): PaneBookmark | null {
  try {
    const raw = localStorage.getItem(RETURN_KEY);
    if (!raw) return null;
    const parsed: unknown = raw.length < 2048 ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      const { daemonId, deviceId, paneId, at, digest } = parsed as PaneBookmark;
      if ([daemonId, deviceId, paneId].every(id => typeof id === "string" && id.length > 0 && id.length <= 512)
        && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)
        && Number.isSafeInteger(at) && now >= at && now - at < RETURN_TTL) {
        return { daemonId, deviceId, paneId, at, digest };
      }
    }
  } catch { /* No storage is an ordinary cold start. */ }
  try { localStorage.removeItem(RETURN_KEY); } catch { /* unavailable */ }
  return null;
}

export function writeBookmark({ daemonId, deviceId, paneId, digest, at }: PaneBookmark): void {
  try { localStorage.setItem(RETURN_KEY, JSON.stringify({ daemonId, deviceId, paneId, digest, at })); }
  catch { /* A local shortcut must never block navigation. */ }
}

/** Another tab may already own a newer destination. */
export function dropBookmark(daemonId: string, expected?: PaneBookmark): void {
  const saved = readBookmark();
  if (saved?.daemonId !== daemonId || (expected && !sameBookmark(expected, saved))) return;
  try { localStorage.removeItem(RETURN_KEY); } catch { /* unavailable */ }
}

export function sameBookmark(a: PaneBookmark, b: PaneBookmark | null): boolean {
  return b !== null && a.at === b.at && a.digest === b.digest && a.deviceId === b.deviceId
    && a.daemonId === b.daemonId && a.paneId === b.paneId;
}
