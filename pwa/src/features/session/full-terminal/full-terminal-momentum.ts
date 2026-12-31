const DECAY_MS = 325;
const WINDOW_MS = 100;

export class PanVelocity {
  private time = 0;
  private speed = 0;

  reset(now: number): void {
    this.time = now;
    this.speed = 0;
  }

  move(pixels: number, now: number): void {
    if (!pixels) return;
    const elapsed = now - this.time;
    if (elapsed > WINDOW_MS) return this.reset(now);
    this.time = now;
    const sample = Math.max(-2.6, Math.min(2.6, pixels / Math.max(8, elapsed)));
    const weight = this.speed * sample <= 0 ? 1 : 1 - Math.exp(-elapsed / 36);
    this.speed += weight * (sample - this.speed);
  }

  release(now: number): number {
    const age = now - this.time;
    return age > WINDOW_MS || Math.abs(this.speed) < 0.25 ? 0 : this.speed * Math.exp(-age / WINDOW_MS);
  }
}

export function glideDistance(speed: number, elapsed: number): number {
  return speed * DECAY_MS * -Math.expm1(-elapsed / DECAY_MS);
}

export function startGlide(speed: number, pitch: number, advance: (lines: number) => boolean, done: () => void): () => void {
  const start = performance.now();
  let frame = requestAnimationFrame(step);
  let delivered = 0;
  function step(now: number) {
    const elapsed = Math.max(0, now - start);
    const total = Math.trunc(glideDistance(speed, elapsed) / pitch);
    const lines = Math.max(-6, Math.min(6, total - delivered));
    delivered = total;
    if (Math.abs(speed) * Math.exp(-elapsed / DECAY_MS) < 0.045 || !advance(lines)) return done();
    frame = requestAnimationFrame(step);
  }
  return () => cancelAnimationFrame(frame);
}
