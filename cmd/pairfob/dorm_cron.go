package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"syscall"
	"time"

	"pairfob/internal/admin"
)

const dormCronLine = `* * * * * "$HOME/.local/bin/pairfob" service ensure >/dev/null 2>&1 # pairfob-dorm`

func readDormCrontab() (string, error) {
	command := exec.Command("crontab", "-l")
	command.Env = append(os.Environ(), "LC_ALL=C")
	var diagnostic bytes.Buffer
	command.Stderr = &diagnostic
	data, err := command.Output()
	if err != nil {
		if command.ProcessState != nil && command.ProcessState.ExitCode() == 1 && strings.HasPrefix(diagnostic.String(), "no crontab for ") {
			return "", nil
		}
		return "", fmt.Errorf("无法读取用户 crontab，未修改：%w", err)
	}
	return string(data), nil
}

func dormCrontab(table string, enable bool) (string, error) {
	var result strings.Builder
	for _, line := range strings.SplitAfter(table, "\n") {
		text := strings.TrimSpace(line)
		if text == dormCronLine {
			continue
		}
		if !strings.HasPrefix(text, "#") && strings.Contains(text, "pairfob") {
			return "", errors.New("已有其他 Pairfob cron 任务，拒绝重复安装")
		}
		result.WriteString(line)
	}
	if enable {
		if result.Len() > 0 && !strings.HasSuffix(result.String(), "\n") {
			result.WriteByte('\n')
		}
		result.WriteString(dormCronLine + "\n")
	}
	return result.String(), nil
}

func checkDormCron(layout serviceLayout) error {
	if _, err := os.Lstat(layout.UnitPath); !errors.Is(err, os.ErrNotExist) {
		return errors.New("已有 systemd 服务，拒绝同时安装 cron")
	}
	if exec.Command("pgrep", "-x", "cron|crond").Run() != nil {
		return errors.New("未检测到可用的 systemd --user 或 cron，请先检查容器的 cron 和 pgrep")
	}
	table, err := readDormCrontab()
	if err != nil {
		return err
	}
	_, err = dormCrontab(table, true)
	return err
}

func setDormCron(enable bool) error {
	table, err := readDormCrontab()
	if err != nil {
		return err
	}
	updated, err := dormCrontab(table, enable)
	if err != nil || updated == table {
		return err
	}
	command := exec.Command("crontab", "-")
	command.Stdin = strings.NewReader(updated)
	if err := command.Run(); err != nil {
		return fmt.Errorf("写入用户 crontab 失败：%w", err)
	}
	return nil
}

func controlDormCron(layout serviceLayout, sock string, record dormInstallation, action string) error {
	if _, err := os.Lstat(layout.UnitPath); !errors.Is(err, os.ErrNotExist) {
		return errors.New("检测到 systemd 服务，请先处理重复的守护配置")
	}
	switch action {
	case "stop", "uninstall", "restart":
		record.Paused = true
		if err := record.save(layout); err != nil {
			return err
		}
		if err := prepareServiceInstall(layout); err != nil {
			return err
		}
		if action == "uninstall" {
			return setDormCron(false)
		}
		if action == "stop" {
			return nil
		}
	case "ensure":
		if record.Paused {
			return nil
		}
	case "status":
		fmt.Printf("cron: paused=%t running=%t\n", record.Paused, daemonIsLive(sock))
		return nil
	case "start", "install":
	default:
		return errors.New("usage: pairfob service start|stop|restart|status|install|uninstall")
	}
	if action != "ensure" {
		if err := setDormCron(true); err != nil {
			return err
		}
		record.Paused = false
		if err := record.save(layout); err != nil {
			return err
		}
	}
	return startDormCron(layout, sock, record)
}

func startDormCron(layout serviceLayout, sock string, record dormInstallation) error {
	if process, err := inspectLocalProcess(sock); err == nil {
		defer process.peer.Close()
		if process.info.SHA256 != record.Hash {
			return errors.New("cron daemon does not match installed release")
		}
		return processBelongsTo(process.info, layout)
	} else if !errors.Is(err, admin.ErrNotRunning) {
		return err
	}
	if hash, err := dormFileHash(layout.ExecPath); err != nil || hash == "" || hash != record.Hash {
		return errors.New("启动前二进制校验失败")
	}
	command := exec.Command(layout.ExecPath, "run")
	command.Dir = layout.Home
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	command.Env = []string{"HOME=" + layout.Home, "PATH=" + userServicePATH(layout.Home)}
	for _, setting := range record.Env {
		if !slices.Contains(servicePersistedKeys, setting[0]) {
			return errors.New("unexpected cron runtime setting")
		}
		command.Env = append(command.Env, setting[0]+"="+setting[1])
	}
	if err := command.Start(); err != nil {
		return err
	}
	exited := make(chan error, 1)
	go func() { exited <- command.Wait() }()
	deadline := time.Now().Add(serviceReadyTimeout)
	for time.Now().Before(deadline) {
		process, err := inspectLocalProcess(sock)
		if err == nil {
			process.peer.Close()
			if process.info.PID != command.Process.Pid || process.info.SHA256 != record.Hash || processBelongsTo(process.info, layout) != nil {
				_ = command.Process.Kill()
				<-exited
				return errors.New("cron daemon identity mismatch")
			}
			return nil
		}
		select {
		case err := <-exited:
			return fmt.Errorf("Pairfob 启动时退出 (%v)，请检查 %s", err, layout.LogPath)
		case <-time.After(250 * time.Millisecond):
		}
	}
	_ = command.Process.Kill()
	<-exited
	return fmt.Errorf("Pairfob 启动超时，请检查 %s", layout.LogPath)
}
