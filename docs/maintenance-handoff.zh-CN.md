# Pairfob 维护交接（2026-12-07）

这是当前维护状态快照，供后续接手本仓库的 Agent 或维护者阅读。先读根目录
[`AGENTS.md`](../AGENTS.md)、[`FORK_MAINTENANCE.zh-CN.md`](../FORK_MAINTENANCE.zh-CN.md)
和本机适用的全局规则；后续用户指令优先。本文属于个人 fork，不带入上游功能 PR。

## 当前代码与分支状态

- 开发、编译、测试：`dorm-dev:~/Work/Git/pairfob`；本机 `~/Work/Git/pairfob` 以同步和发起四节点采集为主。
- 维护分支为 `fork-maintenance`，跟踪 `fork`（`https://github.com/tingxueren/pairfob.git`），上游为 `origin`（`https://github.com/arronKler/pairfob.git`）。
- 已合入上游 `origin/main` 至 `b38322aa`（含 `v1.4.19`、PR #47/#48/#55/#56），并在其上发布自维护修复版本 `1.4.21`（daemon commit `8a280a93`）。
- Push 仍须先取得用户确认：推送 `fork-maintenance` 会触发自有 Cloudflare Workers Builds 发布 `https://pairfob.tingxueren.com`。

## 四节点实际部署（2026-12-07）

以下为本轮安装完成时的现场核验结果，不替代持续监控。四台机器均运行自编译 `1.4.21`（Go `go1.26.11`、`CGO_ENABLED=0 -trimpath`），构建标识：

```text
tingxueren/8a280a93bd38321f2fec861eccbce7a788305f00@2026-12-07T13:02:51.000Z
```

| 节点（SSH 别名） | 已安装 / 运行版本 | 产物 | 回退备份目录名 | 服务管理方式 |
| --- | --- | --- | --- | --- |
| 本机（验收名 `m3`） | `1.4.21 / 1.4.21` | Darwin arm64 | `20261207T1305Z-pre-1.4.21` | `gui/<uid>/com.pairfob.pairfob` LaunchAgent |
| `mini` | `1.4.21 / 1.4.21` | Darwin arm64 | `20261207T1306Z-pre-1.4.21` | `gui/<uid>/com.pairfob.pairfob` LaunchAgent |
| `dorm-dev` | `1.4.21 / 1.4.21` | Linux amd64 | `20261207T1304Z-pre-1.4.21` | `~/.local/bin/pairfob-cron`（crontab 每分钟 ensure） |
| `nerd` | `1.4.21 / 1.4.21` | Linux amd64 | `20261207T1304Z-pre-1.4.21` | `systemctl --user` (`pairfob.service`) |

```text
Linux amd64 SHA256:
e5dcff2d2629c49280e9e03c67b26f47625731250eb5e1b7a03ebf28fe4dcef3

Darwin arm64 SHA256:
919483686e945acbc314488845b3f0fc2203a11cd4f06c8ca368f5a1e6ee0f6e
```

- 四机可执行文件均位于各自 `~/.local/bin/pairfob`，备份均位于各自 `~/.local/share/pairfob-fork-backups/<上表目录名>/pairfob`。
- 推广过程未重启任何节点的 `herdr-core` 或终端会话；配对身份、设备记录、relay 地址与原 `PAIRFOB_AUTO_UPDATE=0` / `PAIRFOB_RUNTIME=core` 配置均保持不变。
- **Mac 云壳与签名约定**：替换本机 `m3` 与 `mini` 的二进制前，须先告知用户配合处理云壳审核弹窗；历史 `1.4.20` 曾使用带 `com.pairfob.daemon` identifier 的 ad-hoc 签名，后续如需保持一致签名身份可按仓库现行签名脚本执行。

## 最近两次关键修复脉络

1. **`1.4.20`（`b5adfc76`，2026-11-26）— 隔离完整终端与后台读超时**：
   - 修复后台 `promoteCodexChoice`（750ms 超时）拖垮共享 Core 连接、导致手机完整终端报 `Terminal closed: terminal core stream closed` 的问题（`internal/runtime/core.go`、`core_terminal.go`、`core_terminal_isolation_test.go`）。
2. **`1.4.21`（`8a280a93`，2026-12-07）— 根治桌面 Herdr 中 Codex 输入冻屏 0.8～1.9 秒**：
   - 完整调查见 [`docs/codex-typing-freeze-rca.zh-CN.md`](codex-typing-freeze-rca.zh-CN.md)。
   - 根因：`internal/daemon/agent_activity.go` 中 `promoteCodexChoice` 误传 `SourceRecent, Lines: 40`，触发 `herdr-core` `stitch.rs` 锁住人类键盘输入 + 静音输出 + 假滚轮翻页 + 全屏重绘 `\x18\x1b[!p`，且边打字边打穿缓存、四机 mesh 放大为每 1.5～3 秒连续冻屏。
   - 修复：改为 `runtime.SourceVisible`（`core_observe.go` 传 `lines: 0`，`<1ms` 内存直读，永不触发 `stitch`），并同步更新 `codex_choice_test.go`。
   - **上游状态**：上游 `arronKler/pairfob` `main`（`b38322aa`）尚未修复此问题，后续可随时向其提上游 PR。

## 本轮验收与私有证据（不入 Git）

- 完整门禁通过：Go 32 路 `-race`、`go vet`、`govulncheck`（`GOTOOLCHAIN=go1.26.11`，`No vulnerabilities found.`）、`scripts`、`web`（PWA + Worker + Herdr 插件）、`desktop`（Rust）。
- 构建产物与清单：`.dev/codex-stitch-fix-20261207/release.json`。
- 推广后四节点真实网页强校验（`PAIRFOB_EXPECT_BINARY_COMMIT=8a280a93 bash scripts/verify-core-ui.sh --runner dorm-dev`）：4 机二进制 commit 校验 + Go 回放 + 5 项反向校验 + 16/16 视口全部通过，报告位于 `.dev/core-ui/20261207T130706Z-30422/report.json`。

## 后续跟进项

1. **实体手机在线抽查**：推送 `fork-maintenance` 触发 Cloudflare 更新 `pairfob.tingxueren.com` 后，抽查手机端连接四机、完成通知已读（PR #56）及 relay 附件上传（`99b732b3`）表现。
2. **向上游提交 PR（可选）**：将 `promoteCodexChoice` 的 `SourceRecent` → `SourceVisible` 最小改动（不含 fork 文档和版本号）整理为独立 PR 提给 `arronKler/pairfob`。
