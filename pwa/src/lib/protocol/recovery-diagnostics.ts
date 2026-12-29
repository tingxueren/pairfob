import { diagnosticMachine, recordConnectionDiagnostic } from "./connection-diagnostics";

export type RecoveryClock = () => { machine_no?: number; recovery_id?: number; recovery_elapsed_ms?: number };
let nextRecovery = Date.now();

/** One logical session's recovery, across old-path probe and relay retries. */
export class RecoveryDiagnostics {
  private clock: RecoveryClock | undefined;
  private active = false;
  private readonly machine: number | undefined;

  constructor(daemonId?: string) {
    this.machine = daemonId ? diagnosticMachine(daemonId) : undefined;
  }

  start(): void {
    if (this.active) return;
    const id = ++nextRecovery;
    const started = performance.now();
    this.clock = () => ({ machine_no: this.machine, recovery_id: id, recovery_elapsed_ms: Math.max(0, performance.now() - started) });
    this.active = true;
    recordConnectionDiagnostic({ event: "recovery_start", ...this.clock() });
  }

  context = (): RecoveryClock | undefined => this.clock;

  networkMode(reason: string): void {
    recordConnectionDiagnostic({ ...this.current(), event: "network_mode", reason });
  }

  /** A dial may survive hidden -> visible. Its stages use the current recovery;
   * connect_id still links stages belonging to that same underlying dial. */
  current: RecoveryClock = () => this.clock?.() ?? { machine_no: this.machine };

  ready(): void {
    if (!this.active) return;
    this.active = false;
    recordConnectionDiagnostic({ event: "recovery_ready", ...this.clock?.() });
  }

  cancel(): void {
    if (this.active) recordConnectionDiagnostic({ event: "recovery_cancelled", ...this.clock?.() });
    this.active = false;
    this.clock = undefined;
  }
}
