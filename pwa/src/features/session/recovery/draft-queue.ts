import { configuredGeneration, draftEpoch } from "../../../lib/draft-storage";
import { draftAddress, eraseSealedDraft, saveSealedDraft, type DraftAddress } from "../../../lib/draft-vault";
import { activeDraftGeneration, draftFailure } from "./draft-settings";
import type { RecoveryOwner } from "./owner";
import type { ComposeInputMode } from "../../../lib/compose-draft-scope";

export type DraftTarget = {
  scope: string;
  generation: string;
  daemonId: string;
  epoch: number;
  address: Promise<DraftAddress>;
  saveBy: number;
};

export function sealedScope(owner: RecoveryOwner, mode: ComposeInputMode, generation: string): string {
  return JSON.stringify([generation, owner.identity, mode]);
}

export function targetFor(owner: RecoveryOwner, mode: ComposeInputMode, generation: string): DraftTarget {
  const scope = sealedScope(owner, mode, generation);
  const address = draftAddress(scope, owner.daemonId, generation);
  void address.catch(() => draftFailure(generation));
  return { scope, generation, address, daemonId: owner.daemonId, epoch: draftEpoch(owner.daemonId), saveBy: 0 };
}

type Job = { target: DraftTarget; text: string; flush(): void; cancel(): void };
const pending = new Map<string, Job>();
const QUIET_MS = 200;
const MAX_INTERVAL_MS = 600;

export function targetEnabled(target: DraftTarget): boolean {
  return activeDraftGeneration() === target.generation && target.generation === configuredGeneration()
    && target.epoch === draftEpoch(target.daemonId);
}

/** Replacing a pending write also invalidates crypto already in flight.
 * A clear after Send never waits for the typing debounce. */
export function queueDraft(target: DraftTarget, text: string): void {
  const { scope } = target;
  const prior = pending.get(scope);
  // Some keyboards publish the same committed value at compositionend
  // and input. The second event must not cancel the first write.
  if (prior?.target === target && prior.text === text) return;
  prior?.cancel();
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = () => pending.get(scope) === job && targetEnabled(target);
  const write = async () => {
    try {
      const address = await target.address;
      if (!current()) return;
      if (text) await saveSealedDraft(address, text, current);
      else await eraseSealedDraft(address);
    } catch {
      if (current()) draftFailure(target.generation);
    } finally {
      if (pending.get(scope) === job) pending.delete(scope);
    }
  };
  const job: Job = {
    target, text,
    flush() {
      if (started) return;
      started = true;
      clearTimeout(timer);
      target.saveBy = text ? performance.now() + MAX_INTERVAL_MS : 0;
      void write();
    },
    cancel() {
      clearTimeout(timer);
      pending.delete(scope);
    },
  };
  pending.set(scope, job);
  // Start the first committed edit immediately. Coalesce a typing burst,
  // but continuous typing must never postpone every save until pagehide.
  const remaining = target.saveBy - performance.now();
  if (text && remaining > 0) timer = setTimeout(job.flush, Math.min(QUIET_MS, remaining));
  else job.flush();
}

export function flushDraft(target: DraftTarget): void {
  pending.get(target.scope)?.flush();
}
