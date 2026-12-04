#!/bin/sh
# 打包本扩展为 .vsix（无需 vsce，手工构造 OPC 包）
#
# 用法：sh scripts/package.sh
# 产物：antigravity-assistant-<version>.vsix

set -eu

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
VERSION=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT_DIR/package.json" | head -1)
PUBLISHER=$(sed -n 's/.*"publisher"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT_DIR/package.json" | head -1)
NAME="antigravity-assistant"
STAGE="$ROOT_DIR/.build/vsix"

echo "版本：$VERSION"
rm -rf "$STAGE"
mkdir -p "$STAGE/extension"

# 只拷贝运行必需的文件
cp "$ROOT_DIR/package.json" "$STAGE/extension/"
cp "$ROOT_DIR/extension.cjs" "$STAGE/extension/"
cp -R "$ROOT_DIR/src" "$STAGE/extension/"
cp -R "$ROOT_DIR/media" "$STAGE/extension/"

# 语言包：package.json 里的 %cmd.refresh% 等占位符靠它们解析，
# 缺失时命令面板与设置界面会直接显示占位符原文
cp "$ROOT_DIR/package.nls.json" "$STAGE/extension/"
cp "$ROOT_DIR/package.nls.zh-cn.json" "$STAGE/extension/"

# 文档：README 供扩展页展示，CHANGELOG 与 LICENSE 供变更记录与许可证查看
cp "$ROOT_DIR/README.md" "$STAGE/extension/"
cp "$ROOT_DIR/README.en.md" "$STAGE/extension/"
cp "$ROOT_DIR/CHANGELOG.md" "$STAGE/extension/"
cp "$ROOT_DIR/LICENSE" "$STAGE/extension/LICENSE.txt"

cat > "$STAGE/[Content_Types].xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="js" ContentType="application/javascript"/>
  <Default Extension="mjs" ContentType="application/javascript"/>
  <Default Extension="svg" ContentType="image/svg+xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="md" ContentType="text/markdown"/>
  <Default Extension="txt" ContentType="text/plain"/>
</Types>
XML

cat > "$STAGE/extension.vsixmanifest" <<XML
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="zh-CN" Id="$NAME" Version="$VERSION" Publisher="$PUBLISHER" />
    <DisplayName>Antigravity Assistant</DisplayName>
    <Description xml:space="preserve">只读展示当前账号 Gemini 额度、当前会话上下文占用与最近调用的生成速度。</Description>
    <Tags></Tags>
    <Categories>Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.94.0" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.EnabledApiProposals" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
  </Assets>
</PackageManifest>
XML

OUTPUT="$ROOT_DIR/$NAME-$VERSION.vsix"
rm -f "$OUTPUT"
(cd "$STAGE" && zip -q -r -X "$OUTPUT" '[Content_Types].xml' extension.vsixmanifest extension)

echo "已生成：$OUTPUT"
echo "大小：$(du -h "$OUTPUT" | cut -f1)"
