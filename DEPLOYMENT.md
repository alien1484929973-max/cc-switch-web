# CC Switch Web 统一生产部署

- 项目与 Git 仓库：`/srv/cc-switch-web`
- 上游标签：`v0.21.0`
- 本地生产分支：`server-unified`
- 生产二进制：`/srv/cc-switch-web/dist/cc-switch-server`
- Web 构建资源：`/srv/cc-switch-web/dist/web`
- 服务：`cc-switch-web.service`
- 本机监听：`127.0.0.1:3180`
- 状态：`/root/.cc-switch`；受管 Codex 配置：`/root/.codex`

前端构建和生产二进制统一输出到本项目唯一的 `dist/`；Rust 构建会从 `dist/web/` 嵌入 Web 资源。部署前必须执行类型检查、测试并记录二进制 SHA-256。项目不再使用 `/opt/cc-switch-web`。

本仓库的 release 配置使用 16 个 codegen units 且关闭 LTO，以便在本机 1.8 GiB 内存环境中稳定完成单任务构建；构建命令仍应设置 `CARGO_BUILD_JOBS=1`。
