import { expect, test } from "bun:test";
import { PanVelocity, glideDistance } from "./full-terminal-momentum";

test("a catch or a pause cannot coast with stale velocity", () => {
  const velocity = new PanVelocity();
  velocity.reset(0);
  velocity.move(150, 10);
  expect(velocity.release(10)).toBe(2.6);
  velocity.move(12, 30);
  expect(velocity.release(30)).toBeLessThan(2.6);
  velocity.move(-24, 50);
  expect(velocity.release(50)).toBe(-1.2);
  velocity.move(0, 145);
  expect(velocity.release(151)).toBe(0);
  velocity.reset(155);
  expect(velocity.release(160)).toBe(0);
});

test("a skipped frame integrates elapsed time rather than replaying a full-speed step", () => {
  expect(glideDistance(2, 0)).toBe(0);
  expect(glideDistance(-2, 325)).toBeCloseTo(-650 * (1 - Math.exp(-1)));
  expect(glideDistance(2, 3000)).toBeLessThan(650);
});
