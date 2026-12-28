package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"pairfob/internal/state"
)

var dormRelease string

const dormOrigin = "https://pairfob.tingxueren.com"

type dormInstallation struct {
	Release string      `json:"release_id"`
	Hash    string      `json:"sha256"`
	Manager string      `json:"manager"`
	Env     [][2]string `json:"cron_env,omitempty"`
	Paused  bool        `json:"paused,omitempty"`
}

func configureDorm() {
	os.Setenv("PAIRFOB_RUNTIME", "core")
	os.Setenv("PAIRFOB_AUTO_UPDATE", "0")
	os.Setenv("PAIRFOB_MONITOR_REMOTE", "0")
	if os.Getenv("PAIRFOB_ORIGIN") == "" {
		os.Setenv("PAIRFOB_ORIGIN", dormOrigin)
	}
}

func dormRecord(layout serviceLayout) string {
	return filepath.Join(layout.StateDir, "dorm-install.json")
}

func readDormInstallation(layout serviceLayout) (dormInstallation, error) {
	var record dormInstallation
	data, err := os.ReadFile(dormRecord(layout))
	if errors.Is(err, os.ErrNotExist) {
		return record, nil
	}
	if err != nil {
		return record, err
	}
	if json.Unmarshal(data, &record) != nil || record.Release == "" || len(record.Hash) != 64 ||
		(record.Manager != "cron" && record.Manager != "systemd" && record.Manager != "launchd") {
		return dormInstallation{}, errors.New("invalid Dorm installation record")
	}
	return record, nil
}

func (record dormInstallation) save(layout serviceLayout) error {
	data, err := json.Marshal(record)
	if err != nil {
		return err
	}
	return writeUpdateJournal(dormRecord(layout), data)
}

func checkDormRelay(store *state.Store) (bool, error) {
	relay, err := store.LoadRelay()
	if err != nil {
		return false, err
	}
	env := muxEnvFromProcess(relay)
	if pending, ok, err := store.LoadPendingEnroll(); err != nil {
		return false, err
	} else if ok && pending.Origin != dormOrigin {
		return false, errors.New("unfinished enrollment on another relay")
	}
	if pending, ok, err := store.LoadPendingRekey(); err != nil {
		return false, err
	} else if ok && pending.Origin != dormOrigin {
		return false, errors.New("unfinished relay rotation on another relay")
	}
	plan, err := inferMux(env)
	if err != nil || plan.Origin != dormOrigin || (relay.URL != "" && relay.ReconnectToken == "") {
		return false, errors.New("Relay 配置与 Dorm 版不一致，请检查原配置；未更换配对身份")
	}
	return plan.NeedEnroll, nil
}

func installDorm(args []string, sock string) error {
	if len(args) != 1 || args[0] != dormRelease {
		return errors.New("Dorm release ID mismatch")
	}
	for _, key := range []string{"PAIRFOB_STATE_DIR", "PAIRFOB_ADMIN_SOCK", "PAIRFOB_RELAY_WS", "PAIRFOB_DEV_FAKE_RUNTIME"} {
		if os.Getenv(key) != "" {
			return fmt.Errorf("Dorm 安装不支持自定义 %s", key)
		}
	}
	layout, err := currentServiceLayout()
	if err != nil {
		return err
	}
	candidate := layout.ExecPath
	layout.ExecPath = filepath.Join(layout.Home, ".local", "bin", "pairfob")
	return withServiceLock(layout, func() error {
		return installDormLocked(layout, candidate, sock)
	})
}

func installDormLocked(layout serviceLayout, candidate, sock string) error {
	store, err := state.Open(layout.StateDir)
	if err != nil {
		return err
	}
	needEnroll, err := checkDormRelay(store)
	if err != nil {
		return err
	}
	previous, err := readDormInstallation(layout)
	if err != nil {
		return err
	}
	if previous.Release != "" && needEnroll {
		return errors.New("已有 Dorm 安装的 Relay 身份缺失，请先检查本机状态")
	}
	if !needEnroll {
		if info, err := os.Lstat(filepath.Join(layout.StateDir, "daemon.json")); err != nil || !info.Mode().IsRegular() {
			return errors.New("已有注册缺少本机身份文件，拒绝重新生成身份")
		}
	}
	dest := layout.ExecPath
	if info, err := os.Lstat(dest); err == nil {
		if !info.Mode().IsRegular() || previous.Release == "" {
			return errors.New("已有非 Dorm 管理的 pairfob，请先确认迁移；原安装未替换")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if previous.Release == "" {
		if _, err := os.Lstat(layout.UnitPath); !errors.Is(err, os.ErrNotExist) || daemonIsLive(sock) {
			return errors.New("检测到已有的 Pairfob 服务，请先确认迁移")
		}
	}
	if _, err := os.Lstat(dest + ".update-pending"); !errors.Is(err, os.ErrNotExist) {
		return errors.New("cannot install over a pending update")
	}
	manager, err := dormManager(layout, previous.Manager)
	if err != nil {
		return err
	}
	if previous.Manager != "" && previous.Manager != manager {
		return errors.New("原服务管理器不可用，拒绝切换到另一种守护方式")
	}
	if err := retainDormSettings(layout, previous); err != nil {
		return err
	}
	selection, _, err := setupRuntimeSelection()
	if err != nil {
		return err
	}
	if err := setupCore(selection, false); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
		return err
	}
	payload, err := os.ReadFile(candidate)
	if err != nil {
		return err
	}
	oldHash, err := executableHash(dest)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if oldHash != "" && previous.Hash != oldHash {
		return errors.New("已安装的二进制与上次 Dorm 记录不一致，请先确认文件来源")
	}
	next := dormInstallation{Release: dormRelease, Manager: manager, Hash: sha256Hex(payload)}
	if manager == "cron" {
		next.Env = serviceRuntimeEnvironment()
		next.Paused = previous.Paused
	}
	unchanged := oldHash == next.Hash
	if unchanged && !needEnroll && previous.Release == dormRelease {
		if previous.Paused {
			fmt.Println("Pairfob 已暂停，运行 pairfob service start 恢复")
			return nil
		}
		if process, err := inspectLocalProcess(sock); err == nil {
			process.peer.Close()
			if process.info.SHA256 == oldHash && processBelongsTo(process.info, layout) == nil {
				if manager == "cron" {
					if err := setDormCron(true); err != nil {
						return err
					}
				}
				fmt.Println("已是当前版本：", dormRelease)
				return doctorCommand(nil, sock)
			}
		}
	}
	if needEnroll {
		if err := enrollCommand([]string{"--origin", dormOrigin}, sock); err != nil {
			return err
		}
	}
	if err := switchDormRelease(layout, sock, previous, next, payload, oldHash, doctorCommand); err != nil {
		return err
	}
	fmt.Printf("Pairfob %s (%s) 已安装：%s\n", dormRelease, manager, dest)
	if next.Paused {
		fmt.Println("保持暂停状态，运行 pairfob service start 恢复")
	}
	return nil
}

func retainDormSettings(layout serviceLayout, previous dormInstallation) error {
	if previous.Release == "" {
		return nil
	}
	settings := make(map[string]string)
	if previous.Manager == "cron" {
		for _, entry := range previous.Env {
			settings[entry[0]] = entry[1]
		}
	} else {
		body, err := readServiceUnit(layout.UnitPath)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		unit, err := readUnitRuntime(layout.GOOS, body)
		if err != nil {
			return err
		}
		settings = unit.env
	}
	for _, key := range []string{"PAIRFOB_ALLOWED_ROOTS", "PAIRFOB_PUSH", "PAIRFOB_P2P", "HC_SESSION", "HC_SOCKET"} {
		_, provided := os.LookupEnv(key)
		if value, exists := settings[key]; exists && !provided {
			if err := os.Setenv(key, value); err != nil {
				return err
			}
		}
	}
	return nil
}

func dormManager(layout serviceLayout, previous string) (string, error) {
	if layout.GOOS == "darwin" {
		return "launchd", nil
	}
	if previous == "cron" || exec.Command("systemctl", "--user", "show-environment").Run() != nil {
		return "cron", checkDormCron(layout)
	}
	if _, err := exec.LookPath("crontab"); err == nil {
		table, err := readDormCrontab()
		if err != nil {
			return "", err
		}
		clean, err := dormCrontab(table, false)
		if err != nil || clean != table {
			return "", errors.New("检测到 Pairfob cron 任务，拒绝同时安装 systemd 服务")
		}
	}
	return "systemd", nil
}

func dormService(action, sock string) error {
	layout, err := currentServiceLayout()
	if err != nil {
		return err
	}
	record, err := readDormInstallation(layout)
	if err != nil {
		return err
	}
	if record.Manager != "cron" {
		return serviceCommand([]string{action})
	}
	return withServiceLock(layout, func() error {
		current, err := readDormInstallation(layout)
		if err != nil {
			return err
		}
		installed, err := canonicalInstallTarget(filepath.Join(layout.Home, ".local", "bin", "pairfob"))
		if err != nil || current.Manager != "cron" || current.Release != dormRelease || layout.ExecPath != installed {
			return errors.New("Dorm installation changed; retry with the installed binary")
		}
		return controlDormCron(layout, sock, current, action)
	})
}
