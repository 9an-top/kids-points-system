#!/usr/bin/env python3
# ============================================================
# kids -> GitHub 备用推送（Contents/Blobs API 通道）
# 适用：git 直推 GitHub 被网络中断/连接重置时。
#   用法: python kids/deploy/push-github-api.py [版本标签，可留空]
#   仅推 kids/ 最新源码的单一快照提交（无历史、无旧标签）。
#   主仓侧请照常 git push origin main（见 push-github.sh）。
# 认证: 从 ~/.git-credentials 提取 GitHub 凭据，脚本内不含密钥。
# 说明: 直接读 git archive 的 tar 流、以 JSON 正确编码上传——
#       不产生任何临时文件，不会把打包文件混入仓库，
#       也不会出现内容被二次 base64 的乱码问题。
# 可覆盖环境变量: GH_OWNER_REPO（默认 9an-top/kids-points-system）
# ============================================================
import base64
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import urllib.request

REPO = os.environ.get("GH_OWNER_REPO", "9an-top/kids-points-system")
BRANCH = "main"
API = "https://api.github.com/repos/%s/git" % REPO


def token():
    cred = os.path.expanduser("~/.git-credentials")
    with open(cred, encoding="utf-8") as f:
        m = re.search(r"github_pat_[A-Za-z0-9_]+", f.read())
    if not m:
        sys.exit("找不到 GitHub 凭据（~/.git-credentials），请先配置 credential.helper store")
    return m.group(0)


def post(path, payload, tok):
    data = json.dumps(payload).encode("utf-8")  # json.dumps 保证中文/引号正确转义
    req = urllib.request.Request(API + path, data=data, method="POST", headers={
        "Authorization": "Bearer " + tok,
        "Content-Type": "application/json",
        "Accept": "application/vnd.github+json",
        "User-Agent": "kids-push-snapshot",
    })
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read().decode("utf-8"))


def upload_blob(data, tok):
    """文本以 UTF-8 原文上传；二进制用 base64 + encoding 字段。
    （上一版乱码根因：把 base64 串当正文上传却不声明 encoding。）"""
    try:
        payload = {"content": data.decode("utf-8")}          # 文本：原文直传
    except UnicodeDecodeError:
        payload = {"content": base64.b64encode(data).decode("ascii"),
                   "encoding": "base64"}                     # 二进制：显式声明
    return post("/blobs", payload, tok)


def main():
    tag = sys.argv[1] if len(sys.argv) > 1 else ""
    tok = token()

    src_sha = subprocess.run(["git", "rev-parse", "--short", "main"],
                             capture_output=True, text=True).stdout.strip()
    msg = "kids 儿童积分系统 最新源码快照 (main@%s)，不含历史提交" % src_sha

    # 直接取 tar 流，不落任何临时文件
    out = subprocess.run(["git", "archive", "--format=tar", "main", "--", "kids/"],
                         capture_output=True).stdout
    if not out:
        sys.exit("git archive 输出为空")
    tf = tarfile.open(fileobj=io.BytesIO(out))

    entries, n = [], 0
    for m in tf.getmembers():
        if not m.isfile() or not m.name.startswith("kids/"):
            continue
        rel = m.name[5:]
        data = tf.extractfile(m).read()
        blob = upload_blob(data, tok)
        mode = "100755" if rel.endswith(".sh") else "100644"
        entries.append({"path": rel, "mode": mode, "type": "blob", "sha": blob["sha"]})
        n += 1
    print("blobs: %d" % n)

    tree = post("/trees", {"tree": entries}, tok)
    commit = post("/commits", {"message": msg, "tree": tree["sha"]}, tok)

    # 强制更新分支引用（PATCH refs，force）
    data = json.dumps({"sha": commit["sha"], "force": True}).encode()
    req = urllib.request.Request(API + "/refs/heads/" + BRANCH, data=data, method="PATCH",
                                 headers={"Authorization": "Bearer " + tok,
                                          "Content-Type": "application/json",
                                          "Accept": "application/vnd.github+json",
                                          "User-Agent": "kids-push-snapshot"})
    with urllib.request.urlopen(req) as r:
        ref = json.loads(r.read().decode())
    print("DONE: GitHub %s = %s（%d 文件，无历史快照）" % (BRANCH, ref["object"]["sha"][:10], n))

    if tag:
        url = ("https://api.github.com/repos/%s/git/refs" % REPO).encode()
        data = json.dumps({"ref": "refs/tags/" + tag, "sha": commit["sha"]}).encode()
        req = urllib.request.Request("https://api.github.com/repos/%s/git/refs" % REPO,
                                     data=data, method="POST",
                                     headers={"Authorization": "Bearer " + tok,
                                              "Content-Type": "application/json",
                                              "Accept": "application/vnd.github+json",
                                              "User-Agent": "kids-push-snapshot"})
        try:
            with urllib.request.urlopen(req) as r:
                print("tag %s -> %s" % (tag, json.loads(r.read().decode())["object"]["sha"][:10]))
        except urllib.error.HTTPError as e:
            print("tag %s 创建失败(HTTP %d，可能已存在): %s" % (tag, e.code, e.read().decode()[:120]))


if __name__ == "__main__":
    main()
