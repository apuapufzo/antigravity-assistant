#!/bin/sh
# 发布到 Open VSX（Antigravity IDE 的扩展市场源）
#
# 前置条件（只需做一次）：
#   1. 用 GitHub 账号登录 https://open-vsx.org，签署 Eclipse Publisher Agreement
#   2. 头像 → Settings → Access Tokens → Generate New Token，复制 token
#
# 用法：
#   OVSX_TOKEN=<你的token> sh scripts/publish.sh
#
# 说明：token 只从环境变量读取，不落盘、不写日志。脚本会先用 vsce 打包，
# 再用 ovsx 上传，产物是标准 vsix（不用手工 zip）。

set -eu

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT_DIR"

# 终端里没有 node/npx（例如未加载 nvm）时，回落到本机已知路径
if ! command -v npx >/dev/null 2>&1; then
  export PATH="$HOME/.nvm/versions/node/v22.23.4/bin:$PATH"
fi
NODE_BIN=$(command -v node)

J() { "$NODE_BIN" -p "require('./package.json').$1"; }

NAME=$(J name)
VERSION=$(J version)
PUBLISHER=$(J publisher)
VSIX="$ROOT_DIR/$PUBLISHER-$NAME-$VERSION.vsix"

if [ -z "${OVSX_TOKEN:-}" ]; then
  echo "缺少 OVSX_TOKEN 环境变量。" >&2
  echo "用法：OVSX_TOKEN=<你的token> sh scripts/publish.sh" >&2
  exit 1
fi

if [ "$PUBLISHER" = "local" ]; then
  echo "package.json 的 publisher 仍是 local，无法发布。" >&2
  exit 1
fi

echo "扩展：$PUBLISHER.$NAME@$VERSION"

# 1. 打包（vsce 生成标准 vsix，Open VSX 明确要求标准打包工具）
echo "→ 打包…"
npx --yes @vscode/vsce package --no-dependencies --out "$VSIX"

# 2. 创建命名空间（已存在会失败，属正常，忽略）
echo "→ 确认命名空间 $PUBLISHER …"
npx --yes ovsx create-namespace "$PUBLISHER" -p "$OVSX_TOKEN" || \
  echo "  （命名空间已存在或创建失败，继续发布）"

# 3. 上传
echo "→ 上传到 Open VSX …"
npx --yes ovsx publish "$VSIX" -p "$OVSX_TOKEN"

echo "完成。等待 5-10 秒审核扫描后，可在以下地址查看："
echo "https://open-vsx.org/extension/$PUBLISHER/$NAME"
