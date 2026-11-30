# 儿童积分系统（kids）— 团队部署说明

**版本**：V3.3（源码 `VERSION` 文件、`CHANGELOG.md` 同步）
**适用读者**：接手部署 / 运维 / 二次开发的团队成员
**文档定位**：可直接照做的操作手册 + 需要团队先确认的事项清单。所有环境相关值一律写成占位符，未确认的信息不做假设。
**代码来源**：仓库 `kids/` 子目录（本文所述文件均在本仓库内）。

---

## 1. 系统概述

家庭/班级场景的儿童积分管理系统，四大功能：**赚积分（任务+家长审核入账）→ 兑换奖励 → 宠物养成进化 → 流水记录**，多账号数据在服务端按账号隔离。

| 组件 | 形态 | 说明 |
|---|---|---|
| 后端 `server.py` | 单文件 Python 服务 | 标准库 `http.server` 提供 API 与静态页；口令 PBKDF2-HMAC-SHA256（12 万次迭代）；会话有效期 30 天 |
| 前端 | 原生 HTML/CSS/JS，无框架、无构建 | 8 个页面：index / login / earn / redeem / pet / mine / history + error；由 nginx 直接挂载目录提供 |
| 数据库 | PostgreSQL（生产）/ SQLite（本地开发缺省） | 双模式由 `KIDS_DB` 切换 |
| 反向代理 | nginx（容器） | 唯一对外入口，兼做速率限制与安全头加固、敏感路径拦截 |

**两种部署模式，二选一，不可混用**：

| 模式 | 编排文件 | 适用 |
|---|---|---|
| A 共享数据库 | `deploy/docker-compose.shared-pg.yaml` | 主机上已有一个共享 PostgreSQL 容器与名为 `shared_pg` 的 Docker 网络，多业务系统共用一套 DB |
| B 内置数据库 | `deploy/docker-compose.db-standalone.yaml` | 独立机器、无共享 PG；自带 kids 专用 postgres 容器，开箱即用，不映射任何数据库端口 |

> 切换模式等于迁移数据库数据，不是改一行配置。

---

## 2. 部署前需要团队确认 / 补充的信息

以下项目**未由本次任务提供**，请逐项确认后填入 `【】`，再执行第 5 节。缺任何一项都可能返工。

| # | 待确认项 | 为什么需要 | 建议来源 |
|---|---|---|---|
| 1 | 目标机器与操作系统发行版及版本 | 决定包管理、防火墙方式、SELinux 处理 | 运维 |
| 2 | 目标机 Docker / compose 版本 | 是否满足 20.10+ 与 compose v2（`shared_pg` 外部网络、healthcheck 依赖此） | 运维 |
| 3 | **数据库模式选 A 还是 B** | 决定用哪份编排、是否需手工建库、是否需要 `shared_pg` 网络 | 架构/运维 |
| 4 | 若选模式 A：共享 PG 的容器名、已有网络名、超管口令保管方 | 建库脚本要在这个容器里执行 | 数据库负责人 |
| 5 | 代码目录 `<APP_DIR>` 与编排目录 `<OPS_DIR>` 的实际路径 | 两份 compose 内的挂载路径必须替换为真实值 | 运维 |
| 6 | 对外 HTTP 端口 `KIDS_HTTP_PORT` 的实际取值 | 编排默认值 8080，可能与机器上已有服务冲突 | 运维 |
| 7 | 是否提供域名与 HTTPS（证书来源） | 当前系统按 HTTP 设计；如需 HTTPS 或供小程序调用，涉及备案与证书，属额外工作量 | 负责人决策 |
| 8 | 数据库口令的生成与保管方式 | 只能存 `<OPS_DIR>/.env`（600），不进 Git、不进文档 | 数据库负责人 |
| 9 | 备份落点与保留天数 | 第 8 节备份策略需要具体目标（异地/共享盘/对象存储均未指定） | 运维 |
| 10 | 是否启用容器出站白名单加固（第 5.4 可选步骤） | 需要额外确定容器网段与 systemd 常驻服务 | 安全负责人 |
| 11 | 主仓地址与访问凭据由谁提供、团队成员如何取得 | 取源码与后续更新都依赖它 | 负责人 |
| 12 | 默认管理员 `admin` 首次改密的责任人，以及各使用账号由谁创建 | 系统自带默认口令，不改即形成风险 | 负责人 |
| 13 | 验证阶段使用的测试账号与验收标准 | 第 6 节验收需要可登录的账号 | 负责人 |

---

## 3. 依赖与环境要求

### 3.1 软件版本

| 依赖 | 要求 | 备注 |
|---|---|---|
| 操作系统 | Linux（同源于 Rocky/CentOS 8+、Ubuntu 20.04+ 的发行版） | 见第 2 节第 1 项确认结果；SELinux 需关闭或为容器放行 |
| Docker | 20.10+ | 需支持自定义 bridge 网络 + 静态 IP |
| docker compose | v2（`docker compose` 子命令形式） | 编排文件无 `version:` 字段，v1 的 `docker-compose` 不保证兼容 |
| PostgreSQL | 17+（模式 A 由主机已有实例提供；模式 B 用 `postgres:17` 镜像） | 建库脚本用到 PG 15+ 的默认权限语法 |
| Python | 3.11+ | **仅本地开发/迁移脚本需要**；容器方式部署时由镜像提供 |
| Python 包 | `psycopg2-binary`（仅连 PostgreSQL 时需要） | 生产镜像 `deploy/Dockerfile.backend` 已在构建时安装 |
| 镜像 | `python:3.11-slim`、`nginx:alpine`、（模式 B）`postgres:17` | 拉不到 Docker Hub 时需自备镜像加速源（第 2 节未确认） |

### 3.2 端口

| 端口 | 用途 | 是否对外 |
|---|---|---|
| `KIDS_HTTP_PORT`（编排默认 8080） | 用户浏览器访问的唯一入口（nginx） | 是，按第 2 节第 6 项确定 |
| 5566 | backend 在容器网络内的监听端口 | 否，仅 `expose` |
| 5432 | PostgreSQL | 否，模式 B 明确不映射宿主端口 |

### 3.3 目录规划（代码与编排分离）

| 目录 | 内容 |
|---|---|
| `<APP_DIR>/` | 应用源码 = 仓库 `kids/` 目录的完整内容；容器内挂载为 `/app`，同时只读挂载给 nginx 作静态根 |
| `<OPS_DIR>/` | `docker-compose.yaml`（从 `deploy/` 选一份复制）、`nginx.conf`（从 `deploy/nginx.conf` 复制）、`.env`（权限 600） |

> 分离的意义：覆盖代码不会破坏配置与数据。数据目录落在 `<APP_DIR>/data/`（模式 B 的 PG 数据目录），更新时**不要动 `data/` 与 `.env`**。

---

## 4. 配置参数说明

### 4.1 `<OPS_DIR>/.env`（权限必须 600）

| 键 | 必填 | 含义 |
|---|---|---|
| `KIDS_PG_PASSWORD` | 是 | 业务角色 `kids` 的数据库口令（backend 连库用） |
| `KIDS_PG_ROOT_PASSWORD` | 模式 B 必填 | 内置数据库超管口令（建库/迁移用）。模式 A 若超管口令在 DB 栈侧管理，可不写在本文件 |
| `KIDS_HTTP_PORT` | 否（默认 8080） | nginx 对外端口映射值，按第 2 节第 6 项填写 |

口令请生成强随机值，**不要提交进仓库、不要写进任何文档或聊天记录**。

### 4.2 backend 容器环境变量（两份编排内已声明）

| 变量 | 编排内默认 | 说明 |
|---|---|---|
| `KIDS_DB` | `postgres` | 数据库模式；缺省（不设）为 `sqlite`，仅供本地单机运行 |
| `PGHOST` / `PGPORT` | `pg` / `5432` | 数据库在 compose 网络内的主机名（模式 B 通过 aliases 提供 `pg`） |
| `PGDATABASE` / `PGUSER` | `kids` / `kids` | 专用库 + 最小权限角色 |
| `PGPASSWORD` | `${KIDS_PG_PASSWORD}` | 来自 `.env`；若未注入，代码里为空串，连库必然失败 |
| `PYTHONIOENCODING` | `utf-8` | 保证容器日志中文不出现乱码 |

### 4.3 代码内固定值（当前不可通过环境变量覆盖，改动需改代码）

| 位置 | 值 | 说明 |
|---|---|---|
| `server.py` `PORT` | 5566 | backend 自身监听端口；对外端口由 nginx 映射决定，两者不同 |
| `server.py` `LEGACY_USERNAME/PASSWORD` | `admin` / `admin123` | 历史数据归属的默认账号，**首次登录后必须改密**（第 2 节第 12 项） |
| `server.py` 进化阶梯 | `CARE_REQ=[5,12,22,35,50,68,90,115]`、`INTI_REQ=[40,100,180,280,400,550,730,940]` | 下一阶需照顾次数与亲密度**双线同时**达标 |
| `nginx.conf` | 限流 general 10r/s、api 5r/s、auth 30r/m，超限返 429；`client_max_body_size 1m` | 安全加固与常见扫描路径拦截，一般无需调整 |

### 4.4 可选加固：容器出站白名单（第 5.4 步）

`deploy/egress_guard.sh` 在主机 `DOCKER-USER` 链上建 `KIDS_EGRESS`，只放行 backend→数据库 5432 与 Docker 内置 DNS，其余容器出站一律丢弃。脚本内只带通用示例值，**真实网络参数写在代码目录之外的配置文件**：

| 变量 | 默认示例 | 含义 |
|---|---|---|
| `EGRESS_CONF` | `/etc/kids/egress_guard.env` | 参数文件路径（可用环境变量指定别的路径），该文件权限 600 |
| `BACKEND_APPNET` / `BACKEND_DBNET` | 172.29.0.10 / 172.30.0.10 | backend 在应用桥 / DB 网络上的 IP |
| `NGINX_IP` | 172.29.0.11 | nginx 在应用桥上的 IP |
| `PG_IP` | 172.30.0.2 | PostgreSQL 容器 IP |
| `APP_NET_GW` / `DB_NET_GW` | 172.29.0.1 / 172.30.0.1 | 两张桥的网关（Docker 内置 DNS 所在） |
| `BACKEND_PORT` | 5566 | nginx→backend 的转发端口 |

参数文件必须放在代码目录之外，否则下次覆盖代码时会被示例值替换，导致白名单失效。

---

## 5. 部署流程

### 5.1 首次部署（模式 A：共享数据库）

```bash
# 1) 取源码放入代码目录（仓库地址见第 2 节第 11 项）
git archive --format=tar -o kids.tar.gz main -- kids/
tar xf kids.tar.gz --strip-components=1 -C <APP_DIR>

# 2) 建编排目录
mkdir -p <OPS_DIR>
cp <APP_DIR>/deploy/docker-compose.shared-pg.yaml <OPS_DIR>/docker-compose.yaml
cp <APP_DIR>/deploy/nginx.conf <OPS_DIR>/nginx.conf
# 按 4.1 编写 <OPS_DIR>/.env 并执行 chmod 600 <OPS_DIR>/.env
# 核对 compose 内 <APP_DIR> / <OPS_DIR> 占位符已替换为真实路径

# 3) 初始化数据库（在共享 PG 容器内执行一次；脚本幂等，可重复执行）
docker exec -i <共享PG容器名> psql -U postgres < <APP_DIR>/deploy/kids_schema_pg.sql
# 若共享 PG 上还没有 kids 角色/库，脚本内含 CREATE ROLE / CREATE DATABASE 段

# 4) 启动
cd <OPS_DIR> && docker compose up -d --build
```

> 模式 A 前置条件：主机上已存在名为 `shared_pg` 的外部网络（编排中声明为 `external: true`）。不存在时 `docker compose up` 会直接报错——需先由数据库负责人创建该网络。

### 5.2 首次部署（模式 B：内置数据库）

```bash
git archive --format=tar -o kids.tar.gz main -- kids/
tar xf kids.tar.gz --strip-components=1 -C <APP_DIR>

mkdir -p <OPS_DIR>
cp <APP_DIR>/deploy/docker-compose.db-standalone.yaml <OPS_DIR>/docker-compose.yaml
cp <APP_DIR>/deploy/nginx.conf <OPS_DIR>/nginx.conf
# 按 4.1 编写 <OPS_DIR>/.env（此处 KIDS_PG_ROOT_PASSWORD 必填）并 chmod 600

cd <OPS_DIR> && docker compose up -d --build
# 数据库无需手工初始化：postgres 容器首次启动自动执行 deploy/pg-init/01-init.sh
# 初始化完成的标志：docker logs kids-points-db 出现 KIDS_PG_INIT_DONE
```

### 5.3 日常版本更新

```bash
# 1) 开发机导出指定版本快照
git archive --format=tar -o kids.tar.gz <分支或标签> -- kids/

# 2) 传输并覆盖式解压（不动 data/ 与 .env）
scp kids.tar.gz <部署用户>@<部署机>:/tmp/
ssh <部署用户>@<部署机> 'cd <父目录> && tar xf /tmp/kids.tar.gz --strip-components=1 -C kids'

# 3) 若本次含数据库变更：执行增量迁移（均为幂等脚本，可重复执行）
docker exec -i <DB容器名> psql -U postgres -d kids < <APP_DIR>/deploy/pg_migrate_<版本>.sql

# 4) 重启
docker restart kids-points-backend kids-points-nginx
```

要点：

- 纯前端改动（html/js/css/图片）：覆盖文件即可，**backend 不需重启**；但必须 bump HTML 里的资源版本号（当前 `app.js?v=26`、`dataManager.js?v=13`、`styles.css?v=14`、`auth.js?v=1`、`login.js?v=1`），否则浏览器仍用旧缓存。
- `server.py` 或 `deploy/` 内后端相关改动：**必须**重启 backend 容器。
- 编排结构没变化时不需要 `docker compose up`，`docker restart` 即可。
- 历史数据从 SQLite 迁 PostgreSQL 才需 `deploy/migrate_sqlite_to_pg.py`（口令从环境变量读取，脚本内不写口令）。

### 5.4 （可选）启用容器出站白名单

```bash
# 1) 写参数文件（600），路径可用 EGRESS_CONF 指定
mkdir -p /etc/kids && vi /etc/kids/egress_guard.env && chmod 600 /etc/kids/egress_guard.env

# 2) 手动执行一次，核对输出的规则表与预期一致
bash <APP_DIR>/deploy/egress_guard.sh

# 3) 常驻：复制 systemd 单元到 /etc/systemd/system/，把 ExecStart 路径改为真实脚本路径
systemctl daemon-reload && systemctl enable --now kids-egress-guard && systemctl is-active kids-egress-guard
```

启用后务必重跑第 6 节验证——白名单误拦的典型症状是 backend 日志 `connection refused` / 应用 502。

---

## 6. 启动与验证（每次部署后必做）

```bash
# 1) 容器状态
docker ps --format "{{.Names}} {{.Status}}" | grep kids        # 应全部 Up（模式 B 三个容器）

# 2) 静态资源可达（端口取 .env 的 KIDS_HTTP_PORT）
curl -s -o /dev/null -w "index  %{http_code}\n" "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/"
curl -s -o /dev/null -w "login  %{http_code}\n" "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/login.html"
curl -s -o /dev/null -w "app.js %{http_code}\n" "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/js/app.js?v=26"
curl -s -o /dev/null -w "css    %{http_code}\n" "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/styles.css?v=14"

# 3) 版本号与源码一致（防止只改了 HTML 版本号却没传新文件）
grep -oE "(app|dataManager)\.js\?v=[0-9]+" <APP_DIR>/index.html

# 4) 后端日志无报错
docker logs --since 30s kids-points-backend 2>&1 | tail -5

# 5) 敏感路径必须被拦截（应返回 444 / 连接被拒）
curl -s -o /dev/null -w "data %{http_code}\n"  "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/data/points.db"
curl -s -o /dev/null -w "py   %{http_code}\n"  "http://127.0.0.1:${KIDS_HTTP_PORT:-8080}/server.py"
```

**功能冒烟（需第 2 节第 13 项确认的测试账号）**

| 检查 | 期望 |
|---|---|
| 登录 | 成功进入；默认 `admin/admin123` 登录后立即改密 |
| API 契约（V3.3） | 登录后请求 `/api/pets`，返回含 `stage`、`stageName`、`stageState`、`careNeed`、`intiNeed`、`nextLevel`、`nextLevelName` |
| 宠物进度卡 | 页面显示双进度条与"还差 N 次照顾 / M 点亲密"；等级与阶段名、形象图一致（共 9 阶） |
| 投喂上限 | 同日第二次投喂被拒，提示"今天已经喂过啦，每天限喂 1 次"——**预期行为，不是缺陷** |
| 记录页 | 分类含 收入 / 支出 / 宠物；切到别的账号只能看到该账号自己的流水 |

---

## 7. 常见问题排查

| 症状 | 可能原因 | 处理 |
|---|---|---|
| 页面样式/脚本没有变化 | 浏览器缓存旧 `?v=N` 资源；或只 bump 了版本号却没上传新文件 | 强刷；核对第 6 节第 3 步的版本号比对结果 |
| `docker compose up` 报网络不存在（模式 A） | `shared_pg` 外部网络未创建 | 由数据库负责人创建该网络，或改用模式 B |
| backend 起不来，日志 `connection refused` | 数据库容器未运行 / `.env` 口令不对 / `PGPASSWORD` 未注入 | `docker ps` 查 DB 容器；核对 `KIDS_PG_PASSWORD` 与 compose 的 `${KIDS_PG_PASSWORD}` 传递 |
| 日志 `permission denied for database` | 角色缺少该库 CONNECT 或表权限 | 重跑 `deploy/kids_schema_pg.sql` 的 GRANT 段（幂等） |
| 模式 B 数据库起不来、初始化未完成 | 数据目录已有旧数据导致 initdb 跳过 | 确认 `<APP_DIR>/data/pg` 是否为空；首次部署必须为空目录 |
| PG 18 及以上镜像数据目录异常 | 新版镜像数据目录约定为 `/home/postgres/pgdata`，不是 `/var/lib/postgresql/data` | 按现有编排挂载 `/home/postgres/pgdata`；若自行改镜像需同步 |
| 静态 IP 冲突、compose 报 address already in use | 机器上已有网络占用 172.29/172.30 网段 | 调整编排内网段与静态 IP，并同步更新第 4.4 的白名单参数 |
| 对外端口打不通 | 防火墙未放行，或 `KIDS_HTTP_PORT` 与预期不一致，或上游未做端口转发 | 检查主机防火墙、`.env` 端口值、上游转发目标 |
| 启用白名单后应用 502 / backend 连不上库 | 白名单参数与实际容器 IP 不符 | 核对 `/etc/kids/egress_guard.env` 与 `docker inspect` 的实际 IP；脚本已备份旧版便于回退 |
| 镜像拉取超时 | 无法直连 Docker Hub | 为 Docker 配置镜像加速源（第 2 节未确认项） |
| 记录页为空 | 该账号名下确实没有流水（各账号隔离） | 换有数据的账号验证，不是数据丢失 |
| 头像上传失败 | 头像字段限 ≤64 字符；照片 base64 受 nginx `client_max_body_size 1m` 限制 | 优先使用 `img/avatars/` 内 14 个预设 SVG 头像 |
| 中文在容器日志里乱码 | 缺 `PYTHONIOENCODING=utf-8` | 确认编排内该变量存在 |

---

## 8. 回滚与维护注意事项

**维护**

1. **备份**：定期 `pg_dump` 业务库并异地留存（落点与保留期见第 2 节第 9 项）；覆盖代码目录前先整目录打包备份，备份放在代码目录之外。
2. **升级顺序**：覆盖代码 → 执行增量迁移 SQL（幂等）→ 重启容器 → 跑第 6 节验证。
3. **账号安全**：默认 `admin` 初始口令必须改；口令只存在于 `<OPS_DIR>/.env`（600），不进 Git、不进文档、不进聊天记录。数据库角色 `kids` 只应有本库 DML 权限，不要用超管账号跑业务。
4. **前端版本号纪律**：改 `js/`、`styles.css` 必须同时 bump HTML 中的 `?v=N`，否则线上看起来"改了没生效"。
5. **模式互斥**：共享数据库与内置数据库不能混用于同一实例；切换模式要按数据迁移对待。

**回滚**

1. 增量迁移脚本只增列不删列，旧代码可兼容新库结构——**回滚通常只需换回旧代码快照 + 重启**：
   ```bash
   git archive --format=tar -o kids-<旧版本>.tar.gz <旧标签> -- kids/
   # 覆盖解压到 <APP_DIR> 后：
   docker restart kids-points-backend kids-points-nginx
   ```
2. 只有破坏性 DDL（删列 / 改类型）才需要先恢复数据库备份再回滚代码。
3. 回滚后仍要跑第 6 节全部验证，并留意前端版本号需一并回退（否则浏览器缓存的新资源与旧代码不匹配）。
4. 编排文件变更（网络、静态 IP、端口）属于结构性变更，回滚需回到旧编排并 `docker compose up -d`，比代码回滚影响更大——建议此类变更单独安排窗口。

---

## 附录：相关文件清单

| 文件 | 用途 |
|---|---|
| `VERSION` / `CHANGELOG.md` / `README.md` | 版本、变更记录、项目说明与规则（README 首部有 V3.3 更新说明） |
| `DEPLOY.md` | 通用部署文档（与本说明同源，本说明为团队同步版，多了待确认清单与排查表） |
| `deploy/docker-compose.shared-pg.yaml` / `db-standalone.yaml` | 模式 A / B 编排 |
| `deploy/nginx.conf` | 反向代理与安全加固配置 |
| `deploy/Dockerfile.backend` | 后端镜像（`python:3.11-slim` + `psycopg2-binary`） |
| `deploy/kids_schema_pg.sql` | 建角色/库/表 + 最小权限 GRANT（幂等） |
| `deploy/pg-init/01-init.sh` | 模式 B 容器首启自动初始化 |
| `deploy/pg_migrate_*.sql` | 增量迁移（幂等） |
| `deploy/migrate_sqlite_to_pg.py` | 旧 SQLite 数据搬迁 |
| `deploy/egress_guard.sh` + `kids-egress-guard.service` | 可选出站白名单加固 |
| `deploy/push-github.sh` / `push-github-api.py` | 维护者用的仓库同步脚本（团队成员部署时不需要） |
