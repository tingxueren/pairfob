package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDormNativeUpgradeRollback(t *testing.T) {
	for _, manager := range []string{"systemd", "launchd"} {
		for _, failure := range []string{"startup", "doctor", "record"} {
			t.Run(manager+"/"+failure, func(t *testing.T) {
				testDormNativeFailure(t, manager, failure)
			})
		}
	}
}

func testDormNativeFailure(t *testing.T, manager, failure string) {
	layout, sock := lifecycleFixture(t)
	layout.GOOS = "linux"
	if manager == "launchd" {
		layout.GOOS = "darwin"
	}
	image, err := os.ReadFile(layout.ExecPath)
	if err != nil {
		t.Fatal(err)
	}
	layout.ExecPath = filepath.Join(layout.Home, "bin", "pairfob")
	if err := os.Mkdir(filepath.Dir(layout.ExecPath), 0700); err != nil {
		t.Fatal(err)
	}
	if err := replaceExecutable(layout.ExecPath, image); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PAIRFOB_P2P", "0")
	unit := unitBody(layout)
	if err := os.WriteFile(layout.UnitPath, []byte(unit), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PAIRFOB_P2P", "1")
	old := dormInstallation{Release: "old", Manager: manager, Hash: sha256Hex(image)}
	if err := old.save(layout); err != nil {
		t.Fatal(err)
	}
	managed := startLifecycleExecutable(t, layout.ExecPath, layout.StateDir, sock, "old", false)
	starts := 0
	stubServiceRunner(t, func(args []string) ([]byte, error) {
		verb := args[1]
		if manager == "systemd" {
			verb = args[2]
		}
		switch verb {
		case "show", "print":
			if managed != nil {
				return fakeManagerOutput(layout, managed.cmd.Process.Pid), nil
			}
			if manager == "launchd" {
				return []byte("Could not find service"), errors.New("not loaded")
			}
			return fakeManagerOutput(layout, 0), nil
		case "stop", "bootout":
			if managed != nil {
				managed.cmd.Process.Kill()
				<-managed.done
				managed = nil
			}
		case "bootstrap", "enable":
			if manager == "launchd" && verb == "enable" {
				return nil, nil
			}
			starts++
			build := "old"
			if starts == 1 {
				if failure == "startup" {
					return nil, errors.New("injected service failure")
				}
				build = version
			}
			managed = startLifecycleExecutable(t, layout.ExecPath, layout.StateDir, sock, build, false)
		case "kickstart", "daemon-reload":
		default:
			t.Fatalf("unexpected service command %v", args)
		}
		return nil, nil
	})
	if failure == "startup" {
		image = []byte("broken candidate")
	}
	next := dormInstallation{Release: "next", Manager: manager, Hash: sha256Hex(image)}
	err = switchDormRelease(layout, sock, old, next, image, old.Hash, func([]string, string) error {
		if failure == "record" {
			staged, err := filepath.Glob(filepath.Join(layout.StateDir, ".pairfob-stage-*", "new"))
			if err != nil || len(staged) != 1 {
				t.Fatalf("expected a staged record: %v %v", staged, err)
			}
			if err := os.Remove(staged[0]); err != nil {
				t.Fatal(err)
			}
			return nil
		}
		return errDoctor
	})
	if err == nil || !strings.Contains(err.Error(), "已恢复") || starts != 2 || managed == nil {
		t.Fatalf("expected failed upgrade and old service restart: starts=%d err=%v", starts, err)
	}
	if hash, err := executableHash(layout.ExecPath); err != nil || hash != old.Hash {
		t.Fatal("original binary not restored")
	}
	if got, err := os.ReadFile(layout.UnitPath); err != nil || string(got) != unit {
		t.Fatal("original service settings not restored")
	}
	if got, err := readDormInstallation(layout); err != nil || got.Release != old.Release || got.Hash != old.Hash {
		t.Fatal("original receipt not preserved")
	}
}

func TestDormRollbackRefusesExternalChanges(t *testing.T) {
	for _, target := range []string{"backup", "destination"} {
		t.Run(target, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "pairfob")
			if err := os.WriteFile(path, []byte("previous"), 0700); err != nil {
				t.Fatal(err)
			}
			file, err := stageDormFile(path, []byte("next"), 0700)
			if err != nil {
				t.Fatal(err)
			}
			if err := file.install(); err != nil {
				t.Fatal(err)
			}
			changed, want := path, "external"
			if target == "backup" {
				changed, want = filepath.Join(file.dir, "old"), "next"
			}
			if err := os.WriteFile(changed, []byte("external"), 0700); err != nil {
				t.Fatal(err)
			}
			if file.restore() == nil {
				t.Fatal("accepted a changed file")
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != want {
				t.Fatal("replaced destination after failed check")
			}
		})
	}
}
