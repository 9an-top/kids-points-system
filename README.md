# 儿童积分系统（kids）

家庭儿童积分管理系统：赚积分、兑换奖励、宠物养成进化，多账号数据隔离。

> 当前稳定版本：**V3.3**（版本历史见 `CHANGELOG.md`，Git 标签 `V3.3`）
> 部署与运维请先读 **[DEPLOY.md](DEPLOY.md)**（通用部署文档：前提 / 配置 / 步骤 / 验证 / 常见问题）。

---

## V3.3 更新说明（新成员必读）

完整逐版记录见 `CHANGELOG.md`，这里只讲 V3.3 相对上一稳定版 V3.1 的核心变化和上手要点。

**主要变更**

| 主题 | 变化 |
|---|---|
| 宠物进化形象 | 九阶各一张透明底形象图（`img/pet/stages/stage1-9.png`），按等级自动换图并带动画 |
| 进化难度 | 取消旧"每 5 次照顾或每 30 点亲密即升阶"，改为九段阶梯 `CARE_REQ=[5..115]` + `INTI_REQ=[40..940]`，**照顾次数与亲密度双线均达标才进化** |
| 进度显示 | 宠物页新增进化进度卡（双进度条 + "还差 N 次照顾 / M 点亲密"）；API 新增 `careNeed` / `intiNeed` / `nextLevel` / `nextLevelName` / `careReq` / `intiReq` |
| 状态体系 | 宠物状态改为 9 个阶段专属状态（安睡中…至高传说），与 Lv.1–9 一一对应（服务端 `assert` 锁数）；API 输出 `stage` / `stageName` / `stageState` 等字段；旧 5 档心情文案降级为饥饿/躲藏后缀提示 |
| 投喂规则 | **每日投喂上限 1 次**（服务端按 `pets.last_feed_date` 拦截，前端同步禁用） |
| 记录页 | 类型筛选新增「🐾 宠物」分类（按流水 reason 识别，不改数据库类型、不影响积分统计） |
| 头像 | 新增 14 个预设卡通头像（`img/avatars/`，SVG），新宝贝默认 `kid_boy.svg` |

**使用方式注意事项**

- 同一天第二次投喂会收到"今天已经喂过啦"——这是 V3.3 预期行为，不是 bug（见 DEPLOY.md 常见问题）。
- 满级（Lv.9）约需 115 次照顾 + 940 亲密度，靠每天免费喂水也能慢速累积，喂养主要买的是速度与饱食度。
- 前端"状态"一词现在指阶段状态（恒为 9 个之一），不再指心情。

**兼容 / 升级信息**

- 数据库：`pets` 表新增列 `last_feed_date TEXT NOT NULL DEFAULT ''`。升级到 V3.3 前需确认目标环境已执行该列（新环境直接用 `deploy/kids_schema_pg.sql` 建表即含）。
- 回滚兼容：该列只增不删，回滚到 V3.1/V3.2 代码无需动数据库。
- API 契约：登录态下 `/api/pets` 返回新增字段；旧字段全部保留，老客户端不受影响。
- 部署方式自 V3.3 起统一为 DEPLOY.md 的标准流程（`git archive` 导出 → 覆盖 → 重启）。

---

## 1. 功能概览

| 模块 | 说明 |
|---|---|
| 赚积分 | 家长发布任务，孩子完成打卡赚取积分，家长审核 |
| 兑换 | 积分兑换奖励，扣减流水记录 |
| 宠物养成 | 积分购买食物投喂宠物；照顾次数 + 亲密度双线驱动 Lv.1–9 九阶进化，每阶独立形象与状态 |
| 记录 | 全部积分流水，按 收入 / 支出 / 宠物 分类筛选，各账号数据隔离 |

## 2. 技术栈与架构

```
浏览器 ──▶ nginx 容器（唯一入口）──▶ backend 容器（Python 标准库 HTTP 服务）
                                         │
                                         └──▶ PostgreSQL（共享库或内置容器，二选一）
```

| 层 | 技术 |
|---|---|
| 前端 | 原生 HTML / CSS / JavaScript（ES6+，无框架、无构建步骤） |
| 后端 | 单文件 `server.py`，Python 3.11 标准库 HTTP 服务；PG 模式下唯一第三方依赖为 `psycopg2` |
| 数据库 | PostgreSQL 17+（生产）；SQLite（仅本地开发单机模式，`KIDS_DB` 缺省即启用） |
| 部署 | Docker + docker compose（nginx + backend 两容器） |

## 3. 目录结构

| 路径 | 内容 |
|---|---|
| `server.py` | 后端全部逻辑（路由、API、DB 访问） |
| `index.html` 等 | 登录 / 主页 / 赚积分 / 兑换 / 宠物 / 记录 / 我的 各页面 |
| `js/` | 前端脚本（app.js 主控、dataManager.js 数据层、apiClient.js、auth.js 等） |
| `styles.css` | 全部样式 |
| `img/` | 静态图片；`img/pet/stages/` 九阶宠物形象、`img/avatars/` 预设头像 |
| `deploy/` | 部署编排：Dockerfile、compose（共享 PG 版 / 内置 DB 版）、nginx.conf、建库与迁移 SQL、初始化脚本、出站白名单脚本 |
| `DEPLOY.md` / `DEPLOY-TEAM.md` | 通用部署文档 / 团队同步版部署说明（含待确认清单、排查表、回滚细则） |
| `data/` | 仅本地开发 SQLite 数据库落在这里；生产用 PG，不产生本地库文件 |

## 4. 本地快速启动（本地开发）

```bash
# 零依赖起步：Python 3.11+，SQLite 模式（数据落在 data/）
python server.py
# 浏览器访问 http://127.0.0.1:5566
```

- 首次启动自动建库建表，并创建默认管理员账号（见第 6 节末尾说明，**首次登录后立即改密**）。
- 接 PostgreSQL 本地跑：设环境变量 `KIDS_DB=postgres`、`PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD` 后用同一命令启动即可（需 `pip install psycopg2-binary`）。

## 5. 核心概念与规则

**积分**
- 孩子完成任务赚积分（家长审核入账），兑换奖励扣积分；全部流水可在记录页按 收入 / 支出 / 宠物 分类查看。
- 每个账号只看到自己名下的数据（服务端按账号隔离）。

**宠物养成**
- 宠物属性：**等级 Lv.1–9**、**照顾次数**（喂养 + 喂水计 1 次）、**亲密度**、**饱食度**。
- 进化规则：达到下一阶需**照顾次数与亲密度双线同时达标**（阶梯常量 `CARE_REQ=[5,12,22,35,50,68,90,115]`、`INTI_REQ=[40,100,180,280,400,550,730,940]`，定义在 `server.py`）。
- 投喂：食物消耗积分；**每天限喂 1 次**；喂水免费；抚摸 +10 积分转化 +2 亲密。
- 9 个阶段状态与 9 个等级一一对应（安睡中 / 初醒 / 萌新期 / 快长个 / 活蹦乱跳 / 绽放期 / 试翼中 / 龙形初显 / 至高传说），服务端硬校验数量，形象、名称、状态、进度四处同源取值。
- 进化不吃积分，积分买的是速度（食物）。

## 6. API 概览（服务端 `server.py`，JSON）

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/login` | POST | 登录（口令服务端哈希校验，返回 session token） |
| `/api/logout` | POST | 登出 |
| `/api/children` | GET/POST/PUT | 宝贝列表与增改 |
| `/api/tasks` | GET/POST/PUT | 任务（赚积分） |
| `/api/redeem` | GET/POST | 兑换项与兑换 |
| `/api/pets` | GET/POST | 宠物状态与投喂/抚摸（V3.3 起返回 `stage`/`stageName`/`stageState`/`careNeed`/`nextLevelName` 等） |
| `/api/records` | GET | 流水记录 |
| `/api/avatar` | POST | 设置头像（预设头像路径或 ≤64 字符标识） |

默认管理员：`admin / admin123`（**首次登录后立即改密**）。

## 7. 数据库

- 生产使用 PostgreSQL（共享库或内置容器均可，见 DEPLOY.md）；本地开发可用 SQLite（缺省）。
- 建库建表：`deploy/kids_schema_pg.sql`（幂等，含角色/库/表/GRANT，最小权限角色 `kids` 仅 DML）。
- 增量迁移：`deploy/pg_migrate_*.sql`（幂等脚本，可重复执行）。
- 历史数据搬迁：`deploy/migrate_sqlite_to_pg.py`（仅从旧 SQLite 迁移时用到）。
