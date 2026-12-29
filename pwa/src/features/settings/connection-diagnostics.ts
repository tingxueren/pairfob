import { connectionDiagnostics, diagnosticCounts } from "../../lib/protocol/connection-diagnostics";
import { connectionSummary } from "../../lib/protocol/connection-summary";
import { readWorkerNotificationEvidence } from "./notification-diagnostics";

export async function downloadConnectionDiagnostics({ selected, order, transport }: {
  selected?: number; order: (number | undefined)[]; transport?: string;
}): Promise<void> {
  const records = connectionDiagnostics();
  const summary = connectionSummary(records, selected);
  const report = { version: 1, exported_at: new Date().toISOString(), summary,
    catalog_machine_order: order, current_transport: transport === "p2p" || transport === "relay" ? transport : undefined,
    records, counts: diagnosticCounts(), worker_notifications: await readWorkerNotificationEvidence() };
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `pairfob-connection-${Date.now()}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
