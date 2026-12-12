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
};

export function targetFor(owner: RecoveryOwner, mode: ComposeInputMode, generation: string): DraftTarget {
  const scope = JSON.stringify([generation, owner.identity, mode]);
  const address = draftAddress(scope, owner.daemonId, generation);
  void address.catch(() => draftFailure(generation));
  return { scope, generation, address, daemonId: owner.daemonId, epoch: draftEpoch(owner.daemonId) };
}

type Job = { flush(): void; cancel(): void };
const pending = new Map<string, Job>();

export function targetEnabled(target: DraftTarget): boolean {
  return activeDraftGeneration() === target.generation && target.generation === configuredGeneration()
    && target.epoch === draftEpoch(target.daemonId);
}

/** Replacing a pending write also invalidates crypto already in flight.
 * A clear after Send never waits for the typing debounce. */
export function queueDraft(target: DraftTarget, text: string): void {
  const { scope } = target;
  pending.get(scope)?.cancel();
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
    flush() {
      if (started) return;
      started = true;
      clearTimeout(timer);
      void write();
    },
    cancel() {
      clearTimeout(timer);
      pending.delete(scope);
    },
  };
  pending.set(scope, job);
  if (text) timer = setTimeout(job.flush, 200);
  else job.flush();
}

export function flushDraft(target: DraftTarget): void {
  pending.get(target.scope)?.flush();
}
