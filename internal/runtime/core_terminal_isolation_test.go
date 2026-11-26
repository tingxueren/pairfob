package runtime

import (
	"context"
	"sync"
	"testing"
	"time"
)

// A bounded status-decoration read shares the runtime RPC connection. Its
// cancellation must not detach a full terminal that is still being viewed.
func TestCoreTerminalSurvivesReadTimeout(t *testing.T) {
	readStarted, releaseRead := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(releaseRead) }) }
	t.Cleanup(release)
	core := NewCore("")
	core.dial = func(context.Context) (coreTransport, coreHello, error) {
		conn, _, err := startCoreScript(t, coreScriptHello(), func(req coreScriptRequest) coreScriptReply {
			switch req.method {
			case "terminal.attach":
				return coreScriptReply{result: map[string]any{"channel": 7, "terminal": map[string]any{"address": "t3", "state": "live", "cols": 80, "rows": 24}}, push: []coreScriptPush{{channel: 7, data: []byte("initial screen")}}}
			case "terminal.read":
				close(readStarted)
				<-releaseRead
				return coreScriptReply{result: map[string]any{"text": "", "complete": true, "how": "screen"}}
			default:
				return coreScriptReply{result: map[string]any{"ok": true}, push: []coreScriptPush{{channel: 7, data: []byte("still live")}}}
			}
		})
		if err != nil {
			return nil, coreHello{}, err
		}
		return conn, conn.Hello(), nil
	}
	t.Cleanup(func() { _ = core.Close() })
	// Warm the shared connection before opening the viewer, as the daemon does.
	if _, _, err := core.connection(context.Background()); err != nil {
		t.Fatal(err)
	}
	viewer, err := core.OpenTerminal(context.Background(), TerminalOpen{PaneID: "t3", Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	defer viewer.Close()
	first := nextCoreTerminalEvent(t, viewer)
	if first.Frame == nil || string(first.Frame.Data) != "initial screen" {
		t.Fatalf("first=%+v", first)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	readDone := make(chan error, 1)
	go func() {
		_, err := core.Observe(ctx, DefaultSession(), PaneReadQuery{PaneID: "t3", Source: SourceRecent, Format: FormatText, Lines: 40})
		readDone <- err
	}()
	select {
	case <-readStarted:
	case <-time.After(3 * time.Second):
		t.Fatal("background read never reached core")
	}
	cancel()
	select {
	case err := <-readDone:
		if fault, ok := AsFault(err); !ok || fault.Code != CodeTimeout {
			t.Fatalf("read fault=%v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("cancelled read stayed blocked")
	}
	release()
	if err := viewer.Input([]byte("still typing")); err != nil {
		t.Fatalf("background read cancellation detached terminal input: %v", err)
	}
	if err := viewer.Resize(TerminalResize{Cols: 100, Rows: 30}); err != nil {
		t.Fatalf("background read cancellation detached terminal resize: %v", err)
	}
	raw := viewer.(*coreTerminalController).conn.(*coreConn)
	if err := raw.Call(context.Background(), "terminal.get", nil, nil); err != nil {
		t.Fatalf("viewer connection closed: %v", err)
	}
	event := nextCoreTerminalEvent(t, viewer)
	if event.Frame == nil || string(event.Frame.Data) != "still live" {
		t.Fatalf("background read cancellation detached terminal output: %+v", event)
	}
}

func TestCoreTerminalCloseKeepsControlConnection(t *testing.T) {
	control, terminal := newFakeCoreTransport(), newFakeCoreTransport()
	core := NewCore("")
	calls := 0
	core.dial = func(context.Context) (coreTransport, coreHello, error) {
		calls++
		if calls == 1 {
			return control, control.Hello(), nil
		}
		return terminal, terminal.Hello(), nil
	}
	t.Cleanup(func() { _ = core.Close() })
	if _, err := core.Describe(context.Background(), DefaultSession()); err != nil {
		t.Fatal(err)
	}
	viewer, err := core.OpenTerminal(context.Background(), TerminalOpen{PaneID: "t3", Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	if err := viewer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := viewer.Close(); err != nil {
		t.Fatal(err)
	}
	if terminal.closeCount() != 1 {
		t.Fatalf("viewer connection closed %d times", terminal.closeCount())
	}
	if control.closeCount() != 0 {
		t.Fatal("viewer close also closed the control connection")
	}
	if _, err := core.Describe(context.Background(), DefaultSession()); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("closing viewer forced control reconnect: dials=%d", calls)
	}
}

func TestCoreCloseClosesTerminalStreams(t *testing.T) {
	fake := newFakeCoreTransport()
	core := newTestCore(t, fake)
	viewer, _, _ := openCoreTerminal(t, core, fake, TerminalOpen{PaneID: "t3", Cols: 80, Rows: 24})
	if err := core.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-viewer.Events():
	case <-time.After(3 * time.Second):
		t.Fatal("terminal outlived Core.Close")
	}
	if err := viewer.Input([]byte("x")); err == nil {
		t.Fatal("terminal accepted input after Core.Close")
	}
	if fake.closeCount() != 1 {
		t.Fatalf("terminal connection closed %d times", fake.closeCount())
	}
	if _, err := core.OpenTerminal(context.Background(), TerminalOpen{PaneID: "t3", Cols: 80, Rows: 24}); err == nil {
		t.Fatal("closed core accepted terminal")
	}
}

func TestCoreTerminalRemoteCloseReleasesConnection(t *testing.T) {
	fake := newFakeCoreTransport()
	core := newTestCore(t, fake)
	viewer, channel, _ := openCoreTerminal(t, core, fake, TerminalOpen{PaneID: "t3", Cols: 80, Rows: 24})
	fake.closeOutput(channel)
	if event := nextCoreTerminalEvent(t, viewer); event.Closed == nil {
		t.Fatalf("event=%+v", event)
	}
	if _, ok := <-viewer.Events(); ok {
		t.Fatal("terminal events stayed open")
	}
	if fake.closeCount() != 1 {
		t.Fatalf("closed terminal kept connection: closes=%d", fake.closeCount())
	}
	if err := viewer.Input([]byte("x")); err == nil {
		t.Fatal("closed terminal accepted input")
	}
}

func TestCoreTerminalOpenFailureReleasesConnection(t *testing.T) {
	for _, reason := range []string{"unsupported", "cancelled"} {
		t.Run(reason, func(t *testing.T) {
			fake := newFakeCoreTransport()
			core := newTestCore(t, fake)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if reason == "unsupported" {
				delete(fake.hello.Methods, "terminal.attach")
			} else {
				cancel()
			}
			if _, err := core.OpenTerminal(ctx, TerminalOpen{PaneID: "t3", Cols: 80, Rows: 24}); err == nil {
				t.Fatal("invalid open succeeded")
			}
			if fake.closeCount() != 1 {
				t.Fatalf("failed open leaked connection: closes=%d", fake.closeCount())
			}
		})
	}
}

// An attach may finish after Core.Close; it must be rejected and release its
// dedicated connection rather than register a viewer on a closed runtime.
func TestCoreTerminalCloseDuringOpen(t *testing.T) {
	attached, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(unblock)
	fake := &blockedTerminalAttach{fakeCoreTransport: newFakeCoreTransport(), attached: attached, release: release}
	core := newTestCore(t, fake)
	opened := make(chan error, 1)
	go func() {
		viewer, err := core.OpenTerminal(context.Background(), TerminalOpen{PaneID: "t3", Cols: 80, Rows: 24})
		if viewer != nil {
			_ = viewer.Close()
		}
		opened <- err
	}()
	select {
	case <-attached:
	case <-time.After(3 * time.Second):
		t.Fatal("attach never started")
	}
	if err := core.Close(); err != nil {
		t.Fatal(err)
	}
	unblock()
	select {
	case err := <-opened:
		if fault, ok := AsFault(err); !ok || fault.Code != CodeOffline {
			t.Fatalf("open after close fault=%v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("attach stayed blocked after close")
	}
	if fake.closeCount() != 1 {
		t.Fatalf("late attach leaked connection: closes=%d", fake.closeCount())
	}
}

type blockedTerminalAttach struct {
	*fakeCoreTransport
	attached chan struct{}
	release  <-chan struct{}
}

func (f *blockedTerminalAttach) OpenOutput(ctx context.Context, terminal string, cols, rows int) (uint32, <-chan coreStreamItem, error) {
	close(f.attached)
	<-f.release
	return f.fakeCoreTransport.OpenOutput(ctx, terminal, cols, rows)
}
