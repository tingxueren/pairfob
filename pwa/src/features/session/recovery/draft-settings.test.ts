import { beforeEach, expect, test } from "bun:test";
import { resetBoardTestDOM } from "../../../../test-support/dom";
import { configuredGeneration, draftPreference, DRAFT_PREFERENCE } from "../../../lib/draft-storage";
import { bindDraftSettings, draftSettings, setDraftRecovery } from "./draft-settings";

beforeEach(async () => {
  await resetBoardTestDOM();
  localStorage.removeItem(DRAFT_PREFERENCE);
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {
    open() { throw new Error("unavailable"); },
  } });
});

test("only a missing preference triggers initialization, not opt-out or a malformed value", () => {
  expect(draftPreference()).toBeNull();
  for (const token of ["off", "", "AB".repeat(16), "a".repeat(31)]) {
    localStorage.setItem(DRAFT_PREFERENCE, token);
    const release = bindDraftSettings();
    expect(draftSettings()).toEqual({ generation: "", busy: false, error: null });
    expect(configuredGeneration()).toBe("");
    release();
  }
  const valid = "af".repeat(16);
  localStorage.setItem(DRAFT_PREFERENCE, valid);
  expect(configuredGeneration()).toBe(valid);
});

test("a blocked first boot stays retryable; an explicit request surfaces the failure", async () => {
  const release = bindDraftSettings();
  try {
    expect(draftSettings().busy).toBeTrue();
    for (let step = 0; step < 50 && draftSettings().busy; step++) await Bun.sleep(5);
    expect(draftSettings()).toEqual({ generation: "", busy: false, error: null });
    expect(draftPreference()).toBeNull();
    await setDraftRecovery(true);
    expect(draftSettings()).toEqual({ generation: "", busy: false, error: "unavailable" });
    expect(draftPreference()).toBeNull();
  } finally { release(); }
});
