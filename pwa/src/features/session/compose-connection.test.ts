import { afterEach, expect, test } from "bun:test";
import { withConnectedCompose } from "../../../test-support/compose-connection";
import type { LiveSession } from "../../lib/protocol/session-types";
import { attachLiveSession, liveSession } from "../computers/catalog-store";
import { acceptTargetConfig, catalogReadCurrent, noteFreshCatalog, requireFreshTarget } from "./recovery/owner";
import { networkOnline, setNetworkOnline } from "../connection/connection-store";
import { composeBlock, subscribeComposeConnection } from "./compose-connection";

const network = networkOnline();
const transition = withConnectedCompose();
test("a new socket cannot unlock cached compose before its config and subsequent snapshot", () => {
  const session = liveSession()!;
  setNetworkOnline(true);
  const stale = catalogReadCurrent(session);
  requireFreshTarget(session);
  const oldConfig = acceptTargetConfig(session);
  requireFreshTarget(session);
  oldConfig();
  noteFreshCatalog(session);
  expect(composeBlock()).toBe("verifying");
  const early = catalogReadCurrent(session);
  acceptTargetConfig(session)();
  expect(stale()).toBeFalse();
  expect(early()).toBeFalse();
  expect(composeBlock()).toBe("verifying");
  noteFreshCatalog(session);
  expect(composeBlock()).toBeNull();
});
afterEach(() => { setNetworkOnline(network); });

test("a missing or unverified owner and an offline page cannot submit", () => {
  setNetworkOnline(true);
  expect(composeBlock()).toBeNull();
  setNetworkOnline(false);
  expect(composeBlock()).toBe("offline");
  setNetworkOnline(true);
  transition("verifying");
  expect(composeBlock()).toBe("verifying");
  transition("connecting");
  expect(composeBlock()).toBe("connecting");
  transition("disconnected");
  expect(composeBlock()).toBe("offline");
  attachLiveSession({ connectionPhase: () => "connected", isConnected: () => false } as LiveSession);
  expect(composeBlock()).toBe("verifying");
  attachLiveSession(null);
  expect(composeBlock()).toBe("offline");
});

test("an owner change cancels pending work even at the same phase and retires the old listener", () => {
  setNetworkOnline(true);
  const changes: unknown[] = [];
  const release = subscribeComposeConnection(() => changes.push(composeBlock()));
  try {
    transition("verifying");
    transition("verifying");
    transition("connected");
    attachLiveSession({ isConnected: () => true } as LiveSession);
    transition("disconnected");
    setNetworkOnline(false);
    expect(changes).toEqual(["verifying", null, null, "offline"]);
  } finally { release(); }
  setNetworkOnline(true);
  expect(changes).toHaveLength(4);
});
