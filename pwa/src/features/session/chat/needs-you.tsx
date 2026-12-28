import { SquareTerminal, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { t } from "../../../lib/i18n";
import type { PendingAsk } from "../../../lib/agent-trace-steps";
import { dialogKeys, MAX_DIALOG_KEYS, parseTerminalDialog, screenExcerpt } from "../../../lib/terminal-dialog";
import { ProtocolError } from "../../../lib/protocol/errors";
import { messageOf } from "../../../lib/notices";
import { liveSession } from "../../computers/catalog-store";
import { useAgentCard, usePaneId } from "../hooks";
import { dashboardStore, selectedAgent } from "../../dashboard/catalog-store";
import { composeBlock, subscribeComposeConnection } from "../compose-connection";
import { recoveryOwner, subscribeCatalogProof } from "../recovery/owner";
import { openPaneId } from "../session-store";
import { Button, Fold, Spinner } from "../../../shared/ui/primitives";
import { usePresence } from "../../../shared/react/use-presence";
import { MOTION_MS } from "../../../shared/ui/dom/motion";

/** Must match the daemon's guarded read (internal/daemon/rpc_input.go guardedPaneReadLines). */
const GUARDED_LINES = 80;
/** Re-reads after an answer, for a follow-up prompt the status poll has not seen yet. */
const FOLLOW_UP_READS_MS = [1500, 4000];

/** Must match the stream's own "at the latest turn" slack (agent-stream onScroll). */
const TAIL_SLACK_PX = 32;

/**
 * The card grows once its screen read lands, after the stream already settled
 * on the latest turn. A reader who was there stays there, so the choices are
 * not pushed below the fold; a reader further up is left alone.
 */
function useKeepTail(card: RefObject<HTMLElement | null>): void {
  const height = useRef(0);
  useLayoutEffect(() => {
    const node = card.current;
    const stream = node?.closest<HTMLElement>(".agent-stream");
    if (!node) return;
    const next = node.getBoundingClientRect().height;
    const grew = next - height.current;
    const first = height.current === 0;
    height.current = next;
    if (first || grew <= 0 || !stream) return;
    if (stream.scrollHeight - grew - stream.scrollTop - stream.clientHeight < TAIL_SLACK_PX) stream.scrollTop = stream.scrollHeight;
  });
}

type Screen = { text: string; hash?: string };
type Phase = "reading" | "ready" | "sending" | "sent";
type CardProps = { ask: PendingAsk | null; raised?: boolean; onTerminal?: () => void; onAnswered?: () => void };

function approvalOwner(): string {
  const pane = openPaneId();
  const agent = selectedAgent();
  if (!agent?.agentInstanceId || agent.status !== "blocked" || composeBlock()) return "";
  const owner = recoveryOwner(pane);
  return owner?.agentConfirmed ? JSON.stringify([owner.identity, agent.stateChangeSeq]) : "";
}

type Answer = { paneId: string; identity: string; outcome: "sending" | "sent" | "unknown" };
const answers = new Map<string, Answer>();

subscribeCatalogProof(() => {
  for (const [ticket, answer] of answers) {
    const agent = dashboardStore.get().agents.find(row => row.paneId === answer.paneId);
    if (!agent || !["working", "done", "idle"].includes(agent.status)) continue;
    const owner = recoveryOwner(answer.paneId);
    if (owner?.agentConfirmed && owner.identity === answer.identity) answers.delete(ticket);
  }
});

function subscribeApproval(update: () => void) {
  const connection = subscribeComposeConnection(update);
  const proof = subscribeCatalogProof(update);
  return () => { connection(); proof(); };
}

export function NeedsYouCard(props: CardProps) {
  useAgentCard(usePaneId());
  const owner = useSyncExternalStore(subscribeApproval, approvalOwner);
  const session = useSyncExternalStore(subscribeComposeConnection, liveSession);
  return <Approval key={owner} {...props} owner={owner} session={session} />;
}

/**
 * The agent stopped for the reader. The terminal's own prompt is what it waits
 * on, so the screen leads; the transcript's pending tool only fills in when the
 * screen shows no list. A numbered choice is answered here: the keys go with
 * the screen's hash and question, so the daemon refuses them if the prompt
 * changed since the reader saw it. Nothing retries; any failure only re-reads.
 *
 * `raised`: the agent stopped while the reader was watching this turn. The card
 * rises in and takes the one sweep a row on the session list takes when it
 * starts waiting. A card drawn for an agent already waiting is still.
 */
function Approval({ ask, raised = false, onTerminal, onAnswered, owner, session }: CardProps & {
  owner: string; session: ReturnType<typeof liveSession>;
}) {
  const paneId = usePaneId();
  const titleId = useId();
  const card = useRef<HTMLElement>(null);
  useKeepTail(card);
  const [screen, setScreen] = useState<Screen | null>(null);
  const [phase, publishPhase] = useState<Phase>("reading");
  const [choice, setChoice] = useState<number | null>(null);
  const [note, setNote] = useState<{ text: string; warn: boolean } | null>(null);
  // The line shuts over its last words, then they go.
  const lastNote = useRef(note);
  if (note) lastNote.current = note;
  const said = usePresence(note !== null, MOTION_MS.panel).mounted ? note ?? lastNote.current : null;
  const live = useRef({ mounted: true, phase: "reading" as Phase, hash: "", serial: 0, stale: 0, timers: [] as number[] });
  const setPhase = useCallback((next: Phase) => {
    live.current.phase = next;
    publishPhase(next);
  }, []);
  useLayoutEffect(() => {
    live.current.mounted = true;
    return () => {
      live.current.mounted = false;
      for (const timer of live.current.timers) clearTimeout(timer);
    };
  }, []);

  const current = useCallback(() => live.current.mounted && !!owner && owner === approvalOwner() && session === liveSession(), [owner, session]);
  const read = useCallback(async () => {
    // Offline there is nothing to read; the card falls back to its generic line.
    if (!session || !paneId || !current()) { setPhase("ready"); return; }
    const serial = ++live.current.serial;
    if (live.current.phase !== "sent") setPhase("reading");
    try {
      const view = await session.paneRead(paneId, GUARDED_LINES, "text");
      // A send in flight owns the card; its own outcome decides what comes next.
      if (!current() || serial !== live.current.serial) return;
      const changed = view.hash !== live.current.hash;
      live.current.hash = view.truncated ? "" : view.hash ?? "";
      setScreen({ text: view.text, hash: live.current.hash });
      if (view.truncated) setNote({ text: t("chat.truncated"), warn: true });
      if (changed) {
        setChoice(null);
        // A new prompt replaced the one answered: its "sent" note no longer applies.
        if (live.current.phase === "sent") setNote(null);
      }
      // After an answer the same screen stays locked, so the answer cannot go twice.
      const outcome = answers.get(owner + view.hash)?.outcome;
      if (outcome && outcome !== "sent") setNote({ text: t("promptProgress.unknown"), warn: true });
      setPhase(outcome ? "sent" : "ready");
    } catch (failure) {
      if (!current() || serial !== live.current.serial) return;
      setScreen(null);
      setChoice(null);
      setNote({ text: messageOf(failure, "read"), warn: true });
      setPhase("ready");
    }
  }, [paneId, session, current, owner, setPhase]);
  useEffect(() => { void read(); }, [read]);

  const dialog = screen ? parseTerminalDialog(screen.text) : null;
  const send = async () => {
    if (!current() || !session || !paneId || !dialog || !screen?.hash || choice === null || live.current.phase !== "ready") return;
    const ticket = owner + screen.hash;
    if (answers.has(ticket) || live.current.hash !== screen.hash) return;
    const keys = dialogKeys(dialog, choice);
    if (keys.length > MAX_DIALOG_KEYS) { setNote({ text: t("needs.tooFar"), warn: true }); return; }
    for (const timer of live.current.timers.splice(0)) clearTimeout(timer);
    if (answers.size >= 64) answers.delete(answers.keys().next().value!);
    const answer: Answer = { paneId, identity: recoveryOwner(paneId)!.identity, outcome: "sending" };
    answers.set(ticket, answer);
    live.current.serial++;
    setPhase("sending");
    setNote(null);
    try {
      await session.sendKeys(paneId, keys, {
        intent: "dialog", expected_prompt: dialog.question || dialog.options[0].label, expected_signature: screen.hash,
      });
      answer.outcome = "sent";
      if (!current() || answers.get(ticket) !== answer) return;
      live.current.stale = 0;
      setPhase("sent");
      setNote({ text: t("needs.sent"), warn: false });
      onAnswered?.();
      live.current.timers = FOLLOW_UP_READS_MS.map((delay) => window.setTimeout(() => { if (live.current.mounted) void read(); }, delay));
    } catch (failure) {
      if (answers.get(ticket) !== answer) return;
      if (failure instanceof ProtocolError && failure.code === "unknown_outcome") answer.outcome = "unknown";
      else answers.delete(ticket);
      if (!current()) return;
      const stale = failure instanceof ProtocolError && failure.code === "stale_prompt";
      live.current.stale = stale ? live.current.stale + 1 : 0;
      // A screen that keeps changing (a ticking line) cannot be answered from here.
      setNote({ text: stale ? t(live.current.stale > 1 ? "needs.unstable" : "needs.stale") : messageOf(failure), warn: true });
      setChoice(null);
      setPhase("ready");
      live.current.hash = "";
      void read();
    }
  };

  const busy = phase !== "ready" || !owner || !screen?.hash;
  const excerpt = !dialog && screen ? screenExcerpt(screen.text) : [];
  return <section ref={card} className={`needs-card${raised ? " rise-in is-raised" : ""}`} aria-labelledby={titleId}>
    <p className="needs-title" id={titleId}><TriangleAlert size={16} aria-hidden="true" />{t("needs.title")}</p>
    {dialog ? <>
      <pre className="needs-screen" aria-label={t("needs.screenAria")}>{screen?.text}</pre>
      <fieldset className="needs-dialog" disabled={busy}>
        <legend className="needs-question">{dialog.question}</legend>
        {dialog.options.map((option) => <Button key={option.number} aria-pressed={choice === option.number}
          className={`needs-option${choice === option.number ? " is-chosen" : ""}`}
          onClick={() => { setChoice(option.number); setNote(null); }}>
          {dialog.numbered && <span className="needs-option-number">{option.number}</span>}<span>{option.label}</span>
        </Button>)}
      </fieldset>
    </> : <>
      {ask && <div className="needs-ask"><span className="needs-verb">{ask.verb}</span><code className="needs-object">{ask.object}</code></div>}
      {excerpt.length > 0 ? <pre className="needs-screen" aria-label={t("needs.screenAria")}>{excerpt.join("\n")}</pre>
        : !ask && phase !== "reading" ? <p className="needs-generic">{t("needs.generic")}</p> : null}
    </>}
    {phase === "reading" && !screen && <p className="needs-note"><Spinner />{t("needs.reading")}</p>}
    <div className="needs-foot">
      {/* Only ever the outcome of something done here, so each one is new: its line folds open under the
          answer, and keyed by what it says a second one fades in. */}
      <Fold open={note !== null} className="needs-fold">
        {said && <p key={said.text} className={`needs-note needs-outcome${said.warn ? " is-warn" : ""}`} role={said.warn ? "alert" : "status"}>{said.text}</p>}
      </Fold>
      <div className="needs-actions">
        {dialog && <Button className="btn btn-primary btn-small needs-send" disabled={choice === null || busy || !screen?.hash}
          onClick={() => void send()}>{phase === "sending" ? t("needs.sending") : t("needs.send")}</Button>}
        {onTerminal && <Button className={`btn btn-small needs-go${dialog ? "" : " btn-primary"}`} onClick={onTerminal}>
          <SquareTerminal size={15} aria-hidden="true" />{t("needs.go")}</Button>}
      </div>
    </div>
  </section>;
}
