#!/bin/bash
# ============================================================
# kids 系统容器出站白名单（可选安全加固，共享 PG 版示例）
# 作用：即使 kids 后端被攻破，也无法横向访问内网/公网/其他业务。
# 用法：真实网络参数写在编排目录下的 egress_guard.env（该文件不会被代码覆盖），
#       本脚本只带通用示例值；修改 conf 后手动执行一次验证，再配合
#       kids-egress-guard.service 开机常驻（见 ../DEPLOY.md 注意事项）。
# 拓扑示例：backend 接两张桥（应用桥 + DB 桥），nginx 接应用桥，DB 在 DB 网络上。
# ============================================================
set -e

# 读取环境专属配置（存在则覆盖下方示例值；路径可用 EGRESS_CONF 环境变量指定）
EGRESS_CONF="${EGRESS_CONF:-/etc/kids/egress_guard.env}"
[ -f "$EGRESS_CONF" ] && . "$EGRESS_CONF"

# ===== 通用示例值（被 egress_guard.env 覆盖） =====
BACKEND_APPNET="${BACKEND_APPNET:-172.29.0.10}"   # backend 在应用桥(kids-net)上的 IP
BACKEND_DBNET="${BACKEND_DBNET:-172.30.0.10}"     # backend 在 DB 网络上的 IP
NGINX_IP="${NGINX_IP:-172.29.0.11}"               # nginx 在应用桥上的 IP
PG_IP="${PG_IP:-172.30.0.2}"                      # PostgreSQL 容器 IP
APP_NET_GW="${APP_NET_GW:-172.29.0.1}"            # 应用桥网关（Docker 内置 DNS）
DB_NET_GW="${DB_NET_GW:-172.30.0.1}"              # DB 网络网关
BACKEND_PORT="${BACKEND_PORT:-5566}"
# ==================================

CHAIN="KIDS_EGRESS"

modprobe br_netfilter 2>/dev/null || true
sysctl -w net.bridge.bridge-nf-call-iptables=1 >/dev/null 2>&1 || true

iptables -N "$CHAIN" 2>/dev/null || iptables -F "$CHAIN"

# 1) 已建立连接的返回包
iptables -A "$CHAIN" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT

# 2) backend → PostgreSQL:5432（唯一数据库通道）
iptables -A "$CHAIN" -s "$BACKEND_DBNET"/32 -d "$PG_IP"/32 -p tcp --dport 5432 -j ACCEPT

# 3) Docker 内置 DNS（两张桥网关 53，否则容器内解析不到主机名）
iptables -A "$CHAIN" -s "$BACKEND_APPNET"/32 -d "$APP_NET_GW"/32 -p udp --dport 53 -j ACCEPT
iptables -A "$CHAIN" -s "$BACKEND_APPNET"/32 -d "$APP_NET_GW"/32 -p tcp --dport 53 -j ACCEPT
iptables -A "$CHAIN" -s "$NGINX_IP"/32 -d "$APP_NET_GW"/32 -p udp --dport 53 -j ACCEPT
iptables -A "$CHAIN" -s "$NGINX_IP"/32 -d "$APP_NET_GW"/32 -p tcp --dport 53 -j ACCEPT
iptables -A "$CHAIN" -s "$BACKEND_DBNET"/32 -d "$DB_NET_GW"/32 -p udp --dport 53 -j ACCEPT
iptables -A "$CHAIN" -s "$BACKEND_DBNET"/32 -d "$DB_NET_GW"/32 -p tcp --dport 53 -j ACCEPT

# 4) nginx → backend（同桥）
iptables -A "$CHAIN" -s "$NGINX_IP"/32 -d "$BACKEND_APPNET"/32 -p tcp --dport "$BACKEND_PORT" -j ACCEPT

# 5) 其余来自 kids 两容器的出站一律丢弃
iptables -A "$CHAIN" -s "$BACKEND_APPNET"/32 -j DROP
iptables -A "$CHAIN" -s "$BACKEND_DBNET"/32   -j DROP
iptables -A "$CHAIN" -s "$NGINX_IP"/32        -j DROP

iptables -C DOCKER-USER -j "$CHAIN" 2>/dev/null || iptables -I DOCKER-USER 1 -j "$CHAIN"
echo "KIDS_EGRESS 已生效："
iptables -L "$CHAIN" -n --line-numbers
