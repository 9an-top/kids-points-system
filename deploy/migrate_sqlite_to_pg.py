# -*- coding: utf-8 -*-
"""SQLite → PostgreSQL 一次性数据迁移（幂等：ON CONFLICT DO NOTHING，可安全重跑）。

在 kids-points-backend 容器内运行：
    docker exec kids-points-backend python /app/deploy/migrate_sqlite_to_pg.py
"""
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import psycopg2  # noqa: E402

SQLITE_PATH = "/app/data/points.db"
PG = dict(host="pg", port=5432, dbname="kids",
          user="kids", password=os.environ["PGPASSWORD"])

# 表 → 列（顺序与 INSERT 一致；两库列名相同）
TABLES = {
    "users": ["id", "username", "password_hash", "salt", "created_at"],
    "sessions": ["token", "user_id", "created_at", "expires_at"],
    "kids": ["id", "user_id", "name", "avatar", "total_points", "created_at"],
    "transactions": ["id", "user_id", "kid_id", "type", "points", "reason", "date", "timestamp"],
    "rewards": ["id", "name", "icon", "points", "category", "description"],
    "custom_tasks": ["id", "user_id", "icon", "reason", "points"],
    "custom_rewards": ["id", "user_id", "name", "icon", "points", "description"],
    "id_counters": ["entity", "last_id"],
    "settings": ["user_id", "key", "value"],
    "pets": ["id", "user_id", "kid_id", "name", "avatar", "feed_count",
             "water_count", "last_water_date", "last_purr_date", "created_at"],
}
# 有显式 id 的表：迁移后需把序列拨到 max(id)
SEQ_FIX = {"custom_tasks": ("custom_tasks_id_seq", "id")}


def main():
    lite = sqlite3.connect(SQLITE_PATH)
    lite.row_factory = sqlite3.Row
    pg = psycopg2.connect(**PG)
    total = 0
    for table, cols in TABLES.items():
        rows = lite.execute("SELECT %s FROM %s" % (", ".join(cols), table)).fetchall()
        if not rows:
            print("[skip] %-14s (空)" % table)
            continue
        sql = "INSERT INTO %s (%s) VALUES (%s) ON CONFLICT DO NOTHING" % (
            table, ", ".join(cols), ", ".join(["%s"] * len(cols)))
        cur = pg.cursor()
        n = 0
        for r in rows:
            cur.execute(sql, tuple(r[c] for c in cols))
            n += cur.rowcount
        print("[ok]   %-14s %d/%d 行写入" % (table, n, len(rows)))
        total += n
    # 序列对齐
    for table, (seq, idcol) in SEQ_FIX.items():
        cur = pg.cursor()
        cur.execute("SELECT COALESCE(MAX(%s),0) FROM %s" % (idcol, table))
        mx = cur.fetchone()[0]
        cur.execute("SELECT setval('%s', %s)" % (seq, mx))
        print("[ok]   %-14s 序列 %s → %s" % (table, seq, cur.fetchone()[0]))
    pg.commit()
    pg.close()
    lite.close()
    print("迁移完成，本次新写入 %d 行" % total)


if __name__ == "__main__":
    main()
