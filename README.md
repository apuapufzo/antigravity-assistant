<p align="center">
  <img src="media/icon.png" width="128" height="128" alt="Antigravity Assistant 图标">
</p>

<h1 align="center">Antigravity Assistant（AGA）</h1>

<p align="center">Antigravity IDE 的<b>只读</b>用量看板：状态栏一行动态摘要，侧边栏三张卡片，全部数据取自本机 <code>agy</code> agent hub 的只读 RPC，不碰凭据、不发外部请求。</p>

## 安装

扩展市场地址：<https://open-vsx.org/extension/apuapufzo/antigravity-assistant>

本扩展依赖本机运行的 Antigravity agent hub，**只在 Antigravity IDE 内有效**：装到普通 VS Code 里会一直显示未连接，因为那里没有 `agy` 进程。

1. 打开扩展视图（`Cmd+Shift+X`），搜索 `Antigravity Assistant`，确认发布者为 `apuapufzo`；
2. 安装后按 `Cmd+Shift+P` → `Developer: Reload Window`；
3. 活动栏出现 Antigravity Assistant 图标，点开即是面板。

离线安装：

```sh
antigravity-ide --install-extension antigravity-assistant-<版本>.vsix
```

## 能力一览

1. **账号额度** — 接口返回的全部额度分组（如 `Gemini`、`Claude`）逐行展示 5 小时 / 周剩余百分比、进度条与重置倒计时（分组名显示模型简称，去掉了 `Models` 后缀，完整名保留在 tooltip）；工具条「设置」可按分组勾选显示，默认全选，未列出的分组说明当前套餐未提供。

2. **套餐档位** — 账号卡展示真实订阅档位，而不只是接口返回的 `planName`。上游对 Pro 与 Ultra 都返回 `"Pro"`、且不区分试付费，因此档位改为依据 `userTier` 还原，渲染为 `Free`、`Pro`、`Pro 试用`、`Ultra 5×`、`Ultra 20×`，各有配色。

3. **当前会话上下文** — 已用 / 上限、Token 构成分段条，可展开为「构成明细」图例（色块 · 中文名称 · Token 数 · 占比），并列出常驻开销（Rules / Skills / MCP）；支持复制会话引用（粘贴即变芯片）与手动切换跟随的会话。

4. **最近调用列表** — 每次调用的时间（单行 `MM-DD HH:mm`）、模型与**思考强度**（`low` / `medium` / `high`）、请求级吞吐（`tok/s`，含首字等待，口径与 `antigravity-usage-monitor` 一致；悬停可看吐字速率）、首字延迟、缓存命中率（三色阈值），列表占满剩余高度并内部滚动，面板整体不滚动。

5. **Token 统计** — 独立的「统计」页聚合历史 Token 用量（输入 / 输出 / 其中思考 / 缓存读取），支持今天 / 7 天 / 30 天 / 全部。最近 14 天趋势图按模型堆叠，模型排行与之共用同一套配色。停留在此页时每 60 秒自动增量刷新，手动「刷新」可强制全量重扫。

6. **中英双语** — 界面语言跟随 VS Code，状态栏、面板、命令标题与设置项描述均提供中英文。

## 状态栏

```
🟢 Gemini: 5小时 96% / 周 75% | 🟢 上下文 10% | 35.6 tok/s · 5.9s
```

- 前缀取首个可见分组的简称（`Gemini Models` → `Gemini`）
- 圆点按两个窗口中更紧张的剩余量分级：`<10%` 红、`10%~25%` 黄、`>25%` 绿（与官方 View Usage 面板阈值一致）
- 上下文前另有**独立的灯**，按上下文的剩余空间套用同一套阈值（已用 <75% 绿、75%~90% 黄、>90% 红）；形状为圆点，与行首额度灯视觉尺寸一致
- 最近一次调用超过 5 分钟未更新时，速度与首字归零为 `--`

## 设置（额度分组勾选）

工具条最右侧的齿轮按钮打开设置浮层：

- 列出接口当前返回的全部额度分组，勾选即显示、取消即隐藏，即时生效并写回 `agideLite.hiddenGroups`；
- 默认全部勾选；将来套餐新增分组也会默认勾选，无需重新配置；
- 全部分组被取消时，额度卡提示「已隐藏全部额度分组」，状态栏回落为 `--`。

> 本机 Pro 账号实测只返回 `Gemini Models`；Claude 模型在 `GetAvailableModels` 中存在但标记为
> `disabled: true`（"Not included with your current plan"），因此设置里看不到 Claude 分组——
> 这是数据本身如此，套餐包含后会自动出现。

## 侧边栏

- 账号卡：邮箱（可打码）、当前激活、套餐、按分组展示 5h/周百分比与进度条（分组名用简称，如 `Gemini`），展开后显示额度描述与圆环；工具条「设置」可按分组勾选显示（默认全选）
- 上下文：行首红绿灯圆点（与状态栏同档位）、已用 / 上限、构成分段条（可展开为「构成明细」图例：色块 · 中文名称 · Token 数 · 占比）、常驻开销（Rules / Skills / MCP）
- 最近调用：`时间 / 模型(含英文思考强度) / 速度(请求级 tok/s) / 首字 / 缓存`，默认最近 50 条；时间单行显示 `MM-DD HH:mm`；速度悬停可看吐字速率与 Token/耗时明细；列表占满剩余高度并在内部滚动，面板本身不滚动
- 统计：时间窗切换、总 Token、指标网格、最近 14 天按模型堆叠趋势图、模型排行
- 账号卡与当前会话卡均可点击整卡折叠/展开，展开区带高度与淡入过渡

## 数据来源

全部来自本地 `agy --hub` 进程提供的只读 RPC：

| 用途 | 方法 |
|---|---|
| 额度 | `RetrieveUserQuotaSummary` |
| 账号 | `GetUserStatus` |
| 会话列表 | `GetAllCascadeTrajectories` |
| 上下文 + 速度 + 思考强度 | `GetCascadeTrajectoryGeneratorMetadata` |
| 步骤时间戳 | `GetCascadeTrajectory` |
| 常驻开销 | `GetTokenBase` |

hub 的端口取自进程命令行 `--hub-port`，CSRF token 依次尝试
命令行 `--csrf_token` → 进程环境变量 `ANTIGRAVITY_SERVER_CSRF_TOKEN` → 页面内嵌配置。

统计另需枚举磁盘上的会话数据库（`conversations/*.db`），因为 hub 只返回当前活跃会话。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `agideLite.quotaRefreshSec` | 30 | 额度刷新间隔（秒） |
| `agideLite.contextRefreshSec` | 2 | 生成中的上下文刷新间隔（秒），空闲降为 15 秒 |
| `agideLite.rowLimit` | 50 | 调用列表条数 |
| `agideLite.maskEmail` | true | 是否对邮箱打码 |
| `agideLite.hiddenGroups` | `[]` | 被隐藏的额度分组名；空数组 = 全部显示，由面板「设置」写回 |

## 安全边界

- **只读**：仅调用 `Get*` 类 RPC，不写 IDE 状态、不改设备标识、不杀进程
- **不碰凭据**：不读写 `oauth_creds.json` / `state.vscdb`
- **无外网**：所有请求指向 `127.0.0.1`，不含任何外部域名与埋点
- **无依赖**：无 npm 运行时依赖，不引入外部字体

## 命令

| 命令 | 说明 |
|---|---|
| `Antigravity Assistant: 刷新数据` | 强制全量刷新 |
| `Antigravity Assistant: 打开面板` | 聚焦侧边栏 |
| `Antigravity Assistant: 切换跟随的会话` | 手动锁定上下文归属的会话 |
| `Antigravity Assistant: 复制诊断信息` | 复制脱敏后的连接与耗时信息 |
| `Antigravity Assistant: 复制会话纯文本` | 复制会话名 / ID / 本机目录三行（面板「复制」输出的是芯片语法） |

## 已知限制

- 无法获知「当前正在查看的会话」这一权威信号（依赖 proposed API，第三方扩展被白名单拦截），
  改为按「运行中 → 同工作区 → 最近提问」推断，并提供手动锁定兜底
- 上下文归属多窗口场景下可能与实际窗口不一致
- 速度取**请求级口径**（输出 Token / 总耗时，含首字等待）：步骤被取消/报错、或总耗时 < 0.5 秒时显示 `-`；
  输出 < 50 Token 的短样本照常显示，但悬停会标注样本偏短
- 思考强度取自模型展示名的括号（如 `Gemini 4 Hydrogen (High)` → `high`）；接口未提供时该列留空
- 统计页需要扫描磁盘上的会话数据库，首次全量约 12 秒，之后为增量
- `Free` 与 `Ultra` 档位依据 `userTier` 命名推断，目前只有 `Pro` 与 `Pro 试用` 在真实账号上验证过

## 许可证

[MIT](LICENSE)
