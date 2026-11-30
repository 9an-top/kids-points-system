#!/bin/bash
# ============================================================
# kids 双仓同步脚本（在仓库根目录执行，Git Bash）
#   用法: bash kids/deploy/push-github.sh [版本号标签，如 V3.4，可留空]
#   目标1: 主仓 origin —— 推 main（完整历史）+ 可选版本标签
#   目标2: GitHub 镜像仓 —— 只推 kids/ 最新源码的「单一快照提交」，
#          不含任何历史提交、不含旧标签（避免把内部历史暴露到外部仓库）
# 认证: GitHub 凭据读 ~/.git-credentials（credential.helper store），脚本内不含密钥
# 网络: 推送前解除本机代理；git 需 http.sslBackend=openssl
# 环境变量可覆盖: GH_REPO（GitHub 镜像仓地址）
# ============================================================
set -e

GH_REPO="${GH_REPO:-https://github.com/9an-top/kids-points-system.git}"
TAG="${1:-}"
SRC_SHA="$(git rev-parse --short main)"
MSG="kids 儿童积分系统 最新源码快照 (main@${SRC_SHA})，不含历史提交"

# ---------- 目标1：主仓（全历史） ----------
echo "[1/4] push origin main..."
git push origin main
if [ -n "$TAG" ]; then
  git tag -a "$TAG" -m "kids $TAG" 2>/dev/null || true
  git push origin "$TAG"
fi

# ---------- 目标2：GitHub（仅 kids 最新源码快照） ----------
# 临时目录放在仓库目录下（避免 MSYS /tmp 与 Windows git 路径不兼容）
# 打包流直接管道解到快照目录，不留 tar 包文件（否则会被一并提交上去）
WORK="$(pwd)/.gh-snapshot-tmp"
rm -rf "$WORK" && mkdir -p "$WORK"
echo "[2/4] export kids/ snapshot -> $WORK"
git archive --format=tar main -- kids/ | tar -x -C "$WORK"
mv "$WORK"/kids/* "$WORK"/
rmdir "$WORK/kids"

echo "[3/4] init snapshot repo (single commit, no history)"
cd "$WORK"
git init -q -b main
git add -A
# 提交作者取当前 git 配置（不硬编码账号信息）
git -c user.name="$(git config user.name || echo kids-sync)" \
    -c user.email="$(git config user.email || echo kids-sync@localhost)" \
    commit -q -m "$MSG"

echo "[4/4] push GitHub main (force, snapshot only)"
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u all_proxy \
    GIT_TERMINAL_PROMPT=0 git -c http.sslBackend=openssl \
    push --force "$GH_REPO" main:main

cd / && rm -rf "$WORK"
echo "DONE: origin main${TAG:+ +$TAG} 与 GitHub main（无历史快照）已同步"
echo "若第 4 步网络失败，改用备用脚本: python kids/deploy/push-github-api.py"
