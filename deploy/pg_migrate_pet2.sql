-- 宠物 2.0 迁移：给已有 pets 表补状态引擎列（幂等，可重复执行）
-- 执行：docker exec -i app-pg psql -U postgres -d kids < pg_migrate_pet2.sql
ALTER TABLE pets ADD COLUMN IF NOT EXISTS intimacy INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pets ADD COLUMN IF NOT EXISTS satiety INTEGER NOT NULL DEFAULT 80;
ALTER TABLE pets ADD COLUMN IF NOT EXISTS last_settle TEXT NOT NULL DEFAULT '';
ALTER TABLE pets ADD COLUMN IF NOT EXISTS last_care TEXT NOT NULL DEFAULT '';
ALTER TABLE pets ADD COLUMN IF NOT EXISTS max_level INTEGER NOT NULL DEFAULT 1;
ALTER TABLE pets ADD COLUMN IF NOT EXISTS diary TEXT NOT NULL DEFAULT '[]';
ALTER TABLE pets ADD COLUMN IF NOT EXISTS paused_until TEXT NOT NULL DEFAULT '';
ALTER TABLE pets ADD COLUMN IF NOT EXISTS den_owned TEXT NOT NULL DEFAULT '[]';
ALTER TABLE pets ADD COLUMN IF NOT EXISTS den_current TEXT NOT NULL DEFAULT '';
-- 存量宠物按现照顾数回填初始亲密度与基准日，避免上线瞬间"饿瘦/躲起来"
UPDATE pets SET intimacy = GREATEST(intimacy, (feed_count + water_count) * 2) WHERE intimacy = 0;
UPDATE pets SET last_settle = CURRENT_DATE::TEXT WHERE last_settle = '';
UPDATE pets SET last_care = CURRENT_DATE::TEXT WHERE last_care = '';
