package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"pairfob/internal/admin"
)

type dormReplacement struct {
	path, dir, oldHash, newHash string
	installed                   bool
}

func dormFileHash(path string) (string, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("refusing to replace non-regular file %s", path)
	}
	return executableHash(path)
}

func stageDormFile(path string, data []byte, mode os.FileMode) (*dormReplacement, error) {
	oldHash, err := dormFileHash(path)
	if err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(filepath.Dir(path), ".pairfob-stage-*")
	if err != nil {
		return nil, err
	}
	file := &dormReplacement{path: path, dir: dir, oldHash: oldHash, newHash: sha256Hex(data)}
	if oldHash != "" {
		err = os.Link(path, filepath.Join(dir, "old"))
	}
	staged := filepath.Join(dir, "new")
	if err == nil {
		err = writeUpdateJournal(staged, data)
	}
	if err == nil {
		err = os.Chmod(staged, mode)
	}
	if err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	return file, nil
}

func (file *dormReplacement) install() error {
	if hash, err := dormFileHash(file.path); err != nil || hash != file.oldHash {
		return fmt.Errorf("安装期间文件变化或无法读取，拒绝覆盖 %s", file.path)
	}
	if err := os.Rename(filepath.Join(file.dir, "new"), file.path); err != nil {
		return err
	}
	file.installed = true
	return nil
}

func (file *dormReplacement) restore() error {
	if file == nil || !file.installed {
		return nil
	}
	if hash, err := dormFileHash(file.path); err != nil || hash != file.newHash {
		return fmt.Errorf("文件被外部修改，拒绝覆盖 %s", file.path)
	}
	if file.oldHash == "" {
		return os.Remove(file.path)
	}
	backup := filepath.Join(file.dir, "old")
	if hash, err := dormFileHash(backup); err != nil || hash != file.oldHash {
		return fmt.Errorf("备份校验失败 %s", backup)
	}
	return os.Rename(backup, file.path)
}

type dormSwitch struct {
	layout       serviceLayout
	sock         string
	previous     dormInstallation
	oldVersion   string
	binary, unit *dormReplacement
	started      bool
	addedCron    bool
}

func switchDormRelease(layout serviceLayout, sock string, previous, next dormInstallation, payload []byte, oldHash string, check func([]string, string) error) error {
	change := dormSwitch{layout: layout, sock: sock, previous: previous}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	record, err := stageDormFile(dormRecord(layout), data, 0600)
	if err != nil {
		return err
	}
	defer os.RemoveAll(record.dir)
	keepBackups := false
	defer func() {
		for _, file := range []*dormReplacement{change.binary, change.unit} {
			if file != nil && !keepBackups {
				os.RemoveAll(file.dir)
			}
		}
	}()
	if oldHash != next.Hash {
		change.binary, err = stageDormFile(layout.ExecPath, payload, 0755)
		if err != nil {
			return err
		}
		if change.binary.oldHash != oldHash || change.binary.newHash != next.Hash {
			return errors.New("安装前二进制校验失败")
		}
	}
	if next.Manager != "cron" {
		body, err := serviceBodyPreservingPush(layout)
		if err != nil {
			return err
		}
		change.unit, err = stageDormFile(layout.UnitPath, body, 0600)
		if err != nil {
			return err
		}
		fmt.Print(runtimeSettingsNotice(layout, body))
	}
	if process, err := inspectLocalProcess(sock); err == nil {
		process.peer.Close()
		if oldHash == "" || process.info.SHA256 != oldHash || processBelongsTo(process.info, layout) != nil {
			return errors.New("运行中的 Pairfob 与原安装不符，拒绝替换")
		}
		change.oldVersion = process.info.Version
	} else if !errors.Is(err, admin.ErrNotRunning) {
		return err
	}
	if err := prepareServiceInstall(layout); err != nil {
		return err
	}
	err = change.activate(next, check)
	if err == nil {
		err = record.install()
	}
	if err == nil {
		return nil
	}
	if restoreErr := change.rollback(); restoreErr != nil {
		keepBackups = true
		return fmt.Errorf("安装失败 (%v)，自动恢复未完成，请检查 .pairfob-stage-* 备份：%w", err, restoreErr)
	}
	return fmt.Errorf("安装失败，已恢复安装前状态：%v", err)
}

func (change *dormSwitch) activate(next dormInstallation, check func([]string, string) error) error {
	if change.binary != nil {
		if err := change.binary.install(); err != nil {
			return err
		}
	}
	if next.Paused {
		return nil
	}
	if change.unit != nil {
		if err := change.unit.install(); err != nil {
			return err
		}
	}
	change.started = true
	if err := change.start(next, version); err != nil {
		return err
	}
	if err := check(nil, change.sock); err != nil {
		return err
	}
	if next.Manager == "cron" {
		table, err := readDormCrontab()
		if err != nil {
			return err
		}
		clean, err := dormCrontab(table, false)
		if err != nil {
			return err
		}
		if clean == table {
			if err := setDormCron(true); err != nil {
				return err
			}
			change.addedCron = true
		}
	}
	return nil
}

func (change *dormSwitch) start(record dormInstallation, build string) error {
	if record.Manager == "cron" {
		return startDormCron(change.layout, change.sock, record)
	}
	hash, err := dormFileHash(change.layout.ExecPath)
	if err != nil || hash == "" || hash != record.Hash {
		return errors.New("启动前二进制校验失败")
	}
	if err := applyService(change.layout, "install"); err != nil {
		return err
	}
	return waitForService(change.layout, change.sock, record.Hash, build)
}

func (change *dormSwitch) rollback() error {
	var cronErr error
	if change.addedCron {
		cronErr = setDormCron(false)
	}
	if change.started {
		if err := prepareServiceInstall(change.layout); err != nil {
			return errors.Join(cronErr, err)
		}
	}
	var unitErr error
	if change.unit != nil && change.unit.installed && change.unit.oldHash == "" && change.layout.GOOS == "linux" {
		unitErr = applyService(change.layout, "uninstall")
	}
	if err := errors.Join(change.binary.restore(), change.unit.restore()); err != nil {
		return errors.Join(cronErr, unitErr, err)
	}
	if change.oldVersion != "" && !change.previous.Paused {
		return errors.Join(cronErr, unitErr, change.start(change.previous, change.oldVersion))
	}
	if change.unit != nil && change.unit.installed && change.layout.GOOS == "linux" {
		_, err := runServiceCommand([]string{"systemctl", "--user", "daemon-reload"})
		return errors.Join(unitErr, err)
	}
	return cronErr
}
