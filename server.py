#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""儿童积分兑换系统 - 后端服务器（SQLite / PostgreSQL 双模式）

KIDS_DB=postgres 时使用共享 PostgreSQL（容器主机名 pg:5432），
以最小权限角色 kids（仅 DML）连接；默认使用本地 SQLite（data/points.db）。
"""
import datetime
import hashlib
import json
import os
import re
import secrets
import sqlite3
import mimetypes
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse

# ==================== 配置 ====================
DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')
DB_PATH = os.path.join(DATA_DIR, 'points.db')
PORT = 5566

# ==================== 账号配置 ====================
# 密码哈希迭代次数（PBKDF2-HMAC-SHA256）
PBKDF2_ITER = 120_000
# 会话有效期（天）
SESSION_DAYS = 30
# 历史数据归属账号：旧版单用户数据迁移时自动创建，首次登录后请及时修改密码
LEGACY_USERNAME = "admin"
LEGACY_PASSWORD = "admin123"
# 用户名/密码长度限制
USERNAME_MIN, USERNAME_MAX = 3, 24
PASSWORD_MIN, PASSWORD_MAX = 6, 64

os.makedirs(DATA_DIR, exist_ok=True)


# ==================== 数据库工具（SQLite / PostgreSQL 双模式） ====================

# KIDS_DB=postgres 时连接共享 PostgreSQL（容器主机名 pg:5432，最小权限角色 kids）；
# 默认使用本地 SQLite（data/points.db），供本地 file:// 与离线调试。
DB_MODE = os.environ.get("KIDS_DB", "sqlite").strip().lower()
IS_PG = DB_MODE == "postgres"

PG_CONF = {
    "host": os.environ.get("PGHOST", "pg"),
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "kids"),
    "user": os.environ.get("PGUSER", "kids"),
    "password": os.environ.get("PGPASSWORD", ""),
}

# 各表主键：用于把 INSERT OR REPLACE 改写为 PG 的 ON CONFLICT ... DO UPDATE
_PG_TABLE_PK = {
    "users": ["id"], "sessions": ["token"], "kids": ["id"], "transactions": ["id"],
    "rewards": ["id"], "custom_rewards": ["id"], "pets": ["id"],
    "id_counters": ["entity"], "settings": ["user_id", "key"],
}


def _pg_rewrite(sql):
    """把 SQLite 方言 SQL 改写为 PostgreSQL，并判断是否需要 RETURNING id 取 lastrowid。"""
    s = sql.strip().rstrip(";")
    if s.upper() == "BEGIN":
        # psycopg2 默认已在事务中，BEGIN 空实现，依赖后续 commit/rollback
        return "SELECT 1", False
    returning_id = False

    m = re.match(r"(?is)^INSERT\s+OR\s+IGNORE\s+INTO\s+(\w+)\s*\(([^)]*)\)(.*)$", s)
    if m:
        tbl, cols, rest = m.group(1), m.group(2), m.group(3)
        s = "INSERT INTO %s (%s)%s ON CONFLICT DO NOTHING" % (tbl, cols, rest)
    else:
        m = re.match(r"(?is)^INSERT\s+OR\s+REPLACE\s+INTO\s+(\w+)\s*\(([^)]*)\)(.*)$", s)
        if m:
            tbl, cols, rest = m.group(1), m.group(2), m.group(3)
            pk = _PG_TABLE_PK.get(tbl.lower(), [])
            collist = [c.strip() for c in cols.split(",")]
            assign = [c for c in collist if c.lower() not in {p.lower() for p in pk}]
            if pk and assign:
                sets = ", ".join("%s=EXCLUDED.%s" % (c, c) for c in assign)
                s = "INSERT INTO %s (%s)%s ON CONFLICT (%s) DO UPDATE SET %s" % (
                    tbl, cols, rest, ", ".join(pk), sets)
            elif pk:
                s = "INSERT INTO %s (%s)%s ON CONFLICT (%s) DO NOTHING" % (
                    tbl, cols, rest, ", ".join(pk))
            else:
                s = "INSERT INTO %s (%s)%s" % (tbl, cols, rest)

    # username=? COLLATE NOCASE  →  LOWER(username)=LOWER(?)
    s = re.sub(r"(?i)\b(\w+)\s*=\s*\?\s+COLLATE\s+NOCASE", r"LOWER(\1)=LOWER(?)", s)

    # custom_tasks 的 INSERT 需要回取自增 id 作为 lastrowid
    if re.search(r"(?i)^INSERT\s+INTO\s+custom_tasks\b", s) and "RETURNING" not in s.upper():
        s += " RETURNING id"
        returning_id = True

    # 参数占位符 ? → %s（这些 SQL 中字面量不含 ?，可安全整体替换）
    s = s.replace("?", "%s")
    return s, returning_id


class _PgRow:
    """兼容 sqlite3.Row：同时支持 dict(r)、r["col"]、r[0]。"""
    __slots__ = ("_map", "_cols")

    def __init__(self, cols, values):
        self._cols = cols
        self._map = dict(zip(cols, values))

    def keys(self):
        return self._map.keys()

    def __getitem__(self, k):
        if isinstance(k, int):
            return self._map[self._cols[k]]
        return self._map[k]

    def __contains__(self, k):
        return k in self._map


class _PgCursor:
    def __init__(self, cur, lastrowid=None):
        self._cur = cur
        self.lastrowid = lastrowid

    @property
    def rowcount(self):
        return self._cur.rowcount

    def _cols(self):
        return [d[0] for d in self._cur.description] if self._cur.description else []

    def fetchone(self):
        r = self._cur.fetchone()
        if r is None:
            return None
        return _PgRow(self._cols(), r)

    def fetchall(self):
        cols = self._cols()
        return [_PgRow(cols, r) for r in self._cur.fetchall()]


class _PgConn:
    """psycopg2 连接的轻量包装：暴露与 sqlite3 一致的 execute/commit/rollback/close。"""

    def __init__(self, pg):
        self._pg = pg

    def execute(self, sql, params=None):
        real_sql, need_id = _pg_rewrite(sql)
        pcur = self._pg.cursor()
        pcur.execute(real_sql, tuple(params) if params else ())
        lastrowid = None
        if need_id and pcur.rowcount > 0:
            row = pcur.fetchone()
            if row:
                lastrowid = row[0]
        return _PgCursor(pcur, lastrowid)

    def executemany(self, sql, seq_of_params):
        for params in seq_of_params:
            self.execute(sql, params)

    def commit(self):
        self._pg.commit()

    def rollback(self):
        self._pg.rollback()

    def close(self):
        self._pg.close()


def get_db():
    """获取数据库连接（PG 或 SQLite）。"""
    if IS_PG:
        import psycopg2
        pg = psycopg2.connect(**PG_CONF)
        return _PgConn(pg)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


# ==================== 建表 & 迁移 ====================

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS kids (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT '👶',
    total_points INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    kid_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('earn','redeem')),
    points INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    date TEXT NOT NULL,
    timestamp TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS rewards (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '🎁',
    points INTEGER NOT NULL DEFAULT 0,
    category TEXT DEFAULT '',
    description TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS custom_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '✨',
    reason TEXT NOT NULL DEFAULT '',
    points INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS custom_rewards (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '🎁',
    points INTEGER NOT NULL DEFAULT 0,
    description TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS id_counters (
    entity TEXT PRIMARY KEY,
    last_id INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settings (
    user_id TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL,
    value TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS pets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    kid_id TEXT NOT NULL,
    name TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT '🐣',
    feed_count INTEGER NOT NULL DEFAULT 0,
    water_count INTEGER NOT NULL DEFAULT 0,
    last_water_date TEXT NOT NULL DEFAULT '',
    last_purr_date TEXT NOT NULL DEFAULT '',
    last_feed_date TEXT NOT NULL DEFAULT '',
    intimacy INTEGER NOT NULL DEFAULT 0,
    satiety INTEGER NOT NULL DEFAULT 80,
    last_settle TEXT NOT NULL DEFAULT '',
    last_care TEXT NOT NULL DEFAULT '',
    max_level INTEGER NOT NULL DEFAULT 1,
    diary TEXT NOT NULL DEFAULT '[]',
    paused_until TEXT NOT NULL DEFAULT '',
    den_owned TEXT NOT NULL DEFAULT '[]',
    den_current TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT ''
);
"""

# 需要按用户隔离的数据表
USER_SCOPED_TABLES = ["kids", "transactions", "pets", "custom_tasks", "custom_rewards", "settings"]

# 宠物系统常量：每次喂养消耗积分 / 每日抚摸奖励积分 / 最高等级
FEED_COST = 10
PURR_REWARD = 10
MAX_LEVEL = 9

# ---------- 宠物 2.0：状态引擎常量 ----------
# 食物三档：id -> (名称, emoji, 价格, 饱食回复)
PET_FOODS = {
    "snack":  ("小零食", "🍎", 5, 15),
    "meal":   ("营养餐", "🍖", 10, 30),
    "feast":  ("豪华大餐", "🍱", 20, 60),
}
# 装扮商店：id -> (名称, emoji, 价格)
PET_DENS = {
    "basket":  ("暖阳草窝", "🧺", 60),
    "igloo":   ("西瓜小冰屋", "🍉", 120),
    "castle":  ("云朵城堡", "🏰", 240),
    "spaceship": ("星际飞船", "🚀", 400),
}
EARN_INTIMACY = 2         # 每笔赚分流水 → 亲密度+2
DAILY_DECAY = 20          # 每过一天未照顾，饱食衰减（暂停模式免衰减）
SATIETY_FEED = 15         # 喂养回复饱食（食物档位另算）
SATIETY_WATER = 5         # 免费喂水回复
SATIETY_PURR = 8          # 抚摸回复
DIARY_MAX = 40            # 成长日记最多保留条数

# ---------- 进化难度阶梯（V3.2：越高阶越难，照顾次数与亲密度双线取先达者） ----------
# CARE_REQ[i] / INTI_REQ[i] = 升到 Lv(i+2) 所需的 累计照顾次数 / 累计亲密度
CARE_REQ = [5, 12, 22, 35, 50, 68, 90, 115]     # Lv2..Lv9
INTI_REQ = [40, 100, 180, 280, 400, 550, 730, 940]

# 进化九阶（与前端 PET_STAGE_NAMES 一致，共且仅共 9 阶）
PET_STAGE_NAMES = ["神秘蛋", "破壳新生", "幼年小可爱", "成长中", "元气满满",
                   "华丽绽放", "展翅翱翔", "小神龙", "传说神龙"]

# 九阶专属状态：与 Lv.1..Lv.9 一一对应（索引 i = 等级-1），有且仅有 9 个，不重复不缺位
PET_STAGE_STATES = [
    {"icon": "🥚", "name": "安睡中",   "text": "蛋里传来轻微的呼噜声，正在安静孵化"},
    {"icon": "🐣", "name": "初醒",     "text": "刚刚破壳，正好奇地打量这个世界"},
    {"icon": "🍼", "name": "萌新期",   "text": "蹒跚学步，最爱黏着你撒娇"},
    {"icon": "🌱", "name": "快长个",   "text": "食欲旺盛，每天都在悄悄长大"},
    {"icon": "⚡", "name": "活蹦乱跳", "text": "精力充沛，一刻也闲不下来"},
    {"icon": "🌸", "name": "绽放期",   "text": "毛发焕然一新，漂亮得发光"},
    {"icon": "🪽", "name": "试翼中",   "text": "翅膀日渐有力，随时想飞给你看"},
    {"icon": "🔥", "name": "龙形初显", "text": "小神龙雏形已现，气势不凡"},
    {"icon": "👑", "name": "至高传说", "text": "终极形态！荣耀与温柔的化身"},
]
assert len(PET_STAGE_NAMES) == len(PET_STAGE_STATES) == MAX_LEVEL == 9


def _pet_stage_state(lvl):
    """等级 → 阶段状态（越界自动夹取到 1..9，任何情况下都返回合法状态）。"""
    i = min(max(int(lvl), 1), MAX_LEVEL) - 1
    return PET_STAGE_STATES[i]


def _pet_mood(satiety, days_idle, paused):
    """心情：0 躲起来(冷落≥4天 或 彻底断粮) / 1 无精打采 / 2 普通 / 3 开心 / 4 超级开心
    days_idle = 距最近一次照顾的天数；暂停模式保底"普通"、免躲起来。"""
    if not paused:
        if days_idle >= 4 or satiety <= 0:
            return 0
    if satiety >= 75:
        return 4 if days_idle <= 1 else 3
    if satiety >= 45:
        return 3 if days_idle <= 2 else 2
    if satiety >= 20:
        return 2 if (paused or days_idle <= 2) else 1
    return 1


def _pet_level(intimacy, care_count):
    """V3.2 难度：升到下一阶需 照顾次数 与 亲密度 双线同时达标，封顶 9。"""
    lvl = 1
    while lvl <= MAX_LEVEL - 1 and care_count >= CARE_REQ[lvl - 1] and intimacy >= INTI_REQ[lvl - 1]:
        lvl += 1
    return lvl


def _pet_progress(intimacy, care_count):
    """当前等级与升级进度。返回 dict：level / next / careNeed / intiNeed / nextName。"""
    lvl = _pet_level(intimacy, care_count)
    if lvl >= MAX_LEVEL:
        return {"level": lvl, "next": None, "careNeed": 0, "intiNeed": 0, "nextName": ""}
    return {
        "level": lvl,
        "next": lvl + 1,
        "careNeed": max(0, CARE_REQ[lvl - 1] - care_count),
        "intiNeed": max(0, INTI_REQ[lvl - 1] - intimacy),
        "nextName": PET_STAGE_NAMES[min(lvl, len(PET_STAGE_NAMES) - 1)],
    }


def _pet_settle(pet, today):
    """服务端按天追赶结算（打开页面/操作时惰性触发，防本机改时间作弊）。
    返回 (pet_dict更新项, 是否发生变化)。只按自然日推进，同一天重复调用无副作用。"""
    last = pet.get("last_settle") or ""
    changed = {}
    if not last:
        # 首次启用状态引擎：以今天为基准，不吃历史衰减
        changed["last_settle"] = today
        if not pet.get("last_care"):
            changed["last_care"] = pet.get("created_at") or today
        return changed, True
    if last >= today:
        return changed, False
    try:
        d0 = datetime.date.fromisoformat(last)
        d1 = datetime.date.fromisoformat(today)
    except ValueError:
        return {"last_settle": today}, True
    days = (d1 - d0).days
    paused = pet.get("paused_until") or ""
    # 暂停模式覆盖的自然日免衰减：逐日推进，date_i <= paused_until 的天数跳过
    decay_days = 0
    for i in range(1, days + 1):
        d_i = (d0 + datetime.timedelta(days=i)).isoformat()
        if paused and d_i <= paused:
            continue
        decay_days += 1
    if decay_days > 0:
        changed["satiety"] = max(0, int(pet.get("satiety", 80)) - decay_days * DAILY_DECAY)
    changed["last_settle"] = today
    return changed, True


def _json_dumps(obj):
    return json.dumps(obj, ensure_ascii=False)


def _json_loads(s, default):
    try:
        v = json.loads(s) if s else default
        return v if v is not None else default
    except (ValueError, TypeError):
        return default


def _apply_growth(pet, intimacy, care_count):
    """计算等级成长。返回 (updates_dict, evolved_level_or_None, max_level)。"""
    lvl = _pet_level(intimacy, care_count)
    prev_max = int(pet.get("max_level", 1) or 1)
    updates = {}
    evolved = None
    if lvl > prev_max:
        updates["max_level"] = lvl
        diary = _json_loads(pet.get("diary"), [])
        diary.append({
            "t": datetime.date.today().isoformat(),
            "type": "evolve",
            "level": lvl,
            "name": PET_STAGE_NAMES[min(lvl - 1, len(PET_STAGE_NAMES) - 1)],
        })
        diary = diary[-DIARY_MAX:]
        updates["diary"] = _json_dumps(diary)
        evolved = lvl
    return updates, evolved, max(lvl, prev_max)


def _load_diary(pet):
    return _json_loads(pet.get("diary"), [])


def _pet_view(pet, today):
    """把 pets 行整理成前端视图：补 mood/level/stage/是否躲起来/暂停中等派生字段。"""
    d = dict(pet)
    care = int(d.get("feed_count", 0) or 0) + int(d.get("water_count", 0) or 0)
    intimacy = int(d.get("intimacy", 0) or 0)
    satiety = int(d.get("satiety", 80) or 0)
    paused_until = d.get("paused_until") or ""
    paused = bool(paused_until and paused_until >= today)
    last_care = d.get("last_care") or d.get("created_at") or today
    try:
        days_idle = (datetime.date.fromisoformat(today) - datetime.date.fromisoformat(last_care)).days
    except ValueError:
        days_idle = 0
    days_idle = max(0, days_idle)
    level = _pet_level(intimacy, care)
    mood = _pet_mood(satiety, days_idle, paused)
    d["level"] = level
    # 阶段与状态：一一对应（stage = 等级夹取 1..9；stageState 为该阶专属状态）
    stage = min(max(level, 1), MAX_LEVEL)
    st = _pet_stage_state(stage)
    d["stage"] = stage
    d["stageName"] = PET_STAGE_NAMES[stage - 1]
    d["stageState"] = st["name"]
    d["stageIcon"] = st["icon"]
    d["stageText"] = st["text"]
    prog = _pet_progress(intimacy, care)
    d["careNeed"] = prog["careNeed"]
    d["intiNeed"] = prog["intiNeed"]
    d["nextLevelName"] = prog["nextName"]
    d["nextLevel"] = prog["next"]
    d["careReq"] = CARE_REQ
    d["intiReq"] = INTI_REQ
    d["mood"] = mood
    d["hiding"] = (mood == 0)
    d["daysIdle"] = days_idle
    d["paused"] = paused
    d["satiety"] = satiety
    d["intimacy"] = intimacy
    d["careCount"] = care
    d["diary"] = _json_loads(d.get("diary"), [])
    d["denOwned"] = _json_loads(d.get("den_owned"), [])
    d.pop("user_id", None)
    d.pop("den_owned", None)
    return d

# 默认预设奖励（首次建库时插入）
DEFAULT_REWARDS = [
    ("reward_001", "看20分钟电视", "📺", 30, "activity", "选择想看的节目"),
    ("reward_002", "买玩具", "🧸", 100, "toy", "挑选一个喜欢的玩具"),
    ("reward_003", "吃零食", "🍿", 15, "food", "选一种小零食"),
    ("reward_004", "去游乐园", "🎡", 200, "activity", "周末去游乐园玩"),
    ("reward_005", "看电影", "🎬", 80, "activity", "全家一起看电影"),
    ("reward_006", "吃冰淇淋", "🍦", 20, "food", "选一个喜欢的口味"),
    ("reward_007", "玩30分钟游戏", "🎮", 25, "activity", "限时游戏时间"),
    ("reward_008", "买绘本", "📕", 60, "book", "选一本喜欢的绘本"),
]


# ==================== 密码 / 会话工具 ====================

def hash_password(password, salt=None):
    """PBKDF2-HMAC-SHA256 加盐哈希，返回 (hash_hex, salt_hex)。"""
    if salt is None:
        salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), PBKDF2_ITER)
    return dk.hex(), salt


def verify_password(password, hash_hex, salt):
    """校验密码，使用恒定时间比较。"""
    try:
        calc, _ = hash_password(password, salt)
    except (ValueError, TypeError):
        return False
    return secrets.compare_digest(calc, hash_hex or "")


def _next_id_conn(conn, entity):
    """在给定连接内取下一个 ID（避免事务内另开连接导致 SQLite 自锁）。"""
    row = conn.execute("SELECT last_id FROM id_counters WHERE entity=?", (entity,)).fetchone()
    new_id = (row["last_id"] if row else 0) + 1
    conn.execute("INSERT OR REPLACE INTO id_counters (entity, last_id) VALUES (?,?)", (entity, new_id))
    return new_id


def init_db():
    """创建表结构，迁移旧库，首次运行时插入默认数据。

    PG 模式：表结构由超管脚本（deploy/kids_schema_pg.sql）预先创建，
    应用角色无 DDL 权限，这里只做数据级初始化（奖励种子 / 孤儿数据归属）。
    """
    conn = get_db()
    if not IS_PG:
        conn.executescript(SCHEMA_SQL)
        _migrate_schema(conn)
    # 检查是否已有奖励数据
    count = conn.execute("SELECT COUNT(*) FROM rewards").fetchone()[0]
    if count == 0:
        conn.executemany(
            "INSERT OR IGNORE INTO rewards (id, name, icon, points, category, description) VALUES (?,?,?,?,?,?)",
            DEFAULT_REWARDS,
        )
    if IS_PG:
        # 迁移脚本导入的行若缺 user_id，归属到默认账号，避免数据丢失
        _adopt_orphan_rows(conn)
    _backfill_pet_state(conn)
    conn.commit()
    conn.close()


def _backfill_pet_state(conn):
    """宠物 2.0 上线回填：存量宠物按现照顾数折算初始亲密度，并设衰减基准日，
    避免功能上线瞬间老宠物被判成'饿瘦/躲起来'。幂等，只动空值/零值。"""
    today = datetime.date.today().isoformat()
    try:
        conn.execute("UPDATE pets SET intimacy=(feed_count+water_count)*2"
                     " WHERE intimacy=0")
        conn.execute("UPDATE pets SET last_settle=? WHERE last_settle=''", (today,))
        conn.execute("UPDATE pets SET last_care=CASE WHEN last_care='' THEN created_at"
                     " ELSE last_care END")
        conn.execute("UPDATE pets SET last_care=? WHERE last_care=''", (today,))
        conn.execute("UPDATE pets SET max_level=1 WHERE max_level IS NULL OR max_level<1")
    except Exception:
        pass  # 列尚未就绪（异常库状态）时跳过，不阻断启动


def _migrate_schema(conn):
    """旧库兼容迁移：补 user_id 列、重建 settings、历史数据归属默认账号。"""
    # 1) 业务表补 user_id（多用户数据隔离的基础）
    for table in USER_SCOPED_TABLES:
        cols = [r[1] for r in conn.execute(f"PRAGMA table_info({table})")]
        if not cols:
            continue
        if table == "settings":
            # 旧 settings 以 key 为主键，需重建为 (user_id, key) 复合主键
            if "user_id" not in cols:
                conn.execute("ALTER TABLE settings RENAME TO settings_legacy")
                conn.execute(
                    "CREATE TABLE settings (user_id TEXT NOT NULL DEFAULT '', key TEXT NOT NULL,"
                    " value TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id, key))")
                conn.execute(
                    "INSERT INTO settings (user_id, key, value) SELECT '', key, value FROM settings_legacy")
                conn.execute("DROP TABLE settings_legacy")
            continue
        if "user_id" not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN user_id TEXT NOT NULL DEFAULT ''")

    # 2) pets 旧列补齐（喂水/抚摸 → 宠物2.0状态引擎）
    pet_cols = [r[1] for r in conn.execute("PRAGMA table_info(pets)")]
    for col, ddl in (("water_count", "INTEGER NOT NULL DEFAULT 0"),
                     ("last_water_date", "TEXT NOT NULL DEFAULT ''"),
                     ("last_purr_date", "TEXT NOT NULL DEFAULT ''"),
                     ("last_feed_date", "TEXT NOT NULL DEFAULT ''"),
                     ("intimacy", "INTEGER NOT NULL DEFAULT 0"),
                     ("satiety", "INTEGER NOT NULL DEFAULT 80"),
                     ("last_settle", "TEXT NOT NULL DEFAULT ''"),
                     ("last_care", "TEXT NOT NULL DEFAULT ''"),
                     ("max_level", "INTEGER NOT NULL DEFAULT 1"),
                     ("diary", "TEXT NOT NULL DEFAULT '[]'"),
                     ("paused_until", "TEXT NOT NULL DEFAULT ''"),
                     ("den_owned", "TEXT NOT NULL DEFAULT '[]'"),
                     ("den_current", "TEXT NOT NULL DEFAULT ''")):
        if col not in pet_cols:
            conn.execute(f"ALTER TABLE pets ADD COLUMN {col} {ddl}")

    # 3) 已有数据的库：把所有 user_id 为空的历史数据归属到一个默认账号，避免数据丢失
    _adopt_orphan_rows(conn)


def _adopt_orphan_rows(conn):
    """把 user_id 为空的旧数据归属到默认账号（没有旧数据时什么也不做）。"""
    has_orphan = False
    for table in USER_SCOPED_TABLES:
        if conn.execute(f"SELECT 1 FROM {table} WHERE user_id='' LIMIT 1").fetchone():
            has_orphan = True
            break
    if not has_orphan:
        return

    row = conn.execute("SELECT id FROM users WHERE username=?", (LEGACY_USERNAME,)).fetchone()
    if row:
        uid = row["id"]
    else:
        uid = f"user_{str(_next_id_conn(conn, 'user')).zfill(3)}"
        pwd_hash, salt = hash_password(LEGACY_PASSWORD)
        conn.execute(
            "INSERT INTO users (id, username, password_hash, salt, created_at) VALUES (?,?,?,?,?)",
            (uid, LEGACY_USERNAME, pwd_hash, salt, datetime.date.today().isoformat()),
        )
        print("=" * 56)
        print(f"[WARN] 检测到历史数据，已创建默认账号：{LEGACY_USERNAME} / {LEGACY_PASSWORD}")
        print("[WARN] 请登录后立即在「我的 → 账户」中修改密码！")
        print("=" * 56)

    for table in USER_SCOPED_TABLES:
        conn.execute(f"UPDATE {table} SET user_id=? WHERE user_id=''", (uid,))
    print(f"[OK] 历史数据已归属账号 {uid}")


def next_id(entity):
    """原子递增并返回下一个 ID。"""
    conn = get_db()
    new_id = _next_id_conn(conn, entity)
    conn.commit()
    conn.close()
    return new_id


# ==================== JSON → SQLite 迁移 ====================

def _read_json(filepath):
    """安全读取 JSON 文件，出错返回 None。"""
    try:
        with open(filepath, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        print(f"[WARN] 读取 JSON 失败 {filepath}: {e}")
        return None


def _backup_json(filepath):
    """将 JSON 重命名为 .bak。"""
    bak = filepath + ".bak"
    if not os.path.exists(bak):
        os.rename(filepath, bak)
        print(f"[OK] 已备份 {filepath} → {bak}")


def migrate_json_to_sqlite():
    """检测并迁移 data/ 下的 JSON 文件到 SQLite。"""
    if not os.path.exists(DB_PATH):
        return  # init_db 还没调用，后续 init_db 会处理

    conn = get_db()
    migrated = False

    # 1. kids.json
    kids_path = os.path.join(DATA_DIR, "kids.json")
    if os.path.exists(kids_path):
        data = _read_json(kids_path)
        if data:
            for kid in data.get("kids", []):
                conn.execute(
                    "INSERT OR IGNORE INTO kids (id, name, avatar, total_points, created_at) VALUES (?,?,?,?,?)",
                    (kid.get("id"), kid.get("name", ""), kid.get("avatar", "👶"),
                     kid.get("totalPoints", 0), kid.get("createdAt", "")),
                )
            last = data.get("lastId", 0)
            if last > 0:
                cur = conn.execute("SELECT last_id FROM id_counters WHERE entity='kid'").fetchone()
                if not cur or cur["last_id"] < last:
                    conn.execute("INSERT OR REPLACE INTO id_counters (entity, last_id) VALUES ('kid',?)", (last,))
            _backup_json(kids_path)
            migrated = True

    # 2. transactions.json
    tx_path = os.path.join(DATA_DIR, "transactions.json")
    if os.path.exists(tx_path):
        data = _read_json(tx_path)
        if data:
            for tx in data.get("transactions", []):
                conn.execute(
                    "INSERT OR IGNORE INTO transactions (id, kid_id, type, points, reason, date, timestamp) VALUES (?,?,?,?,?,?,?)",
                    (tx.get("id"), tx.get("kidId"), tx.get("type"), tx.get("points", 0),
                     tx.get("reason", ""), tx.get("date", ""), tx.get("timestamp", "")),
                )
            last = data.get("lastId", 0)
            if last > 0:
                cur = conn.execute("SELECT last_id FROM id_counters WHERE entity='transaction'").fetchone()
                if not cur or cur["last_id"] < last:
                    conn.execute("INSERT OR REPLACE INTO id_counters (entity, last_id) VALUES ('transaction',?)", (last,))
            _backup_json(tx_path)
            migrated = True

    # 3. rewards.json
    rw_path = os.path.join(DATA_DIR, "rewards.json")
    if os.path.exists(rw_path):
        data = _read_json(rw_path)
        if data:
            for rw in data.get("rewards", []):
                conn.execute(
                    "INSERT OR IGNORE INTO rewards (id, name, icon, points, category, description) VALUES (?,?,?,?,?,?)",
                    (rw.get("id"), rw.get("name", ""), rw.get("icon", "🎁"),
                     rw.get("points", 0), rw.get("category", ""), rw.get("description", "")),
                )
            _backup_json(rw_path)
            migrated = True

    # 4. custom_tasks.json（仅服务端有文件时才迁移）
    ct_path = os.path.join(DATA_DIR, "custom_tasks.json")
    if os.path.exists(ct_path):
        data = _read_json(ct_path)
        if data:
            for task in data.get("tasks", []):
                conn.execute(
                    "INSERT INTO custom_tasks (icon, reason, points) VALUES (?,?,?)",
                    (task.get("icon", "✨"), task.get("reason", ""), task.get("points", 0)),
                )
            _backup_json(ct_path)
            migrated = True

    # 5. custom_rewards.json
    cr_path = os.path.join(DATA_DIR, "custom_rewards.json")
    if os.path.exists(cr_path):
        data = _read_json(cr_path)
        if data:
            for rw in data.get("rewards", []):
                rid = rw.get("id")
                if not rid:
                    rid = "custom_" + str(next_id("custom_reward"))
                conn.execute(
                    "INSERT OR IGNORE INTO custom_rewards (id, name, icon, points, description) VALUES (?,?,?,?,?)",
                    (rid, rw.get("name", ""), rw.get("icon", "🎁"),
                     rw.get("points", 0), rw.get("description", "")),
                )
            _backup_json(cr_path)
            migrated = True

    conn.commit()
    conn.close()
    if migrated:
        print("[OK] JSON 数据迁移完成")
        # JSON 迁入的行没有 user_id，需要补归属到默认账号
        conn2 = get_db()
        _adopt_orphan_rows(conn2)
        conn2.commit()
        conn2.close()


# ==================== HTTP Handler ====================

class PointsHandler(BaseHTTPRequestHandler):
    """处理静态文件 + REST API 请求"""

    # ---------- 统一工具 ----------

    def _respond(self, code, body_dict, extra_headers=None):
        """发送 JSON 响应。"""
        body = json.dumps(body_dict, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        """读取请求体 JSON。"""
        length = int(self.headers.get("Content-Length", 0))
        if length == 0:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _route(self):
        """解析路径，返回 (method, path_segments)。"""
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        segments = [s for s in path.split("/") if s]
        return self.command, segments

    # ---------- 鉴权 ----------

    def _auth_token(self):
        """从 Authorization 头提取 Bearer token。"""
        raw = self.headers.get("Authorization", "") or ""
        if raw.lower().startswith("bearer "):
            return raw[7:].strip()
        return ""

    def _current_user(self):
        """校验 token，返回 {id, username}；无效返回 None。"""
        token = self._auth_token()
        if not token:
            return None
        conn = get_db()
        row = conn.execute(
            "SELECT s.expires_at, u.id, u.username FROM sessions s "
            "JOIN users u ON u.id = s.user_id WHERE s.token=?", (token,)).fetchone()
        if row and row["expires_at"] and row["expires_at"] < datetime.datetime.now().isoformat():
            # 会话过期：顺手清理
            conn.execute("DELETE FROM sessions WHERE token=?", (token,))
            conn.commit()
            row = None
        if row:
            conn.execute("DELETE FROM sessions WHERE expires_at != '' AND expires_at < ?",
                         (datetime.datetime.now().isoformat(),))
            conn.commit()
        conn.close()
        if not row:
            return None
        return {"id": row["id"], "username": row["username"]}

    def _issue_token(self, conn, user_id):
        """创建会话并返回 token。"""
        token = secrets.token_hex(32)
        now = datetime.datetime.now()
        expires = now + datetime.timedelta(days=SESSION_DAYS)
        conn.execute(
            "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)",
            (token, user_id, now.isoformat(timespec="seconds"), expires.isoformat(timespec="seconds")),
        )
        return token

    # ---------- HTTP 方法 ----------

    def do_OPTIONS(self):
        self._respond(200, {})

    def do_GET(self):
        method, seg = self._route()
        if seg and seg[0] == "api":
            self._handle_api(method, seg[1:])
        else:
            self._serve_static()

    def do_POST(self):
        method, seg = self._route()
        if seg and seg[0] == "api":
            self._handle_api(method, seg[1:])
        else:
            self._respond(404, {"error": "not found"})

    def do_PUT(self):
        method, seg = self._route()
        if seg and seg[0] == "api":
            self._handle_api(method, seg[1:])
        else:
            self._respond(404, {"error": "not found"})

    def do_DELETE(self):
        method, seg = self._route()
        if seg and seg[0] == "api":
            self._handle_api(method, seg[1:])
        else:
            self._respond(404, {"error": "not found"})

    # ---------- API 路由 ----------

    def _handle_api(self, method, seg):
        """分发 API 请求。"""
        if not seg:
            self._respond(200, {"status": "ok", "storage": "sqlite"})
            return

        resource = seg[0]
        resource_id = seg[1] if len(seg) > 1 else None
        sub_action = seg[2] if len(seg) > 2 else None

        try:
            # === 账号：注册/登录公开，其余需登录 ===
            if resource == "auth":
                self._handle_auth(method, resource_id)
                return

            # === 其余接口一律要求登录，并按 user_id 隔离数据 ===
            user = self._current_user()
            if not user:
                self._respond(401, {"error": "unauthorized"})
                return
            self._user = user
            self._uid = user["id"]

            # === Kids ===
            if resource == "kids":
                if method == "GET" and not resource_id:
                    self._api_get_kids()
                elif method == "POST" and not resource_id:
                    self._api_add_kid()
                elif method == "PUT" and resource_id:
                    self._api_update_kid(resource_id)
                elif method == "DELETE" and resource_id:
                    self._api_delete_kid(resource_id)
                else:
                    self._respond(404, {"error": "not found"})

            # === Transactions ===
            elif resource == "transactions":
                if method == "GET" and not resource_id:
                    self._api_get_transactions()
                elif method == "POST" and not resource_id:
                    self._api_add_transaction()
                elif method == "DELETE" and not resource_id:
                    self._api_clear_transactions()
                else:
                    self._respond(404, {"error": "not found"})

            # === Rewards (预设) ===
            elif resource == "rewards":
                if method == "GET" and not resource_id:
                    self._api_get_rewards()
                else:
                    self._respond(404, {"error": "not found"})

            # === Custom Tasks ===
            elif resource == "custom-tasks":
                if method == "GET" and not resource_id:
                    self._api_get_custom_tasks()
                elif method == "POST" and not resource_id:
                    self._api_add_custom_task()
                elif method == "DELETE" and resource_id:
                    self._api_delete_custom_task(resource_id)
                else:
                    self._respond(404, {"error": "not found"})

            # === Custom Rewards ===
            elif resource == "custom-rewards":
                if method == "GET" and not resource_id:
                    self._api_get_custom_rewards()
                elif method == "POST" and not resource_id:
                    self._api_add_custom_reward()
                elif method == "DELETE" and resource_id:
                    self._api_delete_custom_reward(resource_id)
                else:
                    self._respond(404, {"error": "not found"})

            # === Pets ===
            elif resource == "pets":
                if method == "GET" and not resource_id:
                    self._api_get_pets()
                elif method == "POST" and not resource_id:
                    self._api_adopt_pet()
                elif method == "POST" and resource_id and sub_action == "feed":
                    self._api_feed_pet(resource_id)
                elif method == "POST" and resource_id and sub_action == "water":
                    self._api_water_pet(resource_id)
                elif method == "POST" and resource_id and sub_action == "purr":
                    self._api_purr_pet(resource_id)
                elif method == "POST" and resource_id and sub_action == "pause":
                    self._api_pet_pause(resource_id)
                elif method == "POST" and resource_id and sub_action == "diary":
                    self._api_pet_diary(resource_id)
                elif method == "POST" and resource_id and sub_action == "den":
                    self._api_pet_den(resource_id)
                elif method == "DELETE" and resource_id:
                    self._api_delete_pet(resource_id)
                else:
                    self._respond(404, {"error": "not found"})

            # === Settings ===
            elif resource == "settings":
                if method == "GET" and resource_id:
                    self._api_get_setting(resource_id)
                elif method == "PUT" and resource_id:
                    self._api_put_setting(resource_id)
                else:
                    self._respond(404, {"error": "not found"})

            # === Stats ===
            elif resource == "stats":
                if method == "GET":
                    self._api_get_stats()
                else:
                    self._respond(404, {"error": "not found"})

            else:
                self._respond(404, {"error": "not found"})

        except Exception as e:
            print(f"[ERR] API 错误: {e}")
            self._respond(500, {"error": str(e)})

    # ---------- Auth API ----------

    @staticmethod
    def _validate_new_account(username, password):
        """注册/改密共用的账号格式校验，返回错误文本或 None。"""
        if not username or not password:
            return "username and password required"
        if not (USERNAME_MIN <= len(username) <= USERNAME_MAX):
            return "username length must be %d-%d" % (USERNAME_MIN, USERNAME_MAX)
        if not (PASSWORD_MIN <= len(password) <= PASSWORD_MAX):
            return "password length must be %d-%d" % (PASSWORD_MIN, PASSWORD_MAX)
        if not all(c.isalnum() or c == "_" for c in username):
            return "username may only contain letters, digits or underscore"
        return None

    def _handle_auth(self, method, action):
        """账号相关接口分发。register / login 无需登录，其余需要。"""
        if action == "register" and method == "POST":
            self._api_register()
            return
        if action == "login" and method == "POST":
            self._api_login()
            return

        user = self._current_user()
        if not user:
            self._respond(401, {"error": "unauthorized"})
            return
        if action == "me" and method == "GET":
            self._respond(200, {"user": user})
        elif action == "logout" and method == "POST":
            self._api_logout()
        elif action == "password" and method == "PUT":
            self._api_change_password(user)
        elif action == "verify" and method == "POST":
            self._api_verify_password(user)
        else:
            self._respond(404, {"error": "not found"})

    def _api_register(self):
        body = self._read_body()
        username = str(body.get("username", "")).strip()
        password = str(body.get("password", ""))
        err = self._validate_new_account(username, password)
        if err:
            self._respond(400, {"error": err})
            return

        pwd_hash, salt = hash_password(password)
        conn = get_db()
        try:
            conn.execute("BEGIN")
            if conn.execute("SELECT id FROM users WHERE username=? COLLATE NOCASE", (username,)).fetchone():
                conn.rollback()
                self._respond(400, {"error": "username taken"})
                return
            uid = f"user_{str(_next_id_conn(conn, 'user')).zfill(3)}"
            conn.execute(
                "INSERT INTO users (id, username, password_hash, salt, created_at) VALUES (?,?,?,?,?)",
                (uid, username, pwd_hash, salt, datetime.date.today().isoformat()))
            token = self._issue_token(conn, uid)
            conn.commit()
        except Exception:
            conn.rollback()
            conn.close()
            raise
        conn.close()
        self._respond(200, {"token": token, "user": {"id": uid, "username": username}})

    def _api_login(self):
        body = self._read_body()
        username = str(body.get("username", "")).strip()
        password = str(body.get("password", ""))
        if not username or not password:
            self._respond(400, {"error": "username and password required"})
            return

        conn = get_db()
        row = conn.execute(
            "SELECT id, username, password_hash, salt FROM users WHERE username=? COLLATE NOCASE",
            (username,)).fetchone()
        if not row or not verify_password(password, row["password_hash"], row["salt"]):
            conn.close()
            self._respond(401, {"error": "invalid credentials"})
            return
        token = self._issue_token(conn, row["id"])
        conn.commit()
        conn.close()
        self._respond(200, {"token": token, "user": {"id": row["id"], "username": row["username"]}})

    def _api_logout(self):
        token = self._auth_token()
        conn = get_db()
        conn.execute("DELETE FROM sessions WHERE token=?", (token,))
        conn.commit()
        conn.close()
        self._respond(200, {"status": "ok"})

    def _api_change_password(self, user):
        body = self._read_body()
        old = str(body.get("oldPassword", ""))
        new = str(body.get("newPassword", ""))
        err = self._validate_new_account(user["username"], new)
        if err:
            self._respond(400, {"error": err})
            return

        conn = get_db()
        row = conn.execute("SELECT password_hash, salt FROM users WHERE id=?", (user["id"],)).fetchone()
        if not row or not verify_password(old, row["password_hash"], row["salt"]):
            conn.close()
            self._respond(400, {"error": "old password incorrect"})
            return
        pwd_hash, salt = hash_password(new)
        conn.execute("UPDATE users SET password_hash=?, salt=? WHERE id=?", (pwd_hash, salt, user["id"]))
        # 其他设备上的会话作废，当前会话保留
        conn.execute("DELETE FROM sessions WHERE user_id=? AND token != ?", (user["id"], self._auth_token()))
        conn.commit()
        conn.close()
        self._respond(200, {"status": "ok"})

    def _api_verify_password(self, user):
        """敏感操作（清空数据）前的密码确认。"""
        body = self._read_body()
        password = str(body.get("password", ""))
        conn = get_db()
        row = conn.execute("SELECT password_hash, salt FROM users WHERE id=?", (user["id"],)).fetchone()
        conn.close()
        if not row or not verify_password(password, row["password_hash"], row["salt"]):
            self._respond(401, {"error": "invalid password"})
            return
        self._respond(200, {"status": "ok"})

    # ---------- Kids API ----------

    def _api_get_kids(self):
        conn = get_db()
        rows = conn.execute("SELECT * FROM kids WHERE user_id=? ORDER BY id", (self._uid,)).fetchall()
        conn.close()
        kids = [dict(r) for r in rows]
        # 字段名映射 snake_case → camelCase（兼容前端）；user_id 不下发
        for k in kids:
            k["totalPoints"] = k.pop("total_points")
            k["createdAt"] = k.pop("created_at")
            k.pop("user_id", None)
        self._respond(200, {"kids": kids})

    def _api_add_kid(self):
        body = self._read_body()
        name = body.get("name", "").strip()
        avatar = body.get("avatar", "👶")
        if not name:
            self._respond(400, {"error": "name is required"})
            return

        nid = next_id("kid")
        kid_id = f"kid_{str(nid).zfill(3)}"
        created = datetime.date.today().isoformat()

        conn = get_db()
        conn.execute(
            "INSERT INTO kids (id, user_id, name, avatar, total_points, created_at) VALUES (?,?,?,?,?,?)",
            (kid_id, self._uid, name, avatar, 0, created),
        )
        conn.commit()
        conn.close()
        self._respond(200, {"kid": {"id": kid_id, "name": name, "avatar": avatar, "totalPoints": 0, "createdAt": created}})

    # 头像校验：非空字符串；本地图片为 data:image/* 且长度受限（前端已压缩到 ~50KB 内）
    MAX_AVATAR_LEN = 300_000

    @classmethod
    def _valid_avatar(cls, avatar):
        if not isinstance(avatar, str) or not avatar.strip():
            return False
        if avatar.startswith("data:image/"):
            return len(avatar) <= cls.MAX_AVATAR_LEN
        # 普通 emoji / 短文本头像
        return len(avatar) <= 64

    def _api_update_kid(self, kid_id):
        body = self._read_body()
        avatar = body.get("avatar")
        if avatar is None:
            self._respond(400, {"error": "avatar is required"})
            return
        if not self._valid_avatar(avatar):
            self._respond(400, {"error": "invalid avatar"})
            return

        conn = get_db()
        cur = conn.execute("UPDATE kids SET avatar=? WHERE id=? AND user_id=?",
                           (avatar.strip(), kid_id, self._uid))
        conn.commit()
        if cur.rowcount == 0:
            conn.close()
            self._respond(404, {"error": "kid not found"})
            return
        conn.close()
        self._respond(200, {"status": "ok", "id": kid_id, "avatar": avatar.strip()})

    def _api_delete_kid(self, kid_id):
        conn = get_db()
        kid = conn.execute("SELECT id FROM kids WHERE id=? AND user_id=?", (kid_id, self._uid)).fetchone()
        if not kid:
            conn.close()
            self._respond(404, {"error": "kid not found"})
            return
        conn.execute("DELETE FROM transactions WHERE kid_id=? AND user_id=?", (kid_id, self._uid))
        conn.execute("DELETE FROM pets WHERE kid_id=? AND user_id=?", (kid_id, self._uid))
        conn.execute("DELETE FROM kids WHERE id=? AND user_id=?", (kid_id, self._uid))
        conn.commit()
        conn.close()
        self._respond(200, {"status": "ok"})

    # ---------- Transactions API ----------

    def _api_get_transactions(self):
        conn = get_db()
        rows = conn.execute("SELECT * FROM transactions WHERE user_id=? ORDER BY id", (self._uid,)).fetchall()
        conn.close()
        txs = [dict(r) for r in rows]
        for t in txs:
            t["kidId"] = t.pop("kid_id")
            t.pop("user_id", None)
        self._respond(200, {"transactions": txs})

    def _api_add_transaction(self):
        """新增积分交易。

        规则：
        - type 必须为 earn / redeem；
        - earn 的 points 必须是正数，redeem 的 points 业务上按负值传入（可兼容正数自动取负）；
        - redeem 时校验余额，不允许扣成负数（即透支兑换）；
        - 采用单事务插入流水 + 更新余额，保证两者一致。
        """
        body = self._read_body()
        kid_id = str(body.get("kidId", "")).strip()
        tx_type = body.get("type", "")
        raw_points = body.get("points", 0)
        reason = (body.get("reason", "") or "").strip()

        if not kid_id or tx_type not in ("earn", "redeem"):
            self._respond(400, {"error": "kidId and type(earn|redeem) required"})
            return

        # 统一归一化：earn 存正数，redeem 存负数
        try:
            signed_points = int(raw_points)
        except (TypeError, ValueError):
            self._respond(400, {"error": "points must be an integer"})
            return

        if tx_type == "earn":
            if signed_points <= 0:
                self._respond(400, {"error": "earn points must be positive"})
                return
            delta = signed_points
        else:  # redeem
            if signed_points == 0:
                self._respond(400, {"error": "redeem points must be non-zero"})
                return
            delta = -abs(signed_points)

        conn = get_db()
        try:
            conn.execute("BEGIN")
            kid = conn.execute("SELECT id, total_points FROM kids WHERE id=? AND user_id=?",
                               (kid_id, self._uid)).fetchone()
            if not kid:
                conn.rollback()
                self._respond(404, {"error": "kid not found"})
                return

            balance = kid["total_points"]
            if delta < 0 and balance < abs(delta):
                conn.rollback()
                self._respond(400, {"error": "insufficient points", "balance": balance})
                return

            # 取号（在事务内进行，保证并发下序号连续且不回退）
            counter = conn.execute("SELECT last_id FROM id_counters WHERE entity='transaction'").fetchone()
            new_seq = (counter["last_id"] if counter else 0) + 1
            conn.execute(
                "INSERT OR REPLACE INTO id_counters (entity, last_id) VALUES ('transaction',?)", (new_seq,))
            tx_id = f"tx_{str(new_seq).zfill(3)}"

            now = datetime.datetime.now()
            date_str = now.strftime("%Y-%m-%d")
            ts_str = now.strftime("%Y-%m-%dT%H:%M:%S")  # 统一无时区偏移，避免 JS 排序跨时区错乱

            # 用写入的负值保证单列符号语义（redeem 以负数存入）
            stored_points = delta

            conn.execute(
                "INSERT INTO transactions (id, user_id, kid_id, type, points, reason, date, timestamp)"
                " VALUES (?,?,?,?,?,?,?,?)",
                (tx_id, self._uid, kid_id, tx_type, stored_points, reason, date_str, ts_str),
            )
            conn.execute("UPDATE kids SET total_points = ? WHERE id=? AND user_id=?",
                         (balance + delta, kid_id, self._uid))

            # 赚分联动宠物：完成加分任务 → 该宝贝宠物亲密度+（陪伴成长的正反馈）
            evolved_flag = None
            if tx_type == "earn":
                prow = conn.execute("SELECT * FROM pets WHERE kid_id=? AND user_id=?",
                                    (kid_id, self._uid)).fetchone()
                if prow:
                    pd = dict(prow)
                    new_inti = int(pd.get("intimacy", 0)) + EARN_INTIMACY
                    care = int(pd.get("feed_count", 0)) + int(pd.get("water_count", 0))
                    growth, evolved_flag, _ = _apply_growth(pd, new_inti, care)
                    sets = {"intimacy": new_inti}
                    sets.update(growth)
                    cols = ", ".join(f"{k}=?" for k in sets)
                    conn.execute(f"UPDATE pets SET {cols} WHERE id=?",
                                 tuple(sets.values()) + (pd["id"],))
            conn.commit()
        except Exception as e:
            conn.rollback()
            conn.close()
            raise e
        conn.close()
        self._respond(200, {"status": "ok", "id": tx_id, "date": date_str,
                            "timestamp": ts_str, "balance": balance + delta,
                            "petEvolved": evolved_flag})

    def _api_clear_transactions(self):
        conn = get_db()
        conn.execute("DELETE FROM transactions WHERE user_id=?", (self._uid,))
        conn.execute("UPDATE kids SET total_points = 0 WHERE user_id=?", (self._uid,))
        conn.commit()
        conn.close()
        self._respond(200, {"status": "ok"})

    # ---------- Rewards API ----------

    def _api_get_rewards(self):
        conn = get_db()
        rows = conn.execute("SELECT * FROM rewards ORDER BY id").fetchall()
        conn.close()
        rewards = [dict(r) for r in rows]
        self._respond(200, {"rewards": rewards})

    # ---------- Custom Tasks API ----------

    def _api_get_custom_tasks(self):
        conn = get_db()
        rows = conn.execute("SELECT * FROM custom_tasks WHERE user_id=? ORDER BY id", (self._uid,)).fetchall()
        conn.close()
        tasks = [dict(r) for r in rows]
        for t in tasks:
            t.pop("user_id", None)
        self._respond(200, {"tasks": tasks})

    def _api_add_custom_task(self):
        body = self._read_body()
        conn = get_db()
        cursor = conn.execute(
            "INSERT INTO custom_tasks (user_id, icon, reason, points) VALUES (?,?,?,?)",
            (self._uid, body.get("icon", "✨"), body.get("reason", ""), body.get("points", 0)),
        )
        conn.commit()
        task_id = cursor.lastrowid
        conn.close()
        self._respond(200, {"status": "ok", "id": task_id})

    def _api_delete_custom_task(self, task_id):
        conn = get_db()
        cur = conn.execute("DELETE FROM custom_tasks WHERE id=? AND user_id=?", (int(task_id), self._uid))
        conn.commit()
        conn.close()
        if cur.rowcount == 0:
            self._respond(404, {"error": "task not found"})
            return
        self._respond(200, {"status": "ok"})

    # ---------- Custom Rewards API ----------

    def _api_get_custom_rewards(self):
        conn = get_db()
        rows = conn.execute("SELECT * FROM custom_rewards WHERE user_id=? ORDER BY id", (self._uid,)).fetchall()
        conn.close()
        rewards = [dict(r) for r in rows]
        for r in rewards:
            r.pop("user_id", None)
        self._respond(200, {"rewards": rewards})

    def _api_add_custom_reward(self):
        body = self._read_body()
        nid = next_id("custom_reward")
        rw_id = f"custom_{str(nid).zfill(3)}"

        conn = get_db()
        conn.execute(
            "INSERT INTO custom_rewards (id, user_id, name, icon, points, description) VALUES (?,?,?,?,?,?)",
            (rw_id, self._uid, body.get("name", ""), body.get("icon", "🎁"),
             body.get("points", 0), body.get("description", "")),
        )
        conn.commit()
        conn.close()
        self._respond(200, {"status": "ok", "id": rw_id})

    def _api_delete_custom_reward(self, rw_id):
        conn = get_db()
        cur = conn.execute("DELETE FROM custom_rewards WHERE id=? AND user_id=?", (rw_id, self._uid))
        conn.commit()
        conn.close()
        if cur.rowcount == 0:
            self._respond(404, {"error": "reward not found"})
            return
        self._respond(200, {"status": "ok"})

    # ---------- Pets API ----------

    def _pet_row_to_dict(self, row):
        """行 → 前端视图（蛇形转驼峰 + 派生字段 mood/level/hiding 等）。"""
        d = _pet_view(dict(row), datetime.date.today().isoformat())
        d["kidId"] = d.pop("kid_id", d.get("kidId"))
        d["feedCount"] = d.pop("feed_count", d.get("feedCount"))
        d["waterCount"] = d.pop("water_count", d.get("waterCount"))
        d["lastWaterDate"] = d.pop("last_water_date", d.get("lastWaterDate"))
        d["lastPurrDate"] = d.pop("last_purr_date", d.get("lastPurrDate"))
        d["lastFeedDate"] = d.pop("last_feed_date", d.get("lastFeedDate"))
        d["createdAt"] = d.pop("created_at", d.get("createdAt"))
        d["lastSettle"] = d.pop("last_settle", d.get("lastSettle"))
        d["lastCare"] = d.pop("last_care", d.get("lastCare"))
        d["maxLevel"] = d.pop("max_level", d.get("maxLevel"))
        d["denCurrent"] = d.pop("den_current", d.get("denCurrent"))
        d["pausedUntil"] = d.pop("paused_until", d.get("pausedUntil"))
        return d

    def _settle_conn(self, conn, pet_dict):
        """对单只宠物执行服务端按天结算；有变化则写库并同步到传入 dict。"""
        today = datetime.date.today().isoformat()
        changed, did = _pet_settle(pet_dict, today)
        if did and changed:
            sets = ", ".join(f"{k}=?" for k in changed)
            conn.execute(f"UPDATE pets SET {sets} WHERE id=?",
                         tuple(changed.values()) + (pet_dict["id"],))
            pet_dict.update(changed)
        return pet_dict

    def _api_get_pets(self):
        today = datetime.date.today().isoformat()
        conn = get_db()
        try:
            conn.execute("BEGIN")
            rows = conn.execute("SELECT * FROM pets WHERE user_id=? ORDER BY id",
                                (self._uid,)).fetchall()
            pets = []
            for r in rows:
                pd = dict(r)
                self._settle_conn(conn, pd)
                pets.append(self._pet_row_to_dict(pd))
            conn.commit()
        finally:
            conn.close()
        self._respond(200, {"pets": pets, "serverDate": today})

    def _api_adopt_pet(self):
        body = self._read_body()
        kid_id = str(body.get("kidId", "")).strip()
        name = (body.get("name", "") or "").strip()
        avatar = body.get("avatar", "🐣")
        if not kid_id or not name:
            self._respond(400, {"error": "kidId and name required"})
            return

        conn = get_db()
        try:
            conn.execute("BEGIN")
            kid = conn.execute("SELECT id FROM kids WHERE id=? AND user_id=?", (kid_id, self._uid)).fetchone()
            if not kid:
                conn.rollback()
                self._respond(404, {"error": "kid not found"})
                return
            exists = conn.execute("SELECT id FROM pets WHERE kid_id=? AND user_id=?",
                                  (kid_id, self._uid)).fetchone()
            if exists:
                conn.rollback()
                self._respond(400, {"error": "该宝贝已领养宠物，请先放弃当前宠物"})
                return

            # 取号（必须用当前事务连接，不能在事务内调用 next_id 另开连接，否则自锁）
            new_seq = _next_id_conn(conn, "pet")
            pet_id = f"pet_{str(new_seq).zfill(3)}"
            created = datetime.date.today().isoformat()
            conn.execute(
                "INSERT INTO pets (id, user_id, kid_id, name, avatar, feed_count, created_at)"
                " VALUES (?,?,?,?,?,0,?)",
                (pet_id, self._uid, kid_id, name, avatar, created),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        conn.close()
        self._respond(200, {"status": "ok", "pet": {
            "id": pet_id, "kidId": kid_id, "name": name, "avatar": avatar,
            "feedCount": 0, "waterCount": 0,
            "lastWaterDate": "", "lastPurrDate": "",
            "createdAt": created,
        }})

    def _api_feed_pet(self, pet_id):
        """喂养宠物：食物三档，扣积分+写流水+feed_count+1+饱食回复+亲密度成长，单事务。
        每日上限一次（last_feed_date == 今天 即拒绝，与喂水/抚摸的每日一次规则一致）。"""
        body = self._read_body()
        food_id = str(body.get("food", "meal")).strip()
        if food_id not in PET_FOODS:
            self._respond(400, {"error": "unknown food"})
            return
        fname, femoji, cost, restore = PET_FOODS[food_id]
        today = datetime.date.today().isoformat()
        conn = get_db()
        try:
            conn.execute("BEGIN")
            row = conn.execute("SELECT * FROM pets WHERE id=? AND user_id=?",
                               (pet_id, self._uid)).fetchone()
            if not row:
                conn.rollback(); self._respond(404, {"error": "pet not found"}); return
            pet = self._settle_conn(conn, dict(row))
            if pet.get("last_feed_date") == today:
                conn.rollback()
                self._respond(400, {"error": "今天已经喂过啦，每天限喂 1 次，明天再来~"})
                return
            kid = conn.execute("SELECT id, total_points FROM kids WHERE id=? AND user_id=?",
                               (pet["kid_id"], self._uid)).fetchone()
            if not kid:
                conn.rollback(); self._respond(404, {"error": "kid not found"}); return
            if kid["total_points"] < cost:
                conn.rollback()
                self._respond(400, {"error": "insufficient points",
                                     "balance": kid["total_points"], "cost": cost})
                return

            new_seq = _next_id_conn(conn, "transaction")
            tx_id = f"tx_{str(new_seq).zfill(3)}"
            now = datetime.datetime.now()
            conn.execute(
                "INSERT INTO transactions (id, user_id, kid_id, type, points, reason, date, timestamp)"
                " VALUES (?,?,?,?,?,?,?,?)",
                (tx_id, self._uid, kid["id"], "redeem", -cost,
                 f"喂{fname}：{pet['name']}",
                 now.strftime("%Y-%m-%d"), now.strftime("%Y-%m-%dT%H:%M:%S")),
            )
            conn.execute("UPDATE kids SET total_points = ? WHERE id=? AND user_id=?",
                         (kid["total_points"] - cost, kid["id"], self._uid))

            new_feed = int(pet.get("feed_count", 0)) + 1
            care = new_feed + int(pet.get("water_count", 0))
            new_sat = min(100, int(pet.get("satiety", 80)) + restore)
            new_inti = int(pet.get("intimacy", 0)) + 3  # 喂食亲密+3
            growth, evolved, _mx = _apply_growth(pet, new_inti, care)
            sets = {"feed_count": new_feed, "satiety": new_sat, "intimacy": new_inti,
                    "last_care": today, "last_settle": today, "last_feed_date": today}
            sets.update(growth)
            cols = ", ".join(f"{k}=?" for k in sets)
            conn.execute(f"UPDATE pets SET {cols} WHERE id=?",
                         tuple(sets.values()) + (pet_id,))
            conn.commit()
        except Exception:
            conn.rollback(); raise
        finally:
            conn.close()
        self._respond(200, {"status": "ok", "balance": kid["total_points"] - cost,
                            "feedCount": new_feed, "cost": cost, "satiety": new_sat,
                            "evolved": evolved})

    def _api_water_pet(self, pet_id):
        """喂水：免费每日一次，water_count+1，饱食+5、亲密+1。"""
        today = datetime.date.today().isoformat()
        conn = get_db()
        try:
            conn.execute("BEGIN")
            row = conn.execute("SELECT * FROM pets WHERE id=? AND user_id=?",
                               (pet_id, self._uid)).fetchone()
            if not row:
                conn.rollback(); self._respond(404, {"error": "pet not found"}); return
            pet = self._settle_conn(conn, dict(row))
            if pet.get("last_water_date") == today:
                conn.rollback(); self._respond(400, {"error": "already watered today"}); return
            new_water = int(pet.get("water_count", 0)) + 1
            care = int(pet.get("feed_count", 0)) + new_water
            new_sat = min(100, int(pet.get("satiety", 80)) + SATIETY_WATER)
            new_inti = int(pet.get("intimacy", 0)) + 1
            growth, evolved, _ = _apply_growth(pet, new_inti, care)
            sets = {"water_count": new_water, "last_water_date": today,
                    "satiety": new_sat, "intimacy": new_inti,
                    "last_care": today, "last_settle": today}
            sets.update(growth)
            cols = ", ".join(f"{k}=?" for k in sets)
            conn.execute(f"UPDATE pets SET {cols} WHERE id=?", tuple(sets.values()) + (pet_id,))
            conn.commit()
        except Exception:
            conn.rollback(); raise
        finally:
            conn.close()
        self._respond(200, {"status": "ok", "waterCount": new_water, "careCount": care,
                            "satiety": new_sat, "evolved": evolved})

    def _api_purr_pet(self, pet_id):
        """抚摸宠物：每日一次，奖励积分 + 亲密度+2 + 饱食+8（互动也是照顾）。"""
        today = datetime.date.today().isoformat()
        conn = get_db()
        try:
            conn.execute("BEGIN")
            row = conn.execute("SELECT * FROM pets WHERE id=? AND user_id=?",
                               (pet_id, self._uid)).fetchone()
            if not row:
                conn.rollback(); self._respond(404, {"error": "pet not found"}); return
            pet = self._settle_conn(conn, dict(row))
            if pet.get("last_purr_date") == today:
                conn.rollback(); self._respond(400, {"error": "already petted today"}); return
            kid = conn.execute("SELECT id, total_points FROM kids WHERE id=? AND user_id=?",
                               (pet["kid_id"], self._uid)).fetchone()
            if not kid:
                conn.rollback(); self._respond(404, {"error": "kid not found"}); return

            new_seq = _next_id_conn(conn, "transaction")
            tx_id = f"tx_{str(new_seq).zfill(3)}"
            now = datetime.datetime.now()
            conn.execute(
                "INSERT INTO transactions (id, user_id, kid_id, type, points, reason, date, timestamp)"
                " VALUES (?,?,?,?,?,?,?,?)",
                (tx_id, self._uid, kid["id"], "earn", PURR_REWARD,
                 f"抚摸宠物：{pet['name']}",
                 now.strftime("%Y-%m-%d"), now.strftime("%Y-%m-%dT%H:%M:%S")),
            )
            conn.execute("UPDATE kids SET total_points = ? WHERE id=? AND user_id=?",
                         (kid["total_points"] + PURR_REWARD, kid["id"], self._uid))
            new_inti = int(pet.get("intimacy", 0)) + 2
            new_sat = min(100, int(pet.get("satiety", 80)) + SATIETY_PURR)
            care = int(pet.get("feed_count", 0)) + int(pet.get("water_count", 0))
            growth, evolved, _ = _apply_growth(pet, new_inti, care)
            sets = {"last_purr_date": today, "intimacy": new_inti, "satiety": new_sat,
                    "last_settle": today}
            sets.update(growth)
            cols = ", ".join(f"{k}=?" for k in sets)
            conn.execute(f"UPDATE pets SET {cols} WHERE id=?", tuple(sets.values()) + (pet_id,))
            conn.commit()
        except Exception:
            conn.rollback(); raise
        finally:
            conn.close()
        self._respond(200, {"status": "ok", "balance": kid["total_points"] + PURR_REWARD,
                            "reward": PURR_REWARD, "evolved": evolved})

    def _api_pet_pause(self, pet_id):
        """暂停模式（旅游/生病免衰减免躲起来）：{until:'YYYY-MM-DD'} 或 {until:''} 取消。"""
        body = self._read_body()
        until = str(body.get("until", "")).strip()
        if until:
            try:
                datetime.date.fromisoformat(until)
            except ValueError:
                self._respond(400, {"error": "until must be YYYY-MM-DD"}); return
        conn = get_db()
        try:
            conn.execute("UPDATE pets SET paused_until=? WHERE id=? AND user_id=?",
                         (until, pet_id, self._uid))
            conn.commit()
        finally:
            conn.close()
        self._respond(200, {"status": "ok", "pausedUntil": until})

    def _api_pet_diary(self, pet_id):
        """写一条成长日记（家长/孩子手动记录里程碑）。{text: '...'<=40字}"""
        body = self._read_body()
        text = str(body.get("text", "")).strip()[:40]
        if not text:
            self._respond(400, {"error": "text required"}); return
        conn = get_db()
        try:
            conn.execute("BEGIN")
            row = conn.execute("SELECT * FROM pets WHERE id=? AND user_id=?",
                               (pet_id, self._uid)).fetchone()
            if not row:
                conn.rollback(); self._respond(404, {"error": "pet not found"}); return
            diary = _load_diary(dict(row))
            diary.append({"t": datetime.date.today().isoformat(), "type": "note", "text": text})
            diary = diary[-DIARY_MAX:]
            conn.execute("UPDATE pets SET diary=? WHERE id=?",
                         (_json_dumps(diary), pet_id))
            conn.commit()
        except Exception:
            conn.rollback(); raise
        finally:
            conn.close()
        self._respond(200, {"status": "ok", "diary": diary})

    def _api_pet_den(self, pet_id):
        """装扮商店：{action:'buy'|'equip', den:'basket'}。买=扣积分入库存；穿=换当前窝。"""
        body = self._read_body()
        action = str(body.get("action", "")).strip()
        den = str(body.get("den", "")).strip()
        if action not in ("buy", "equip") or den not in PET_DENS:
            self._respond(400, {"error": "action(buy|equip) and valid den required"}); return
        today = datetime.date.today().isoformat()
        conn = get_db()
        try:
            conn.execute("BEGIN")
            row = conn.execute("SELECT * FROM pets WHERE id=? AND user_id=?",
                               (pet_id, self._uid)).fetchone()
            if not row:
                conn.rollback(); self._respond(404, {"error": "pet not found"}); return
            pet = self._settle_conn(conn, dict(row))
            owned = _json_loads(pet.get("den_owned"), [])
            dname, demoji, price = PET_DENS[den]
            if action == "buy":
                if den in owned:
                    conn.rollback(); self._respond(400, {"error": "already owned"}); return
                kid = conn.execute("SELECT id, total_points FROM kids WHERE id=? AND user_id=?",
                                   (pet["kid_id"], self._uid)).fetchone()
                if not kid:
                    conn.rollback(); self._respond(404, {"error": "kid not found"}); return
                if kid["total_points"] < price:
                    conn.rollback()
                    self._respond(400, {"error": "insufficient points",
                                         "balance": kid["total_points"], "cost": price})
                    return
                new_seq = _next_id_conn(conn, "transaction")
                tx_id = f"tx_{str(new_seq).zfill(3)}"
                now = datetime.datetime.now()
                conn.execute(
                    "INSERT INTO transactions (id, user_id, kid_id, type, points, reason, date, timestamp)"
                    " VALUES (?,?,?,?,?,?,?,?)",
                    (tx_id, self._uid, kid["id"], "redeem", -price,
                     f"买装扮：{dname}（{pet['name']}）",
                     now.strftime("%Y-%m-%d"), now.strftime("%Y-%m-%dT%H:%M:%S")))
                conn.execute("UPDATE kids SET total_points=? WHERE id=? AND user_id=?",
                             (kid["total_points"] - price, kid["id"], self._uid))
                owned.append(den)
                diary = _load_diary(dict(row))
                diary.append({"t": today, "type": "den", "text": f"{demoji} 拥有了新装扮「{dname}」"})
                conn.execute("UPDATE pets SET den_owned=?, den_current=?, diary=? WHERE id=?",
                             (_json_dumps(owned), den, _json_dumps(diary[-DIARY_MAX:]), pet_id))
                conn.commit()
                bal = kid["total_points"] - price
            else:  # equip
                if den not in owned:
                    conn.rollback(); self._respond(400, {"error": "not owned"}); return
                conn.execute("UPDATE pets SET den_current=? WHERE id=?", (den, pet_id))
                conn.commit()
                bal = None
        except Exception:
            conn.rollback(); raise
        finally:
            conn.close()
        self._respond(200, {"status": "ok", "den": den, "denOwned": owned, "balance": bal})

    def _api_delete_pet(self, pet_id):
        conn = get_db()
        cur = conn.execute("DELETE FROM pets WHERE id=? AND user_id=?", (pet_id, self._uid))
        conn.commit()
        conn.close()
        if cur.rowcount == 0:
            self._respond(404, {"error": "pet not found"})
            return
        self._respond(200, {"status": "ok"})

    # ---------- Settings API ----------

    def _api_get_setting(self, key):
        conn = get_db()
        row = conn.execute("SELECT value FROM settings WHERE user_id=? AND key=?",
                           (self._uid, key)).fetchone()
        conn.close()
        if row:
            try:
                val = json.loads(row["value"])
            except (json.JSONDecodeError, TypeError):
                val = row["value"]
            self._respond(200, {"value": val})
        else:
            self._respond(200, {"value": None})

    def _api_put_setting(self, key):
        body = self._read_body()
        value = body.get("value", "")
        if isinstance(value, (dict, list)):
            value = json.dumps(value, ensure_ascii=False)
        conn = get_db()
        conn.execute("INSERT OR REPLACE INTO settings (user_id, key, value) VALUES (?,?,?)",
                     (self._uid, key, str(value)))
        conn.commit()
        conn.close()
        self._respond(200, {"status": "ok"})

    # ---------- Stats API ----------

    def _api_get_stats(self):
        """统计数据——仅统计当前账号的数据。"""
        uid = self._uid
        conn = get_db()
        # 基础统计
        total_kids = conn.execute("SELECT COUNT(*) FROM kids WHERE user_id=?", (uid,)).fetchone()[0]
        total_earned = conn.execute(
            "SELECT COALESCE(SUM(points),0) FROM transactions WHERE user_id=? AND type='earn'",
            (uid,)).fetchone()[0]
        total_redeemed = conn.execute(
            "SELECT COALESCE(SUM(ABS(points)),0) FROM transactions WHERE user_id=? AND type='redeem'",
            (uid,)).fetchone()[0]
        total_tx = conn.execute("SELECT COUNT(*) FROM transactions WHERE user_id=?", (uid,)).fetchone()[0]

        # 宝贝统计
        kid_rows = conn.execute("SELECT * FROM kids WHERE user_id=? ORDER BY id", (uid,)).fetchall()
        kid_stats = {}
        for r in kid_rows:
            kid_id = r["id"]
            earned = conn.execute(
                "SELECT COALESCE(SUM(points),0) FROM transactions WHERE user_id=? AND kid_id=? AND type='earn'",
                (uid, kid_id)).fetchone()[0]
            redeemed = conn.execute(
                "SELECT COALESCE(SUM(ABS(points)),0) FROM transactions WHERE user_id=? AND kid_id=? AND type='redeem'",
                (uid, kid_id)).fetchone()[0]
            kid_stats[kid_id] = {
                "name": r["name"],
                "earned": earned,
                "redeemed": redeemed,
                "balance": r["total_points"],
            }

        # 最近 7 天数据
        daily_data = []
        for i in range(6, -1, -1):
            d = (datetime.date.today() - datetime.timedelta(days=i)).isoformat()
            earn = conn.execute(
                "SELECT COALESCE(SUM(points),0) FROM transactions WHERE user_id=? AND date=? AND type='earn'",
                (uid, d)).fetchone()[0]
            redeem = conn.execute(
                "SELECT COALESCE(SUM(ABS(points)),0) FROM transactions WHERE user_id=? AND date=? AND type='redeem'",
                (uid, d)).fetchone()[0]
            daily_data.append({"date": d, "earn": earn, "redeem": redeem})

        conn.close()
        self._respond(200, {
            "totalKids": total_kids,
            "totalEarned": total_earned,
            "totalRedeemed": total_redeemed,
            "totalTransactions": total_tx,
            "kidStats": kid_stats,
            "dailyData": daily_data,
        })

    # ---------- 静态文件 ----------

    def _serve_static(self):
        method, seg = self._route()
        if not seg:
            path = "/index.html"
        else:
            path = "/" + "/".join(seg)

        filepath = os.path.join(os.path.dirname(os.path.abspath(__file__)), path.lstrip("/"))
        if not os.path.exists(filepath) or os.path.isdir(filepath):
            self._respond(404, {"error": "not found"})
            return

        mime, _ = mimetypes.guess_type(filepath)
        with open(filepath, "rb") as f:
            body = f.read()

        self.send_response(200)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # ---------- 日志 ----------

    def log_message(self, fmt, *args):
        try:
            msg = fmt % args
            print(f"[{self.log_date_time_string()}] {msg}")
        except (TypeError, UnicodeEncodeError):
            print(f"[{self.log_date_time_string()}] {' '.join(map(str, args))}")


# ==================== 启动 ====================

if __name__ == "__main__":
    print("=" * 50)
    print("  儿童积分兑换系统 — %s 后端" % ("PostgreSQL" if IS_PG else "SQLite"))
    print("=" * 50)
    if IS_PG:
        print("[OK] 数据库:   PostgreSQL %s:%s/%s（角色 %s，最小权限）"
              % (PG_CONF["host"], PG_CONF["port"], PG_CONF["dbname"], PG_CONF["user"]))
    else:
        print(f"[OK] 数据目录: {DATA_DIR}")
        print(f"[OK] 数据库:   {DB_PATH}")

    init_db()
    print("[OK] 数据库初始化完成")

    if not IS_PG:
        migrate_json_to_sqlite()

    print(f"[OK] 服务器启动: http://0.0.0.0:{PORT}")
    print("=" * 50)

    server = HTTPServer(("0.0.0.0", PORT), PointsHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[OK] 服务器已关闭")
        server.server_close()
