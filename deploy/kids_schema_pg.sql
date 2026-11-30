-- ============================================================
-- kids 积分系统 PostgreSQL schema
-- 用超管 postgres 在 kids 库内执行；表 owner=postgres，
-- 应用角色 kids 仅有 DML + 序列权限（最小权限，无 DDL）。
-- ============================================================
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
    type TEXT NOT NULL CHECK (type IN ('earn','redeem')),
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
CREATE SEQUENCE IF NOT EXISTS custom_tasks_id_seq;
CREATE TABLE IF NOT EXISTS custom_tasks (
    id INTEGER PRIMARY KEY DEFAULT nextval('custom_tasks_id_seq'),
    user_id TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '✨',
    reason TEXT NOT NULL DEFAULT '',
    points INTEGER NOT NULL DEFAULT 0
);
ALTER SEQUENCE custom_tasks_id_seq OWNED BY custom_tasks.id;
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
CREATE INDEX IF NOT EXISTS idx_tx_user_kid ON transactions(user_id, kid_id);
CREATE INDEX IF NOT EXISTS idx_kids_user ON kids(user_id);
CREATE INDEX IF NOT EXISTS idx_pets_user ON pets(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ---------- 最小权限：kids 角色只有 DML + 序列，无 DDL ----------
GRANT CONNECT ON DATABASE kids TO kids;
GRANT USAGE ON SCHEMA public TO kids;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO kids;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO kids;
-- 未来 postgres 新建表自动授权，防止改表结构后忘记 GRANT
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO kids;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO kids;
