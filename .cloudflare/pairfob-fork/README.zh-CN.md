# 自有 Pairfob 自动部署

这份目录只用于 tingxueren/pairfob，不能放进上游功能 PR。

线上地址：https://pairfob.tingxueren.com/pair 。Worker 为 pairfob-fork，
复用既有 D1 pairfob-fork-db 和 Durable Objects。Cloudflare 的运行时秘密
OPERATOR_TOKEN、IP_HASH_PEPPER 保持原值，不在 Git、构建变量或日志中存储。

Workers Builds 配置：仓库 tingxueren/pairfob；生产分支为 fork-maintenance，
避免污染上游修复 PR；Root directory 为 /；Bun 版本与根目录 .bun-version 一致。

- Build command：`bash .cloudflare/pairfob-fork/build.sh`
- Deploy command：`bash .cloudflare/pairfob-fork/deploy.sh`
- 关闭其他分支的自动预览部署。
- Build token：Cloudflare 中现有 pairfob-fork-deploy。

build.sh 安装冻结依赖并跑现有完整 Web gate、打包器测试，prepare.ts
从当前线上获取资源清单并恢复旧文件，用已有 retainPwaAssets 保留最多两代历史资源，
生成带源码 commit 和实际时间的 BUILD。最后以 Wrangler dry-run 校验配置。
网络失败、资源清单不合法、检查或构建失败都停止，不发布。

deploy.sh 使用既有 D1 中独立的 __pairfob_fork_deploy_lease 表取得发布租约，
租约覆盖重新读取线上资源、应用迁移和上传；第二个并发发布直接失败，可稍后重试。
异常终止的租约 30 分钟到期，正常退出只释放自己的租约。Workers Builds 最长 20 分钟；
手动发布也使用此入口；子进程合计预算20分钟，超时强制结束，不能绕过租约。

deploy.sh 先应用 D1 迁移，再上传 Worker 和网页；D1 与代码上传不能构成同一事务，
后续数据库变更必须保持对旧代码的兼容性。它不生成秘密，不替换已配对身份。
构建成功不是手机验收通过：网页、加密连接、扫码与触摸滚动仍要实际复测。

Relay 成本优化沿用上游 `2ac50d31`：配置中的
`LEGACY_DAEMON_HEARTBEAT=1` 允许 Worker 在学到旧 daemon 的真实心跳后，
于下次连接处理该心跳；注册认证、配对与加密会话转发仍由原链路处理。
无需升级各节点 daemon。迁移 `0008_activity_writes.sql` 仅移除未使用的
`daemons_last_active` 索引，保留数据，兼容先迁移、后上传代码的顺序。
PWA 的 iOS 主屏幕布局修复移植自 `0b0d6436`，保留 fork 的视口通知去重和
终端布局；这两项更新不包含远程桌面功能。

手机 PWA 的页面获取策略：优先网络，750ms 超时则显示缓存，后台继续更新；
已打开的页面不会自动更换 CSP。发布后联网关闭/打开，等待数秒再重新打开。
不要先清除网站数据；浏览器配对凭据也存在本地。

手动构建/部署在 dorm-dev 的 ~/Work/Git/pairfob 执行，先通过 build.sh，
再使用获授权的 Cloudflare 环境执行 deploy.sh。不要用上游 wrangler.jsonc
替代本目录配置，它指向不同实例。

## 故障定位

先记下故障发生时间和时区、操作类型、所连电脑。三端日志用时间和阶段对照，
不能将时间相近当成同一条消息的投递证明。手机和电脑都有可能直连，
Worker 看不到加密消息内容，不能用转发量判断是否按过 Enter。

- 手机：不要先关标签页或清站点数据。打开设置 → 诊断 → 导出连接诊断。
  浏览器记录覆盖当前标签页最近 24 小时、至多 600 条，另有按小时计数。
  先看同一份 JSON 开头的 `summary.machines[].findings`（中文摘要），再查 `records`。
  `selected_machine_no` 是导出时所选电脑，`catalog_machine_order` 按本地配对目录顺序列出匿名编号，
  不是主机名或设备 ID。刷新页面会重新编号，旧记录不强行合并。`unassigned` 含全局和旧版未归属事件。
  摘要只统计保留的明细，不是全天成功率；时间为 UTC，`utc_offset_minutes` 是导出时当地偏移。

  - `relay_dials` 按 `connect_id` 串联拨号各阶段，耗时均从开始拨号算起，含预热。
    `attempts` 按 `attempt_no` 关联 ICE 预热、信令、数据通道和直连探测。`gather_ms` 可能与拨号重叠，
    不要和 `elapsed_ms` 相加。`direct_ready` 才表示切换成功。`relay_active` 仅表示失败时仍持有
    原 Relay，不能证明下一条消息可送达。必要时用 `relay_route_id` 和直连 `route_id` 对照电脑审计。
    浏览器可能不提供候选对统计；缺字段不表示零，`effective_type` 只是网络质量估计，不证明使用了蜂窝网络。
  - `disconnects` 查看后台时长、关闭码和未完成请求。`recoveries` 分开报告连接就绪、首份 Snapshot、
    首次数据发布和可发送时间。`slowest_requests` 为前台成功 RPC 慢样本（至少 1 秒），从进入传输层到收到答复，
    不含进入前等待切路的时间，也不等于电脑执行时间。`sent_transport` 和 `transport` 分别是发送与应答路径。
    `guided_patch_slow`、`terminal_write_slow` 分别采样更新界面和写入终端的延迟；
    `input_to_write_ms`、`scroll_to_write_ms` 是命令到下一次写入的间隔，不证明该帧是命令回显。
  - `recent_errors` 看最近的请求拒绝、超时、发送和滚动失败。`last_daemon_build` 是 Pairfob 版本，
    不是 Herdr 的版本；仅凭 `unsupported` 不能确定是版本问题。

  用 `submit_at`（Unix 毫秒）关联 `guided_start`、`guided_text_acked`、
  `guided_waiting`（等待期间的采样）及最终 `guided_sent/stalled/cancelled/failed`。
  `sent_transport`、`sent_route_id` 记录当前提交阶段已发出的文字或按键路径，`transport` 是记录时路径。
  路径可能在等待应答时切换。`candidate_disconnect` 表示待验证的候选通道断开，不计入已用路径断开次数。
  `image_check` 是图片回显检查，`image_matched` 表示已确认折叠后的输入，
  `enter_attempted` 只表示尝试提交。`rpc_refused` 的 `reason` 是请求类型，
  `code` 是错误码。`guided_local_scroll` 表示本地处理，`guided_scroll_failed`
  区分打开和远端滚动失败。只在本机导出，不自动把这些明细上传给 Worker。
- 电脑：在实际运行 Pairfob 的电脑或 Pod 上查状态目录中的 `audit.log`
  和轮转文件 `audit.log.1`。只筛选需要的字段，原文件包含本地身份、路径等信息，
  不要把整个文件发给其他人。下例显示最近的操作摘要（时间为 UTC）：

  ```bash
  jq -c 'select(.rpc != null) | {ts,op,rpc,code,guard,transport,queue_ms,elapsed_ms}' \
    ~/.config/pairfob/audit.log | tail -50
  ```

  对输入、终端、常用读屏及附件请求，`rpc_failed` 表示错误或响应发送失败，
  `rpc_slow` 记录耗时至少一秒的成功响应。`elapsed_ms` 包含 `queue_ms`；
  常规动作在现有审计事件中记录到动作完成时的耗时。连续重复故障限频，
  `reply_not_sent`、`unknown_outcome` 均不能当成未执行，先刷新核对，不要自动重发。
- Cloudflare：只查 `pairfob-fork`。发布前确认账户已启用 Analytics Engine，
  构建凭据允许部署绑定，查询凭据有 Worker 日志或 Analytics 读取权限。
  核对[脚本设置](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/settings/methods/get/)
  可用目标账户的 `Workers Scripts Read`；查询 [Analytics Engine SQL](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/)
  需要 `Account Analytics Read`。域名查询成功不代表可读 Worker，设置接口
  返回 `403 / 10000` 时不能断言日志未开启。也可以在控制台检查该 Worker 的 Settings → Observability。
  Workers Logs 持久化应用事件和异常，不开启逐请求 invocation 日志。
  按时间、`kind=pairfob`、`event`、`build` 过滤；关注 `hello_reject`、
  `error` 和 `ws_close`。Analytics Engine 使用独立 `pairfob_fork` 数据集，
  索引是事件名，不按 daemon 或授权标识建索引。`blob1` 到 `blob5` 为事件、结果、
  维度、附加分类和构建版本；`double1` 到 `double3` 为次数、字节和耗时（毫秒）。
  `relay_frame` 按 1/256 采样，前两个数值已按比例折算，不能再次乘以 256。
  例如在 Analytics Engine SQL 中汇总最近一小时的连接事件：

  ```sql
  SELECT blob1, blob2, blob3, blob5, SUM(_sample_interval * double1) AS events
  FROM pairfob_fork
  WHERE timestamp > NOW() - INTERVAL '1' HOUR
    AND blob1 IN ('ws_open', 'ws_close', 'hello_reject', 'error')
  GROUP BY blob1, blob2, blob3, blob5
  ORDER BY events DESC
  ```

诊断文件仍含时间、版本和部分连接标识，应只通过可信渠道提供。构建 dry-run
只能确认本地配置；实际日志保留期、配额、费用和数据写入需在发布后到对应账户核对。
