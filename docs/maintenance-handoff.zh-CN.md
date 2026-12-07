# Pairfob 维护交接（2026-12-07）

这是当前维护状态快照，供后续接手本仓库的 Agent 或维护者阅读。先读根目录
[`AGENTS.md`](../AGENTS.md)、[`FORK_MAINTENANCE.zh-CN.md`](../FORK_MAINTENANCE.zh-CN.md)
和本机适用的全局规则；后续用户指令优先。本文属于个人 fork，不带入上游功能 PR。

## 当前代码与分支状态

- 开发、编译、测试：`dorm-dev:~/Work/Git/pairfob`；本机 `~/Work/Git/pairfob` 以同步和发起四节点采集为主。
- 维护分支为 `fork-maintenance`，跟踪 `fork`（`https://github.com/tingxueren/pairfob.git`），上游为 `origin`（`https://github.com/arronKler/pairfob.git`）。
- 已合入上游 `origin/main` 至 `b38322aa`（含 `v1.4.19`、PR #47/#48/#55/#56），并在其上发布自维护版本 `1.4.22`（daemon commit `e3b8b575`）。
- Push 仍须先取得用户确认：推送 `fork-maintenance` 会触发自有 Cloudflare Workers Builds 发布 `https://pairfob.tingxueren.com`。

## 四节点实际部署（2026-12-07）

以下为本轮安装完成时的现场核验结果，不替代持续监控。四台机器均运行自编译 `1.4.22`（Go `go1.26.11`、`CGO_ENABLED=0 -trimpath`）并统一启用 `PAIRFOB_MONITOR_REMOTE=0`，构建标识：

```text
tingxueren/e3b8b575f8ddad10b630a73642df8b0706890171@2026-12-07T15:14:13.000Z
```

| 节点（SSH 别名） | 已安装 / 运行版本 | 产物 | 回退备份目录名 | 服务管理与开关 |
| --- | --- | --- | --- | --- |
| 本机（验收名 `m3`） | `1.4.22 / 1.4.22` | Darwin arm64 | `20261207T1517Z-pre-1.4.22` | LaunchAgent（`PAIRFOB_MONITOR_REMOTE=0`） |
| `mini` | `1.4.22 / 1.4.22` | Darwin arm64 | `20261207T1518Z-pre-1.4.22` | LaunchAgent（`PAIRFOB_MONITOR_REMOTE=0`） |
| `dorm-dev` | `1.4.22 / 1.4.22` | Linux amd64 | `20261207T1514Z-pre-1.4.22` | `pairfob-cron`（`PAIRFOB_MONITOR_REMOTE=0`） |
| `nerd` | `1.4.22 / 1.4.22` | Linux amd64 | `20261207T1515Z-pre-1.4.22` | `systemd --user`（`PAIRFOB_MONITOR_REMOTE="0"`） |

```text
Linux amd64 SHA256:
6eab277e9e5ea3ab8c55124a874cb9feb1be69faa156ca9db39103e1d1e84e44

Darwin arm64 SHA256:
5e1d3c1cf3b166b7e77d3292ae3abe0a90d649022e9f6bcd9b17cea2638d0063
```

- 四机可执行文件均位于各自 `~/.local/bin/pairfob`，二进制与服务配置备份均位于各自 `~/.local/share/pairfob-fork-backups/<上表目录名>/`。
- 推广过程未重启任何节点的 `herdr-core` 或终端会话；配对身份、设备记录、relay 地址与原 `PAIRFOB_AUTO_UPDATE=0` / `PAIRFOB_RUNTIME=core` 配置均保持不变。
- **Mac 云壳与签名约定**：替换本机 `m3` 与 `mini` 的二进制前，须先告知用户配合处理云壳审核弹窗；历史 `1.4.20` 曾使用带 `com.pairfob.daemon` identifier 的 ad-hoc 签名，后续如需保持一致签名身份可按仓库现行签名脚本执行。

## 最近关键修复与增强脉络

1. **`1.4.20`（`b5adfc76`，2026-11-26）— 隔离完整终端与后台读超时**：
   - 修复后台 `promoteCodexChoice`（750ms 超时）拖垮共享 Core 连接、导致手机完整终端报 `Terminal closed: terminal core stream closed` 的问题（`internal/runtime/core.go`、`core_terminal.go`、`core_terminal_isolation_test.go`）。
2. **`1.4.21`（`8a280a93`，2026-12-07）— 根治桌面 Herdr 中 Codex 输入冻屏 0.8～1.9 秒**：
   - 完整调查见 [`docs/codex-typing-freeze-rca.zh-CN.md`](codex-typing-freeze-rca.zh-CN.md)。
   - 修复：将 `internal/daemon/agent_activity.go` 中 `promoteCodexChoice` 从 `SourceRecent, Lines: 40` 改为 `SourceVisible`（`herdr-core` 下传 `lines: 0`，`<1ms` 内存直读，永不触发 `stitch` 锁键盘与全屏重绘）。
   - **上游状态**：上游 `arronKler/pairfob` `main`（`b38322aa`）尚未修复此问题，后续可随时向其提上游 PR。
3. **`1.4.22`（`e3b8b575`，2026-12-07）— 新增 `PAIRFOB_MONITOR_REMOTE` 开关**：
   - 默认 `1`（保持上游与单机 Hub 兼容）；设为 `0` 时开启 `LocalOnlyMonitor`：跳过远端 `machine:<peer>` 终端的后台 `promoteCodexChoice` 读屏、2s 快轮询以及 `PushNeedsYou`/`PushDone` 推送（并自动撤回残留旧远端提醒），同时 **`Snapshot` 照常完整保留远端终端**，与前端“隐藏/按需显示远端会话”策略一致。
   - 已加入 `cmd/pairfob/service_runtime.go` 的 `serviceCopiedKeys`，`pairfob service install` 生成的 launchd/systemd 服务均会保留该开关。

## 本轮验收与私有证据（不入 Git）

- 完整门禁通过：Go 32 路 `-race`、`go vet`、`govulncheck`（`GOTOOLCHAIN=go1.26.11`，`No vulnerabilities found.`）、`scripts`、`web`（PWA + Worker + Herdr 插件）、`desktop`（Rust），且通过 Codex Astra（`dev01/group/gpt-6.2-astra`）复核。
- 构建产物与清单：`.dev/remote-monitor-switch-20261207/release.json`。
- 推广后四节点真实网页强校验（`PAIRFOB_EXPECT_BINARY_COMMIT=e3b8b575 bash scripts/verify-core-ui.sh --runner dorm-dev`）：4 机二进制 commit 校验 + Go 回放 + 5 项反向校验 + 16/16 视口全部通过，报告位于 `.dev/core-ui/20261207T152109Z-23031/report.json`。

## 后续可选事项

1. **向上游提交 PR（可选）**：将 `promoteCodexChoice` 的 `SourceRecent` → `SourceVisible` 最小改动（不含 fork 文档和版本号）整理为独立 PR 提给 `arronKler/pairfob`。
2. **向上游 `herdr-core` / `herdr-app` 反馈（可选）**：`stitch.rs` 在人类近期有输入时避让、`herdr-app` `row_ops()` 中文宽字符合批与 `mods.rs` `current_dir` 避开 `fork` 锁。
