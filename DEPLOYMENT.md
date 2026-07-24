# CC Switch Web 独立生产部署

- 项目与 Git 仓库：`/srv/cc-switch-web`
- 上游标签：`v0.21.0`
- 本地生产分支：`server-unified`
- 生产二进制：`/srv/cc-switch-web/dist/cc-switch-server`
- Web 构建资源：`/srv/cc-switch-web/dist/web`
- 服务：`cc-switch-web.service`
- 本机监听：`127.0.0.1:3180`
- SQLite 数据：`/var/lib/cc-switch-web/cc-switch.db`
- 非数据库设置：`/root/.cc-switch`
- 受管 Codex 配置：`/root/.codex`
- 备份：`/var/backups/cc-switch-web/cc-switch-*.sqlite`

## 数据边界

CC Switch 是独立的第三方服务器工具，继续使用上游原生 SQLite，不依赖 PostgreSQL。生产数据库通过 `CC_SWITCH_DATABASE_PATH` 固定到 `/var/lib/cc-switch-web`，不与账号设置、Web 登录凭据或受管 Codex 配置混在一起。

systemd 使用 `StateDirectory=cc-switch-web` 管理持久数据目录；`/root/.cc-switch` 只保留 `settings.json`、`managed-auth.key`、`web_username`、`web_password` 和 `web_env`。不得在 `/root/.cc-switch`、项目源码目录或 `/opt` 重新创建数据库副本。

每日定时器使用 SQLite 在线备份 API 生成一致性快照，执行 `PRAGMA quick_check` 后才替换正式备份，并保留最近 30 份。

## 构建与部署

前端、生产二进制和备份脚本统一输出到项目唯一的 `dist/`；Rust 构建会从 `dist/web/` 嵌入 Web 资源。

```bash
cd /srv/cc-switch-web
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:unit
pnpm build:web
pnpm assemble:server
cd src-tauri
CARGO_BUILD_JOBS=1 RUSTC=/root/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin/rustc \
  /root/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin/cargo \
  build --release --no-default-features --features web-server --example server
cd ..
install -m 0750 src-tauri/target/release/examples/server dist/cc-switch-server
install -m 0644 deploy/cc-switch-web.service /etc/systemd/system/
install -m 0644 deploy/cc-switch-web-backup.service /etc/systemd/system/
install -m 0644 deploy/cc-switch-web-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now cc-switch-web.service cc-switch-web-backup.timer
```

## 验证与恢复

立即创建并验证一份在线备份：

```bash
systemctl start cc-switch-web-backup.service
systemctl show cc-switch-web-backup.service -p Result -p ExecMainStatus
sqlite3 /var/lib/cc-switch-web/cc-switch.db 'PRAGMA quick_check;'
```

恢复前必须停止服务，对当前数据库另做备份，并只使用通过 `PRAGMA quick_check` 的 SQLite 文件。恢复完成后将数据库权限设为 `0600 root:root`，再启动服务并验证登录、Provider、MCP 和公网 HTTPS。

本仓库的 release 配置使用 16 个 codegen units 且关闭 LTO，以便在本机 1.8 GiB 内存环境中稳定完成单任务构建；构建命令仍应设置 `CARGO_BUILD_JOBS=1`。
