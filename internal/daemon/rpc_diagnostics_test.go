package daemon

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"pairfob/internal/audit"
	"pairfob/internal/runtime"
)

func diagnosticAudit(t *testing.T, engine *Engine) func() []map[string]any {
	t.Helper()
	path := filepath.Join(t.TempDir(), "audit.log")
	logger, err := audit.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	engine.Audit = logger
	t.Cleanup(func() { logger.Close() })
	return func() []map[string]any {
		t.Helper()
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), "private") {
			t.Fatal("audit contains private test data")
		}
		var rows []map[string]any
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			if line == "" {
				continue
			}
			var row map[string]any
			if err := json.Unmarshal([]byte(line), &row); err != nil {
				t.Fatal(err)
			}
			rows = append(rows, row)
		}
		return rows
	}
}

func TestRPCDiagnosticGuardAndTiming(t *testing.T) {
	engine, session, _, read := pingSession(t, runtime.NewFake())
	rows := diagnosticAudit(t, engine)
	for _, request := range []rpcRequest{
		{id: "private-text", op: "SendText", params: json.RawMessage(`{"operation_id":"op_private_request_001","pane_id":"w0:p1","text":"private-text","submit":false}`)},
		{id: "private-guard", op: "SendKeys", params: json.RawMessage(`{"pane_id":"w0:p1","keys":["enter"],"intent":"submit","expected_prompt":"private-missing"}`)},
		{id: "private-key", op: "SendKeys", params: json.RawMessage(`{"pane_id":"w0:p1","keys":["private-key"],"intent":"pad"}`)},
		{id: "private-read", op: "PaneRead", params: json.RawMessage(`{"pane_id":"w0:p1"}`), receivedAt: time.Now().Add(-2 * time.Second)},
	} {
		engine.dispatchQueued(session, request)
		if reply := read(); reply["id"] != request.id {
			t.Fatalf("missing reply for %s", request.op)
		}
	}
	records := rows()
	if len(records) != 4 || records[0]["op"] != "send_text" || records[0]["rpc"] != "SendText" || records[0]["elapsed_ms"] == nil {
		t.Fatalf("unexpected audit: %v", records)
	}
	if records[1]["op"] != "rpc_failed" || records[1]["guard"] != "prompt_missing" || records[1]["code"] != "stale_prompt" || records[2]["code"] != "invalid_key" {
		t.Fatalf("guard diagnostics: %v", records)
	}
	if records[3]["op"] != "rpc_slow" || records[3]["transport"] != "relay" || records[3]["queue_ms"].(float64) < 2000 || len(session.rpcEvidence.inFlight) != 0 {
		t.Fatalf("slow read: %v", records[3])
	}
}

func TestRPCDiagnosticOutOfOrderAndPrivacy(t *testing.T) {
	engine, session, _, _ := pingSession(t, runtime.NewFake())
	rows := diagnosticAudit(t, engine)
	for _, method := range []string{"WorkspaceUploadCommitV2", "TerminalScroll", "private-method"} {
		engine.startRPCDiagnostic(session, rpcRequest{id: method, op: method})
	}
	engine.finishRPCDiagnostic(session, "private-method", "private-error", "private-message")
	engine.finishRPCDiagnostic(session, "TerminalScroll", "unsupported", "private-message")
	engine.startRPCDiagnostic(session, rpcRequest{id: "private-id", op: "TerminalScroll"})
	engine.finishRPCDiagnostic(session, "private-id", "unsupported", "private-message")
	engine.finishRPCDiagnostic(session, "WorkspaceUploadCommitV2", "private-error", "private-message")
	engine.startRPCDiagnostic(session, rpcRequest{id: "guard", op: "SendKeys"})
	engine.finishRPCDiagnostic(session, "guard", "stale_prompt", "signature mismatch")
	records := rows()
	if len(records) != 3 || records[0]["code"] != "unsupported" || records[0]["rpc"] != "TerminalScroll" ||
		records[1]["code"] != "other" || records[1]["rpc"] != "WorkspaceUploadCommitV2" || records[2]["guard"] != "screen_changed" {
		t.Fatalf("unexpected evidence: %v", records)
	}
}
