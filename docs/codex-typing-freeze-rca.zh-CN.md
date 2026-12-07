# 调查报告：Pairfob 后台读屏触发 `herdr-core` `stitch` 导致 Codex 打字周期性冻屏 0.8～1.9 秒

- **日期**：2026-12-07
- **仓库 / 分支**：`dorm-dev:~/Work/Git/pairfob`（`fork-maintenance`，基于 commit `99b732b3`）
- **上游状态核查**：已 `git fetch origin` 核对 `arronKler/pairfob` 最新 `origin/main`（`b38322aa`，含 `v1.4.19` 与 PR #55/#56），**上游尚未修复此问题**，`origin/main:internal/daemon/agent_activity.go:62` 依然是 `Source: runtime.SourceRecent, Lines: codexDialogLines`（修完后可直接向上游提 PR）。
- **影响范围**：使用 `PAIRFOB_RUNTIME=core` 连接 `herdr-core`（含多机 mesh）且运行 Codex（`alt-screen` + 鼠标滚轮模式）的所有桌面端终端（无论是 `Herdr.app` 还是外部终端 `hc attach`）
- **严重程度**：P1（桌面端 Codex 空闲输入时频繁冻屏 0.8～1.9 秒，打完字半天不上屏、偶尔把终端滚离底部出现 `↓ Back to bottom · esc`）
- **结论确定度**：**100% 实锤**（字节级 PTY 抓包 + `pairfob`/`herdr-core` 源码逐行对照 + 多机启停 A/B 验证完全闭环）

---

## 一、一句话根因

`pairfob` 后台轮询在 [`internal/daemon/agent_activity.go:61-63`](../internal/daemon/agent_activity.go) 的 `promoteCodexChoice()` 中，对所有处于 `idle`/`done` 状态的 Codex 终端调用了 `PaneReadQuery{Source: runtime.SourceRecent, Lines: 40}`，在 `herdr-core` 运行时下发出 `terminal.read(lines: 40)`。

`herdr-core` 收到 `lines > 0` 且目标为支持鼠标滚轮的 `alt-screen` 空闲终端时，会进入 `stitch.rs` 的模拟滚轮抓取流程：**锁住人类键盘输入（`Gate.busy = true`）+ 屏蔽全部 viewer 画面输出（`st.stitching`）+ 发送假滚轮事件上下翻页 0.8～1.9 秒 + 结束后批量释放按键并向所有客户端推送整屏重置序列 `\x18\x1b[!p\x1b[H\x1b[2J...`**。

更致命的是：
1. **一打字就打穿缓存，形成连环卡死**：不打字时 `stitch` 结果命中内存缓存；人一敲字，`output_seq` 变化立刻使缓存失效，下一次轮询马上触发新一轮 `stitch`；如果卡顿期间人继续打字（`held` 非空），`stitch.rs` 还不回填缓存，导致 1～2 秒后再次冻屏。
2. **多机 mesh 放大**：`m3`、`mini`、`dorm-dev`、`nerd` 4 台机器均运行了独立的 `pairfob` 守护进程且接入同一个 4 机 `herdr-core` mesh，四份轮询叠加直接把空闲 Codex 终端打成每 1.5～3 秒冻屏一次。
3. **历史伏笔（commit `b5adfc76`）**：此前 2026-11-26 的 commit `b5adfc76`（`fix(runtime): isolate full terminals from background read timeouts`）已经撞到过 `promoteCodexChoice`（`SourceRecent, Lines: 40`）频繁触达 `750ms` 超时的问题，当时只隔离了全屏终端连接避免断流，未察觉超时的真正原因是 `herdr-core` 正在对 Codex 执行 `stitch` 并把桌面端用户键盘锁死。

---

## 二、故障现象与反常特征（为什么此前极难定位）

用户实际体感为：**在 Codex 输入框打中文并按空格上屏后，字经常“消失” 1～2 秒，手完全不动，过一会儿整串字突然一起蹦出来**。同时伴随以下非常具迷惑性的特征：

1. **进程 CPU 全部空闲**：同时对 `herdr-core`、holder、`codex` 做 8 秒采样，三者空闲率均在 **98.5%～99.9%**，完全不是 CPU 过载。
2. **换输入法、换终端客户端照卡不误**：从百度输入法切到鼠须管、原生英文 `U.S.` 仍卡；绕开 `Herdr.app`，在外部终端直接执行 `hc attach t10` 同样冻屏。
3. **直连 `codex`、以及 Herdr 里的普通 `zsh` 永远不卡**：绕过 `herdr-core` 直接运行 `codex`，上屏完全丝滑；在 Herdr 的 `zsh` 标签页打中文也完全丝滑。
4. **Codex 正在干活（`working`）时反而不卡，一回到 `idle`/`done` 立刻开卡**：打断直觉——系统更忙时打字丝滑，空闲时反而卡死。
5. **终端莫名其妙被滚上去**：Codex 底部偶发出现 `↓ Back to bottom · esc` 提示，但用户并未滚动鼠标。
6. **`Herdr.app` 监控日志出现诡异整屏重建**：开启 `HERDR_APP_BENCH` 后，正常打字每帧只更新 `0–7` 行、耗时 `3–8 ms`，但每隔数秒就会突然出现一次 `rows = 38`（`t10` 满屏行数）或 `rows = 61`（`mini/t1h` 满屏行数）的整屏重建。

上述 6 条反常特征，**全部被下面的根因链路 100% 解释**。

---

## 三、关键证据

### 1. 透明 PTY 字节级抓包对照

使用透明 PTY 代理记录每一个 `IN`（键盘/IME 写入字节）和 `OUT`（终端回显字节）的精确毫秒时间戳：

#### A. 经 `hc attach t10`（`pairfob` 运行中）

| 时间点 | 输入事件类型 | Codex 状态 | 终端静默耗时 | 观测结果 |
|---|---|---|---|---|
| `5077–7938 ms` | 连续中文输入法提交与退格 | `idle` | **4–11 ms** | 正常秒出（未撞上 `stitch`） |
| `14064 ms` | 两次中文输入法提交 | `idle` | **1,226 ms** | 期间 0 字节输出，`15290.25 ms` 突然吐出 `\x18\x1b[!p\x1b[?2026l...` 整屏重置，字一起蹦出 |
| `16282 ms` | 两次中文输入法提交 | `idle` | **1,592 ms** | 期间 0 字节输出，`17873.83 ms` 再次吐出 `\x18\x1b[!p...` 整屏重置 |
| `19062 ms` | 回车 `\r` | `idle` | **1,905 ms** | 期间 0 字节输出，`20967.87 ms` 再次吐出 `\x18\x1b[!p...` 整屏重置 |
| `22664–29405 ms` | 连续多词中文输入法提交 | **`working`** | **全部秒出** | **0 次冻屏，0 次整屏重置** |
| `39100 ms` | Codex 刚结束回到 `idle` | **`idle`** | **784 ms** | `39884.62 ms` 立刻再次触发 `\x18\x1b[!p...` 整屏重置 |

#### B. 直连 `codex`（对照组，不经 `herdr-core`）

- 16 次中文上屏 / 按键提交：**min `2.29 ms`、p50 `4.49 ms`、max `12.62 ms`**
- 全屏重置序列 `\x18\x1b[!p`：**0 次**

### 2. 双盲级现场 A/B 实证（含 `dorm-dev` cron 自动复活插曲）

1. **19:50–19:54**：依次停掉 `m3`、`mini`、`dorm-dev`、`nerd` 四台机器的 `pairfob` 守护进程。
   - 用户立刻反馈本机 `t10` 明显不卡了。
2. **19:55–19:58**：用户切到 `mini` 会话继续测试，反馈“还是有点迟钝”。
   - 查 `HERDR_APP_BENCH` 发现：`mini` 窗口每隔整整 **12 秒**（`1796644577 → 590 → 602 → 614`，精准对应 `pairfob` 10s 健康轮询 + ~2s `stitch`）又出现了一次 `rows = 61` 全屏重绘！
   - 排查 4 台机器进程，发现 **`dorm-dev` 上的每分钟 cron（`* * * * * /home/agent/.local/bin/pairfob-cron ensure`）在 19:53 自动把 `pairfob`（PID `601495`）重新拉起来了**。
3. **20:01:39**：注释 `dorm-dev` crontab 中的 `pairfob-cron`、执行 `pairfob-cron stop` 并停掉 PID `601495` 后：
   - `HERDR_APP_BENCH` 里 `rows = 61` 异常整屏重绘**瞬间归零**，连续打字仅更新 `2–4` 行、单帧 **`6–8 ms`**。
   - 其余残余的几十毫秒手感差异经实测为 `m3 ↔ mini` Wi-Fi 往返（ping `3.5–27.2 ms`）+ SSH 隧道固有延迟，1～2 秒卡死现象彻底消失。

---

## 四、源码级根因链路

### 1. `pairfob` 侧：错误地传了 `SourceRecent` + `Lines: 40`

1. **触发入口**：[`internal/daemon/runtime_monitor.go:188-265`](../internal/daemon/runtime_monitor.go)
   - `runSessionMonitor` 在每次 `herdr-core` 事件流推送或定时器到期（`every = 2s` / `healthyEvery = 10s`）时执行 `reconcileRuntimeSession` → `monitorSnapshot` → `decorateAgentActivity`。
2. **精准命中 Codex `idle`/`done`**：[`internal/daemon/agent_activity.go:13-77`](../internal/daemon/agent_activity.go)
   ```go
   // codexDialogLines is the live bottom of a Codex pane. The plan picker and
   // other choice lists sit there; older scrollback is not part of the decision.
   const codexDialogLines = 40
   ...
   if pane.Agent == "codex" && (reported == "idle" || reported == "done") &&
       (pane.AgentStatus == "idle" || pane.AgentStatus == "done") {
       e.promoteCodexChoice(ctx, session, pane)
   }
   ...
   readCtx, cancel := context.WithTimeout(ctx, 750*time.Millisecond)
   defer cancel()
   view, err := e.RT.Observe(readCtx, session, runtime.PaneReadQuery{
       PaneID: pane.PaneID, Source: runtime.SourceRecent, Format: runtime.FormatText, Lines: codexDialogLines,
   })
   ```
   - 注释本身已经写明 **“older scrollback is not part of the decision（不需要历史回滚）”**，但参数写成了 `runtime.SourceRecent` 而非 `runtime.SourceVisible`。
   - 对比仓内其他读当前屏代码（如 [`internal/daemon/rpc_input.go:145`](../internal/daemon/rpc_input.go)），均正确使用了 `runtime.SourceVisible`。
   - 此外，客户端侧 `750ms` 超时返回时，**并不会中止 `herdr-core` 已经在执行的 `stitch`**。
3. **转成 `terminal.read(lines: 40)`**：[`internal/runtime/core_observe.go:68-86`](../internal/runtime/core_observe.go)
   ```go
   lines := query.Lines
   if query.Source == SourceVisible {
       lines = 0
   }
   ...
   method := "terminal.read"
   params := map[string]any{"terminal": terminal, "lines": lines}
   ```
   - 传 `SourceVisible` 时 `lines` 被强制置 `0`；传 `SourceRecent` 时原样发送 `lines: 40`。

### 2. `herdr-core` 侧：`terminal.read(lines > 0)` 触发 `stitch.rs` 锁键盘与全屏重绘

在 `herdr-core`（`crates/herdr-core/src/api.rs:382-384` 与 `crates/herdr-core/src/stitch.rs:172-225`）中：

- `lines == 0`：直接读取内存中的当前 screen，**`<1 ms` 返回，不加键盘锁、不静音、不滚屏、不重绘**。
- `lines > 0`：调用 `core.stitch(id, lines)`：
  1. **准入条件（`stitch.rs:177-180`）**：
     ```rust
     let busy = t.status.as_ref().is_some_and(|s| matches!(s.state.as_str(), "working" | "blocked" | "error"));
     if !screen.alt_screen() || busy || screen.wheel(true).is_empty() {
         return Err(());
     }
     ```
     - 这与 `pairfob` 的 `pane.Agent == "codex" && (idle || done)` 叠加，完美解释了为何 **只有空闲的 Codex 触发，而 `working` 状态的 Codex 和 `zsh` 完全免疫**。
  2. **锁键盘 + 静音所有 viewer（`stitch.rs:199-202`）**：
     ```rust
     st.gates.entry(id).or_default().set_busy(true);
     st.stitching.insert(id);
     ...
     let result = self.scroll_and_read(id, lines).await;
     ```
     - `set_busy(true)` 把人类按键全部暂存进 `Gate.held`；
     - `st.stitching` 使 `viewers.rs` 丢弃/静音所有实时的终端输出；
     - `scroll_and_read` 通过发送假鼠标滚轮事件向上翻页再滚回，耗时 **0.8～1.9 秒**（并可能偶尔将 Codex 留在非底部，出现 `↓ Back to bottom · esc`）。
  3. **放行按键 + 广播整屏重置（`stitch.rs:204-218`）**：
     ```rust
     st.stitching.remove(&id);
     let held = st.gates.entry(id).or_default().set_busy(false);
     if let Some(link) = st.link(id) {
         link.input(id, &held);
     }
     if st.screens.contains_key(&id) {
         let paint = crate::viewers::first_paint(&st, id, 0);
         for v in st.viewers.get_mut(&id).into_iter().flatten() {
             v.conn.with(|out| { out.data(v.channel, &paint); });
         }
     }
     ```
     - `first_paint` 会发出 `\x18\x1b[!p\x1b[H\x1b[2J...`，与 `/tmp/trace_hc.log` 抓到的字节序列 **逐字节一致**。
  4. **边打字边打穿缓存的雪崩效应（`stitch.rs:181-185, 221-224`）**：
     ```rust
     // 命中缓存要求 output_seq 未变化
     .filter(|(seq, capture)| st.output_seq.get(&id) == Some(seq) && capture.covers(lines))
     ...
     // 只要期间有人打字（held 非空），本次结果不写缓存！
     if held.is_empty() {
         let seq = st.output_seq.get(&id).copied().unwrap_or(0);
         st.stitched.insert(id, (seq, capture));
     }
     ```
     - 只要用户持续打字，每一次 `stitch` 都会因为 `held` 非空而拒绝缓存，下一次轮询立即再次锁屏 1～2 秒。

---

## 五、修复方案与防回归建议

### 1. `pairfob` 侧根治（必须）

1. **修改 [`internal/daemon/agent_activity.go`](../internal/daemon/agent_activity.go)**：
   - 将 `promoteCodexChoice` 中的查询改为 `Source: runtime.SourceVisible`（`Lines` 可省略或置 `0`，`core_observe.go` 会发送 `terminal.read(lines: 0)`，对 legacy `herdr` runtime 同样走可见屏直读，且完全保留 Codex 计划选择框检测逻辑）：
     ```go
     view, err := e.RT.Observe(readCtx, session, runtime.PaneReadQuery{
         PaneID: pane.PaneID, Source: runtime.SourceVisible, Format: runtime.FormatText,
     })
     ```
2. **更新并强化单测**：
   - 更新 [`internal/daemon/codex_choice_test.go:113`](../internal/daemon/codex_choice_test.go)：断言 `promoteCodexChoice` **必须**使用 `runtime.SourceVisible`（且在 `core` 集成测试中验证 `terminal.read` 发的 `lines == 0`，明确禁止后台轮询发 `lines > 0` 触发 `stitch`）。
   - 保留 `internal/runtime/core_terminal_isolation_test.go` 对超时连接隔离的回归覆盖。
3. **完整验证门禁与多机推广要求**：
   - 在最终候选版本上必须先跑通仓库完整验证门禁 `./scripts/verify.sh`（覆盖 Go `-race`、PWA、worker 与 Herdr 插件版本测试），并在同步本机源码后从本机执行真实四节点网页验收 `bash scripts/verify-core-ui.sh --runner dorm-dev`；两项门禁均通过后再编译与推广二进制。
   - **已独立配对节点全部升级并恢复**：如果手机分别与多个节点（如 `m3`、`mini`、`dorm-dev`、`nerd`）独立配对，必须逐台替换所有已配对节点的 `pairfob` 二进制并按原服务方式重启，否则未重启的节点对应的配对连接会保持离线（`machine.exec` helper 仅提供远端文件只读能力，无法代替远端节点自己的 daemon 身份接入 relay）；仅当手机只与单一主控节点配对时，才可只运行主控一份守护进程以减少跨 mesh 重复轮询。
   - 必须同步替换所有仍在运行 `pairfob` 的节点二进制，避免任一旧版本节点继续跨 mesh 触发全网 `stitch`。

### 2. 上游 `herdr-core` / `herdr-app` 顺带发现（供参考）

- **`herdr-core`（`stitch.rs`）**：建议当终端存在活跃 viewer 或近期有用户输入（如 `last_human_input < 5s`）时跳过 `stitch` 直接返回不完整当前屏，避免任何外部只读客户端把交互中的人类键盘锁死。
- **`herdr-app`（次要渲染优化）**：`src/terminal.rs` 中 `row_ops()` 对宽字符（中文）未做 run 合批，满屏中文重绘时单帧开销放大约 10～20 ms；`src/mods.rs` 中 `run_blocking()` 无条件调用 `.current_dir(...)` 导致 macOS 走 `fork()` 锁路径而非 `posix_spawn`。

---

## 六、当前现场状态备忘（2026-12-07）

在完成上述代码修复并重新部署前，4 台机器的 `pairfob` 守护进程与保活均已临时停用（配置文件均保留，随时可恢复）：

- **`m3`**：`launchctl bootout` + `launchctl disable gui/501/com.pairfob.pairfob`
- **`mini`**：`launchctl bootout` + `launchctl disable gui/501/com.pairfob.pairfob`
- **`dorm-dev`**：crontab 中注释 `pairfob-cron` + 执行 `pairfob-cron stop`（生成 `~/.config/pairfob/cron-paused`）+ 移除 `~/.config/systemd/user/default.target.wants/pairfob.service`
- **`nerd`**：`systemctl --user disable --now pairfob`
