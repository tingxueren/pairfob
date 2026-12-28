package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"pairfob/internal/state"
)

func dormTestEnvironment(t *testing.T) {
	t.Helper()
	for _, key := range []string{"PAIRFOB_RUNTIME", "PAIRFOB_ORIGIN", "PAIRFOB_MONITOR_REMOTE", "PAIRFOB_AUTO_UPDATE", "PAIRFOB_PROTOCOL", "PAIRFOB_JOIN_TOKEN", "PAIRFOB_JOIN_GRANT", "PAIRFOB_RELAY_WS"} {
		t.Setenv(key, "")
	}
	configureDorm()
}

func TestDormChannelDefaultsAndDownloadIsolation(t *testing.T) {
	dormTestEnvironment(t)
	if os.Getenv("PAIRFOB_RUNTIME") != "core" || os.Getenv("PAIRFOB_ORIGIN") != dormOrigin || os.Getenv("PAIRFOB_AUTO_UPDATE") != "0" || os.Getenv("PAIRFOB_MONITOR_REMOTE") != "0" {
		t.Fatal("wrong team defaults")
	}
	previous := dormRelease
	dormRelease = "test-release"
	t.Cleanup(func() { dormRelease = previous })
	for _, args := range [][]string{{"update"}, {"machine", "link", "other", "--install"}, {"machines", "link", "other"}} {
		if err := runCommand(args, ""); err == nil || !strings.Contains(err.Error(), "Dorm") {
			t.Fatal("did not block an upstream download path")
		}
	}
	if err := runCommand([]string{"dorm-install", "wrong-release"}, ""); err == nil || !strings.Contains(err.Error(), "mismatch") {
		t.Fatal("accepted wrong release")
	}
}

func TestDormRelayPreflight(t *testing.T) {
	dormTestEnvironment(t)
	store, err := state.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if enroll, err := checkDormRelay(store); err != nil || !enroll {
		t.Fatal("new installation did not select enrollment")
	}
	identifier := "d_" + strings.Repeat("a", 20)
	credential := "rt_" + strings.Repeat("b", 32)
	for _, host := range []string{"pairfob.tingxueren.com", "pairfob.com", "pairfob.tingxueren.com.example.org"} {
		relay := state.Relay{Protocol: 2, URL: "wss://" + host + "/v2/ws?role=daemon&daemon_id=" + identifier, ReconnectToken: credential}
		if err := store.SaveRelay(relay); err != nil {
			t.Fatal(err)
		}
		enroll, err := checkDormRelay(store)
		if enroll || (err == nil) != (host == "pairfob.tingxueren.com") {
			t.Fatalf("unexpected relay decision for %s", host)
		}
		if after, err := store.LoadRelay(); err != nil || after != relay {
			t.Fatal("preflight mutated enrollment")
		}
	}
	if err := store.SaveRelay(state.Relay{}); err != nil {
		t.Fatal(err)
	}
	if err := store.SavePendingEnroll(state.PendingEnroll{DaemonID: identifier, ReconnectToken: credential, CreatedAt: 1, Origin: "https://example.org"}); err != nil {
		t.Fatal(err)
	}
	if _, err := checkDormRelay(store); err == nil {
		t.Fatal("overrode pending enrollment")
	}
}

func TestDormCronPreservesOtherJobs(t *testing.T) {
	original := "# pairfob notes\nMAILTO=\n30 * * * * echo 'keep me'\n"
	table, err := dormCrontab(original, true)
	if err != nil || table != original+dormCronLine+"\n" {
		t.Fatal("unexpected cron install")
	}
	again, err := dormCrontab(table, true)
	if err != nil || again != table {
		t.Fatal("cron install was not idempotent")
	}
	if clean, err := dormCrontab(table, false); err != nil || clean != original {
		t.Fatal("uninstall changed unrelated jobs")
	}
	if _, err := dormCrontab(original+"* * * * * pairfob-cron ensure\n", true); err == nil {
		t.Fatal("accepted another supervisor")
	}
}

func TestDormCronRecordAndPause(t *testing.T) {
	dormTestEnvironment(t)
	t.Setenv("PAIRFOB_HC", "/opt/tools/hc")
	t.Setenv("UNRELATED_SECRET", "not-a-service-setting")
	layout := serviceLayout{StateDir: t.TempDir()}
	layout.UnitPath = filepath.Join(layout.StateDir, "pairfob.service")
	record := dormInstallation{Release: "fixture", Hash: strings.Repeat("a", 64), Manager: "cron", Env: serviceRuntimeEnvironment(), Paused: true}
	if err := record.save(layout); err != nil {
		t.Fatal(err)
	}
	loaded, err := readDormInstallation(layout)
	if err != nil || !loaded.Paused || !slices.Contains(loaded.Env, [2]string{"PAIRFOB_HC", "/opt/tools/hc"}) {
		t.Fatal("missing cron settings")
	}
	for _, setting := range loaded.Env {
		if setting[0] == "UNRELATED_SECRET" {
			t.Fatal("saved unrelated environment")
		}
	}
	if err := controlDormCron(layout, "", loaded, "ensure"); err != nil {
		t.Fatal("paused service should not attempt startup")
	}
	if err := os.WriteFile(layout.UnitPath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := controlDormCron(layout, "", loaded, "ensure"); err == nil {
		t.Fatal("cron ignored conflicting native unit")
	}
}

func TestDormUpgradeRetainsExplicitLockdown(t *testing.T) {
	t.Setenv("PAIRFOB_ALLOWED_ROOTS", "")
	os.Unsetenv("PAIRFOB_ALLOWED_ROOTS")
	t.Setenv("PAIRFOB_P2P", "0")
	record := dormInstallation{Release: "previous", Manager: "cron", Env: [][2]string{
		{"PAIRFOB_ALLOWED_ROOTS", ""}, {"PAIRFOB_P2P", "1"},
	}}
	if err := retainDormSettings(serviceLayout{}, record); err != nil {
		t.Fatal(err)
	}
	if allowed, exists := os.LookupEnv("PAIRFOB_ALLOWED_ROOTS"); !exists || allowed != "" || os.Getenv("PAIRFOB_P2P") != "0" {
		t.Fatal("lost explicit access restrictions on upgrade")
	}
}
