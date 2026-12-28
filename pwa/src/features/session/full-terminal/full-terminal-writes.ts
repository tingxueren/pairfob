type Write = {
  full: boolean;
  current(): boolean;
  apply(done: () => void): void;
  failed(error: unknown): void;
};

type Lane = { pending: number; waiting: Write[]; draining: boolean };
const lanes = new WeakMap<object, Lane>();
const updates = new WeakMap<object, () => void>();

export function afterWriteBatch(writer: object, update: () => void): void {
  const scheduled = updates.has(writer);
  updates.set(writer, update);
  if (scheduled) return;
  queueMicrotask(() => {
    const latest = updates.get(writer);
    updates.delete(writer);
    latest?.();
  });
}

export function scheduleTerminalWrite(writer: object, write: Write): void {
  const lane = lanes.get(writer) ?? { pending: 0, waiting: [], draining: false };
  lanes.set(writer, lane);
  if (write.full && lane.waiting.length) lane.waiting = lane.waiting.filter(item => item.current());
  lane.waiting.push(write);
  drain(lane);
}

function drain(lane: Lane): void {
  if (lane.draining) return;
  lane.draining = true;
  try {
    while (lane.waiting.length) {
      const next = lane.waiting[0];
      if (next.full && lane.pending) return;
      lane.waiting.shift();
      if (!next.current()) continue;
      lane.pending++;
      const done = () => {
        lane.pending--;
        if (!lane.pending && lane.waiting.length) drain(lane);
      };
      try {
        next.apply(done);
      } catch (error) {
        done();
        next.failed(error);
      }
    }
  } finally {
    lane.draining = false;
  }
}
