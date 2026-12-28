import { guardedReply } from "../../../lib/guarded";
import type { LiveSession } from "../../../lib/protocol/client";
import { ProtocolError } from "../../../lib/protocol/errors";

// Must match the daemon's guarded Enter read. Herdr protocol 19 interprets
// lines=0 as a zero-row snapshot, so an explicit positive window is required.
const GUARDED_PANE_READ_LINES = 80;

const RETRYABLE_GUARDED_READ = new Set(["backpressure", "daemon_replaced", "disconnected", "reconnecting", "timeout", "unbound"]);

export async function guardedSubmit(
  session: LiveSession,
  paneId: string,
  text: string,
  isActive: () => boolean,
  reserveDraft: () => () => void,
  submitted: () => void,
): Promise<"sent" | "stalled" | "cancelled"> {
  return guardedReply({
    text,
    isActive,
    sendText: async (value) => {
      const restore = reserveDraft();
      try {
        if (!isActive()) throw new ProtocolError("conflict");
        await session.sendText(paneId, value);
      } catch (error) {
        // Text with a lost acknowledgement may already be in the PTY. Never
        // offer it as unsent or follow it with Enter after a reconnect.
        if (error instanceof ProtocolError && error.code === "unknown_outcome") submitted();
        else restore();
        throw error;
      }
      submitted();
    },
    // Matching the daemon's bounds makes this hash a proof of the exact screen
    // it will check immediately before sending Enter.
    read: async () => session.paneRead(paneId, GUARDED_PANE_READ_LINES, "text"),
    retryRead: (error) => error instanceof ProtocolError && RETRYABLE_GUARDED_READ.has(error.code),
    sendEnter: async ({ expectedPrompt: prompt, expectedSignature }) => {
      await session.sendKeys(paneId, ["enter"], {
        intent: "submit",
        expected_prompt: prompt,
        expected_signature: expectedSignature,
      });
    },
  });
}
