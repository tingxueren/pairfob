import { beforeEach, afterEach } from "bun:test";
import { getFullTerminalView, publishFullTerminalView } from "../src/features/session/full-terminal/full-terminal-view";
import { withConnectedCompose } from "./compose-connection";

/** The isolated compose controls have no renderer or bridge of their own. */
export function withReadyTerminalCompose(): void {
  withConnectedCompose();
  let previous: ReturnType<typeof getFullTerminalView>;
  beforeEach(() => {
    previous = getFullTerminalView();
    publishFullTerminalView({ ...previous, stage: "live", busy: false });
  });
  afterEach(() => publishFullTerminalView(previous));
}
