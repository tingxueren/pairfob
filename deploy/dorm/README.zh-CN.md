# Pairfob 团队版构建

在仓库根目录运行，需要 Go 1.27.5、Bash、jq 和 SHA-256 工具。仅此渠道注入
`main.dormRelease`，使用现有 Herdr Core 和 `https://pairfob.tingxueren.com`，
关闭上游自动更新、远端监控和跨机安装。普通构建不变。

按[维护约定](../../FORK_MAINTENANCE.zh-CN.md)完成完整门禁与四节点验收。
正式构建需要干净提交，开发调试可加 `--preview`，预览产物不能用于发布。

```bash
bash deploy/dorm/build-release.sh
# release 为构建输出目录末尾的版本标识
bash deploy/dorm/release-files.sh verify "dist/dorm/$release"
```

`dist/dorm/<release>/` 含 Apple Silicon、Linux amd64 和 Linux arm64 三个目标，
以及版本、源码提交、许可和 SHA-256 清单。将整个目录同步至同一提交的发布 Mac，
团队渠道使用 Ad-hoc 签名和固定标识 `com.pairfob.daemon`，重新校验后保留目录与清单。
这种签名只验证完整性，不证明发布者身份，升级后可能需要重新授权。上游签名流程不变。

```bash
bash deploy/dorm/sign-release.sh sign "$release"
bash deploy/dorm/sign-release.sh verify "$release"
```

团队安装入口、上传与推荐版本切换由内部分发仓库管理，不发布到上游下载渠道。
