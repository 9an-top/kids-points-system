#!/bin/bash
# postgres 官方镜像首次初始化脚本：
#   1) 建应用角色 kids（仅 DML） 2) 建 kids 库 3) 执行 /schema.sql 建表 + GRANT
set -euo pipefail

PSQL="psql -v ON_ERROR_STOP=1 -U postgres"

# 应用角色（密码由 compose 注入 KIDS_APP_PASSWORD）
$PSQL <<-EOSQL
	CREATE ROLE kids LOGIN PASSWORD '${KIDS_APP_PASSWORD}';
	CREATE DATABASE kids OWNER postgres;
EOSQL

# 建表 + 最小权限 GRANT（脚本 owner 语义均为 postgres）
$PSQL -d kids -f /schema.sql

echo "KIDS_PG_INIT_DONE"
