# 儿童积分系统（kids）版本记录

当前稳定版：**V3.3**（2026-11-26）· 分支 `main`

版本号同步位置：本文件、`VERSION` 文件、`README.md` 首部。

---

## V3.3 — 2026-11-26（稳定版）

发布范围：V3.1 之后合入 main 的全部 kids 改动。

### 新增
- **九阶 AI 进化形象**：`img/pet/stages/stage1-9.png` 透明底形象图，每阶一张真图，按等级自动换图并按阶缩放，配套 idle/bounce/happy/peek 动画
- **进化进度显示**：宠物页新增进化进度卡（照顾 + 亲密双进度条、"还差 N 次照顾 / M 点亲密"提示、满级显示）；API 新增 `careNeed` / `intiNeed` / `nextLevel` / `nextLevelName` / `careReq` / `intiReq` 字段
- **9 状态 ↔ 9 阶段一一对应**：新增 `PET_STAGE_STATES` 九阶专属状态（安睡中 / 初醒 / 萌新期 / 快长个 / 活蹦乱跳 / 绽放期 / 试翼中 / 龙形初显 / 至高传说），服务端 `assert` 硬锁数量 = 9；API 输出 `stage` / `stageName` / `stageState` / `stageIcon` / `stageText`，头像图、阶段名、状态、进度卡四处同源取值，杜绝错位
- **每日投喂上限 1 次**：服务端按 `pets.last_feed_date` 拦截（含前端食物按钮禁用与本地回退同规则），防止刷亲密
- **记录页「🐾 宠物」分类**：类型筛选新增宠物分类（按流水 reason 识别喂养/抚摸/买装扮，不改数据库类型、不破坏积分统计口径）
- **14 个预设卡通头像**：`img/avatars/` 6 卡通人物 + 8 小动物（SVG 矢量），头像选择器由 `AVATAR_PRESETS` 动态生成；新宝贝默认头像 `kid_boy.svg`

### 变更
- **宠物进化难度 V3.2**：取消旧"每 5 次照顾或每 30 点亲密即升阶（取快）"，改为九段递增阶梯 `CARE_REQ=[5,12,22,35,50,68,90,115]` + `INTI_REQ=[40,100,180,280,400,550,730,940]`，**双线均达标才进化**；满级全程约 115 次照顾 / 940 亲密
- 原 5 档心情文案不再作为主"状态"展示，降级为饥饿/躲藏时的后缀提示（心情仍驱动动画与躲藏行为）
- 宠物页默认选中第一个宝贝并正常展示宠物

### 移除
- 死代码：`_pet_growth_update()`、`petCare()`、`kidAvatarText()`、`MOOD_EMOJI` / `MOOD_TEXT`、旧吉祥物 `mascot.png` 叠加件方案、V1 遗留样式一批
- 过时部署编排 `deploy/docker-compose.yaml`（旧环境路径版，已被现行部署文件取代）；`docker-compose.standalone.yaml` 更名为 `docker-compose.db-standalone.yaml` 并标注适用条件

### 数据库
- `pets` 表新增列 `last_feed_date TEXT NOT NULL DEFAULT ''`（SQLite 自动迁移 + `deploy/kids_schema_pg.sql` 同步）

---

## V3.1 — 2026-11-19

- SQLite → PostgreSQL 后端（共享 PG 容器接入，最小权限角色 `kids`），多账号数据隔离

## V2.1 — 2026-11-18

- 赚积分 / 兑换页默认选中第一个宝贝（SQLite 时代快照标签）
