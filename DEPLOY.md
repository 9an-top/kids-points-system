# 儿童积分系统 — 部署文档

适用于把本系统部署到任意 Linux 服务器（Docker 环境）或本机直接运行。
本文档为**通用部署指南**，不含任何特定服务器的地址、账号与路径；示例中的 `<占位符>` 请按你的实际环境替换。

> 团队接手部署时请配合 `DEPLOY-TEAM.md` 使用：那份多了「部署前需团队确认/补充的信息清单」、常见问题排查表与回滚细则。

---

## 1. 部署前提

| 项 | 要求 |
|---|---|
| 操作系统 | Linux（推荐 Rocky/CentOS 8+、Ubuntu 20.04+ 等同级发行版）；SELinux 需关闭或配置容器放行 |
| Docker | 20.10+，含 docker compose v2 |
| PostgreSQL | 二选一：**模式 A** 主机已有共享 PostgreSQL 17+ 容器（本系统以独立库 + 专用受限角色接入）；**模式 B** 无共享 PG，用仓库自带的内置 DB 编排 |
| 网络 | 部署机需能拉取 `python:3.11-slim`、`nginx:alpine`、（模式 B）`postgres` 镜像；无法直连 Docker Hub 时自行配置镜像加速 |
| 端口 | 对外仅一个 HTTP 端口（由 `<OPS_DIR>/.env` 的 `KIDS_HTTP_PORT` 决定，默认 8080）；数据库端口不对外暴露 |

> 本地开发可不装 Docker：Python 3.11+ 直接 `python server.py` 以 SQLite 模式运行，见 README 第 4 节。

## 2. 目录规划

建议两个目录分开（代码与编排分离，覆盖代码不影响配置）：

| 目录 | 内容 |
|---|---|
| `<APP_DIR>/` | 应用源码（本仓库 `kids/` 目录的完整内容，挂载进容器即 `/app`） |
| `<OPS_DIR>/` | 部署编排：`docker-compose.yaml`（从 `deploy/` 选一份复制）、`nginx.conf`（从 `deploy/nginx.conf` 复制）、`.env`（权限 600） |

## 3. 配置说明

### 3.1 `.env`（放在 `<OPS_DIR>/`，权限必须 600）

| 键 | 含义 |
|---|---|
| `KIDS_PG_PASSWORD` | 业务角色 `kids` 的数据库口令（backend 连库用） |
| `KIDS_PG_ROOT_PASSWORD` | 数据库超管口令（建库 / 迁移时用；模式 A 若超管口令在 DB 栈侧管理，可只保留上一项） |
| `KIDS_HTTP_PORT` | 对外 HTTP 端口（compose 映射用，默认 8080） |

口令自行生成强随机值，**不要提交进仓库、不要写进任何文档**。

### 3.2 backend 容器环境变量（compose 内已声明）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `KIDS_DB` | `postgres` | 数据库模式；缺省 `sqlite` 仅供本地单机跑 |
| `PGHOST` / `PGPORT` | `pg` / `5432` | 数据库容器在 compose 网络内的主机名 |
| `PGDATABASE` / `PGUSER` | `kids` / `kids` | 专用库 + 最小权限角色 |
| `PGPASSWORD` | `${KIDS_PG_PASSWORD}` | 来自 `.env` |

### 3.3 数据库初始化（首次部署）

```bash
# 模式 B（内置 DB）：首次启动自动执行 deploy/pg-init/01-init.sh，无需手动
# 模式 A（共享 PG）：在 DB 容器内执行一次建库脚本
docker exec -i <DB容器名> psql -U postgres < deploy/kids_schema_pg.sql
# 升级时按需执行增量迁移
docker exec -i <DB容器名> psql -U postgres -d kids < deploy/pg_migrate_<版本>.sql
```

## 4. 部署步骤

### 4.1 首次部署

```bash
# 1) 取源码（Git 克隆或 git archive 快照），放入 <APP_DIR>
git archive --format=tar -o kids.tar.gz main -- kids/
tar xzf kids.tar.gz --strip-components=1 -C <APP_DIR>

# 2) 建编排目录，从 deploy/ 复制编排文件
mkdir -p <OPS_DIR>
cp <APP_DIR>/deploy/docker-compose.shared-pg.yaml <OPS_DIR>/docker-compose.yaml   # 或 db-standalone 版
cp <APP_DIR>/deploy/nginx.conf <OPS_DIR>/nginx.conf
# 按 3.1 编写 <OPS_DIR>/.env 并 chmod 600

# 3) 按 3.3 初始化数据库（模式 B 跳过，首启自动）

# 4) 启动
cd <OPS_DIR> && docker compose up -d --build
```

两份 compose 的选择：

| 文件 | 适用 |
|---|---|
| `deploy/docker-compose.shared-pg.yaml` | 主机已有共享 PG 容器与 `shared_pg` 网络（多业务系统共用一台 DB） |
| `deploy/docker-compose.db-standalone.yaml` | 独立服务器、无共享 PG；自带专用 postgres 容器，开箱即用 |

两份编排中的宿主挂载路径均写为 `<APP_DIR>` / `<OPS_DIR>` 约定值，落地时请核对 compose 文件内的挂载路径与实际目录一致。

### 4.2 日常版本更新

```bash
# 1) 开发机：从仓库导出指定版本快照
git archive --format=tar -o kids.tar.gz <分支或标签> -- kids/

# 2) 传到部署机并覆盖式解压（不动 data/ 与 .env）
scp kids.tar.gz <部署用户>@<部署机>:/tmp/
ssh <部署用户>@<部署机> 'cd <父目录> && tar xzf /tmp/kids.tar.gz --strip-components=1 -C kids'

# 3) 如有数据库变更：按 3.3 执行对应迁移 SQL（幂等，可重复执行）

# 4) 重启
docker restart kids-points-backend kids-points-nginx
```

要点：
- 静态文件（html/js/css/图片）由 nginx 直接挂载目录提供，**纯前端改动只需覆盖文件 + 刷新浏览器**（HTML 内引用带 `?v=N` 版本号，更新时 bump 版本号防缓存）。
- `server.py` 改动必须重启 backend 容器。
- compose 结构没变化时不需要 `docker compose up`，重启即可。

## 5. 启动与验证（每次部署后必做）

```bash
docker ps --format "{{.Names}} {{.Status}}" | grep kids        # 两容器均 Up
curl -s -o /dev/null -w "index %{http_code}\n"  "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/"
curl -s -o /dev/null -w "app.js %{http_code}\n" "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/js/app.js?v=<当前版本号>"
grep -o "app.js?v=[0-9]*" <APP_DIR>/index.html                # 版本号与源码一致
docker logs --since 30s kids-points-backend 2>&1 | tail -3     # 无启动报错
```

登录态 API 抽验（可选）：登录后取 session token 请求 `/api/pets`，确认返回包含 `stage`、`stageState`、`careNeed`、`nextLevelName` 字段（V3.3 契约）。

## 6. 常见问题

| 症状 | 原因 | 处理 |
|---|---|---|
| 页面样式/脚本没变化 | 浏览器缓存旧 `?v=N` 资源 | 强刷；确认 HTML 引用的版本号已 bump 且新文件已上传 |
| backend 起不来、日志 `connection refused` | 数据库容器未运行或 `.env` 口令不对 | `docker ps` 查 DB 容器；核对 `KIDS_PG_PASSWORD` |
| backend 日志 `permission denied for database` | 角色无该库 CONNECT 权限 | 重跑 `deploy/kids_schema_pg.sql` 中的授权段 |
| 第二次投喂被拒（"今天已经喂过啦"） | V3.3 每日投喂上限，按 `last_feed_date` 判定 | 预期行为，不是 bug |
| 某账号记录页为空 | 该账号名下确实没有流水（各账号数据隔离） | 换有数据的账号验证 |
| 上传头像失败 | 头像字段限 ≤64 字符；照片 base64 有大小限制 | 优先使用预设 SVG 头像 |
| 对外端口不通 | 路由器/防火墙未做端口映射或放行 | 检查主机防火墙与上游端口转发的目标 |
| 镜像拉取超时 | 无法直连 Docker Hub | 为 Docker 配置镜像加速源 |

## 7. 注意事项

1. **口令安全**：所有数据库口令只存在于 `<OPS_DIR>/.env`（权限 600），不进 Git、不进文档；默认管理员 `admin` 的初始口令首次登录后必须修改。
2. **数据库权限最小化**：业务角色 `kids` 只应有本库 DML 权限；建库脚本已按此编写，不要用超管账号跑业务。
3. **备份**：定期 `pg_dump` 业务库并异地留存；代码目录更新前先整目录打包备份（放应用目录之外）。
4. **升级顺序**：先覆盖代码，再跑迁移 SQL（均为幂等脚本），最后重启容器；回滚只需换回旧代码快照 + 重启（增量列只增不删，旧代码可兼容）。
5. **（可选加固）容器出站白名单**：`deploy/egress_guard.sh` + `deploy/kids-egress-guard.service` 限制 backend 容器只能访问数据库端口，阻断横向移动。脚本自带通用示例值，**真实网络参数写在 `/etc/kids/egress_guard.env`**（或 `EGRESS_CONF` 指定的路径，权限 600）——该文件在代码目录之外，不会被版本更新覆盖。systemd 单元里的脚本路径需改为你的实际部署路径。
6. **模式互斥**：共享 PG（模式 A）与内置 DB（模式 B）不能混用于同一实例；切换模式等于迁移数据库数据。
