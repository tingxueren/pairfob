package daemon

import (
	"sync"
	"time"
)

type rpcMeasurement struct {
	method    string
	transport string
	started   time.Time
	queued    time.Duration
}

type rpcDiagnostics struct {
	mu         sync.Mutex
	inFlight   map[string]rpcMeasurement
	lastMethod string
	lastCode   string
	lastGuard  string
	lastEvent  time.Time
}

func (engine *Engine) startRPCDiagnostic(session *sess, request rpcRequest) {
	if engine.Audit == nil {
		return
	}
	switch request.op {
	case "GetConfig", "Snapshot", "PaneRead", "History", "AgentInspect", "AgentTrace", "AgentTraceSummary", "AgentTraceModelSummary", "AgentTraceDetail",
		"SendText", "SendKeys", "PromptAgent", "TerminalOpen", "TerminalScroll", "TerminalInput", "TerminalResize", "TerminalClose",
		"WorkspaceUploadBegin", "WorkspaceUploadWrite", "WorkspaceUploadStatus", "WorkspaceUploadCommit", "WorkspaceUploadCancel",
		"WorkspaceUploadBeginV2", "WorkspaceUploadWriteV2", "WorkspaceUploadStatusV2", "WorkspaceUploadCommitV2", "WorkspaceUploadCancelV2":
	default:
		return
	}
	started := time.Now()
	measurement := rpcMeasurement{method: request.op, started: started}
	if !request.receivedAt.IsZero() && request.receivedAt.Before(started) {
		measurement.queued = started.Sub(request.receivedAt)
	}
	engine.mu.Lock()
	measurement.transport = session.transport
	engine.mu.Unlock()
	evidence := &session.rpcEvidence
	evidence.mu.Lock()
	defer evidence.mu.Unlock()
	if evidence.inFlight == nil {
		evidence.inFlight = make(map[string]rpcMeasurement)
	}
	if _, duplicate := evidence.inFlight[request.id]; duplicate {
		delete(evidence.inFlight, request.id)
		return
	}
	if len(evidence.inFlight) < 64 {
		evidence.inFlight[request.id] = measurement
	}
}

func (measurement rpcMeasurement) addTiming(fields map[string]any, now time.Time) {
	fields["rpc"] = measurement.method
	fields["transport"] = measurement.transport
	fields["queue_ms"] = measurement.queued.Milliseconds()
	fields["elapsed_ms"] = (now.Sub(measurement.started) + measurement.queued).Milliseconds()
}

func (engine *Engine) auditAction(session *sess, id, event string, fields map[string]any) {
	if engine.Audit == nil {
		return
	}
	evidence := &session.rpcEvidence
	evidence.mu.Lock()
	measurement, found := evidence.inFlight[id]
	evidence.mu.Unlock()
	if found {
		measurement.addTiming(fields, time.Now())
	}
	engine.audit(event, fields)
}

func (engine *Engine) finishRPCDiagnostic(session *sess, id, code, message string) {
	if engine.Audit == nil {
		return
	}
	now := time.Now()
	evidence := &session.rpcEvidence
	evidence.mu.Lock()
	measurement, found := evidence.inFlight[id]
	delete(evidence.inFlight, id)
	if !found || (code == "" && now.Sub(measurement.started)+measurement.queued < time.Second) {
		evidence.mu.Unlock()
		return
	}
	guard := ""
	if measurement.method == "SendKeys" && code == "stale_prompt" {
		switch message {
		case "expected prompt is no longer visible":
			guard = "prompt_missing"
		case "signature mismatch":
			guard = "screen_changed"
		case "expected_prompt is required":
			guard = "guard_missing"
		}
	}
	switch code {
	case "", "unsupported", "unknown_op", "stale_prompt", "unknown_outcome", "partial_failure", "reply_not_sent",
		"invalid_argument", "invalid_key", "too_large", "forbidden", "rate_limited", "backpressure", "conflict",
		"pane_not_found", "agent_not_found", "workspace_not_found", "transcript_unavailable", "internal", "herdr_offline", "timeout":
	default:
		code = "other"
	}
	if evidence.lastMethod == measurement.method && evidence.lastCode == code && evidence.lastGuard == guard && now.Sub(evidence.lastEvent) < time.Second {
		evidence.mu.Unlock()
		return
	}
	evidence.lastMethod, evidence.lastCode, evidence.lastGuard, evidence.lastEvent = measurement.method, code, guard, now
	evidence.mu.Unlock()
	fields := make(map[string]any)
	measurement.addTiming(fields, now)
	event := "rpc_slow"
	if code != "" {
		event = "rpc_failed"
		fields["code"] = code
	}
	if guard != "" {
		fields["guard"] = guard
	}
	engine.audit(event, fields)
}
