# CC Switch Web 统一生产部署

- 项目与 Git 仓库：`/srv/cc-switch-web`
- 上游标签：`v0.21.0`
- 本地生产分支：`server-unified`
- 生产二进制：`/srv/cc-switch-web/dist/cc-switch-server`
- PostgreSQL 主管程序：`/srv/cc-switch-web/dist/postgres-supervisor.mjs`
- Web 构建资源：`/srv/cc-switch-web/dist/web`
- 服务：`cc-switch-web.service`
- 本机监听：`127.0.0.1:3180`
- PostgreSQL 数据库：`cc_switch_web`，最小权限账号 `cc_switch_app`
- PostgreSQL URL：`/etc/cc-switch-web/database-url`（`0600 root:root`）
- 临时兼容数据库：`/run/cc-switch-web/cc-switch.db`
- 非数据库设置：`/root/.cc-switch`；受管 Codex 配置：`/root/.codex`

## 数据边界

PostgreSQL 的 `sqlite_runtime_snapshot` 单例记录是生产数据的唯一持久化权威来源，保存一致性快照、SHA-256、大小、更新来源和递增代次。上游 Rust 数据访问层仍依赖 SQLite；主管程序只把它恢复到 systemd 管理的 `/run` 临时目录，监听 DB/WAL 变化并通过 SQLite 在线备份 API 回写 PostgreSQL。服务停止后 `/run` 自动清除，因此 `/root/.cc-switch` 不再保留 `cc-switch.db`、WAL、SHM 或旧数据库备份。

这种兼容层避免长期维护一套与上游分叉的 Rust PostgreSQL DAO，同时实现了 PostgreSQL 唯一持久化。它不把 SQLite 文件伪装成普通业务表：后续若上游正式支持 PostgreSQL，应删除主管程序并直接迁移到结构化表。

## 构建与部署

前端、生产二进制和主管程序统一输出到本项目唯一的 `dist/`；Rust 构建会从 `dist/web/` 嵌入 Web 资源。项目不使用 `/opt/cc-switch-web`。

```bash
cd /srv/cc-switch-web
pnpm install --frozen-lockfile
pnpm assemble:server
pnpm typecheck
pnpm test:unit
pnpm build:web
cd src-tauri
CARGO_BUILD_JOBS=1 RUSTC=/root/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin/rustc \
  /root/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin/cargo \
  build --release --no-default-features --features web-server --example server
cd ..
install -m 0750 src-tauri/target/release/examples/server dist/cc-switch-server
systemctl restart cc-switch-web.service
```

`assemble:server` 同时确保 pnpm 硬链接依赖对已清空 capabilities 的 systemd 进程只读可见；不得通过恢复 `CAP_DAC_OVERRIDE` 来掩盖错误的依赖文件权限。

首次从旧部署导入时，必须先停止旧服务，再执行：

```bash
node dist/postgres-supervisor.mjs --initialize-only /root/.cc-switch/cc-switch.db
```

日常只读状态检查不会输出数据库 URL 或登录凭据：

```bash
node dist/postgres-supervisor.mjs --status
```

本仓库的 release 配置使用 16 个 codegen units 且关闭 LTO，以便在本机 1.8 GiB 内存环境中稳定完成单任务构建；构建命令仍应设置 `CARGO_BUILD_JOBS=1`。
