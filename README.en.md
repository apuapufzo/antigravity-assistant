<p align="center">
  <img src="media/icon.png" width="128" height="128" alt="Antigravity Assistant icon">
</p>

<h1 align="center">Antigravity Assistant (AGA)</h1>

<p align="center">A <b>read-only</b> usage dashboard for Antigravity IDE: one status-bar line and three sidebar cards, all fed by read-only RPC against the local <code>agy</code> agent hub. No credentials touched, no external requests.</p>

## Installation

Marketplace: <https://open-vsx.org/extension/apuapufzo/antigravity-assistant>

This extension depends on the locally running Antigravity agent hub and **only works inside Antigravity IDE**. Installed in plain VS Code it will stay disconnected, because there is no `agy` process there.

1. Open the Extensions view (`Cmd+Shift+X`) and search for `Antigravity Assistant`; the publisher is `apuapufzo`.
2. After installing, run `Cmd+Shift+P` → `Developer: Reload Window`.
3. An Antigravity Assistant icon appears in the activity bar; click it to open the panel.

Offline install:

```sh
antigravity-ide --install-extension antigravity-assistant-<version>.vsix
```

## Features

1. **Account quota** — every quota group returned by the API (for example `Gemini`, `Claude`) is shown with its 5-hour / weekly remaining percentage, progress bar and reset countdown. Group names use the short form (`Models` suffix stripped); the full name stays in the tooltip. The toolbar's Settings button picks which groups to show — all selected by default.

2. **Plan tier badge** — the account card shows the real subscription tier, not just the raw `planName` the API reports. Because the upstream API returns `"Pro"` for both Pro and Ultra and does not distinguish paid from trial, the badge is derived from `userTier` and rendered as `Free`, `Pro`, `Pro Trial`, `Ultra 5x` or `Ultra 20x`, each in its own color.

3. **Current session context** — used / limit plus a token-composition bar that expands into a Breakdown legend (swatch · name · tokens · share), and base overhead (Rules / Skills / MCP). Supports copying a session reference (pasting it turns into a chip) and manually switching the followed session.

4. **Recent calls** — per-call time (single-line `MM-DD HH:mm`), model with **thinking level** (`low` / `medium` / `high`), request-level throughput (`tok/s`, including time to first token, same metric as `antigravity-usage-monitor`; hover for streaming rate), time to first token, and cache hit rate (three-tier colors). The list fills the remaining height and scrolls internally; the panel itself never scrolls.

5. **Token statistics** — a separate Stats tab aggregates historical token usage (input / output / thinking / cache read) over Today, 7 days, 30 days or All. It shows a 14-day chart stacked by model and a model ranking, both sharing the same palette. While the tab stays in front it refreshes incrementally every 60 seconds; a manual Refresh forces a full rescan.

6. **Two languages** — the UI follows the VS Code display language. Chinese and English are both supported for the status bar, the panel, command titles and setting descriptions.

## Status bar

```
🟢 Gemini: 5h 96% / wk 75% | 🟢 Context 10% | 35.6 tok/s · 5.9s
```

- The prefix is the short name of the first visible group (`Gemini Models` → `Gemini`).
- The dot reflects whichever window is tighter: `<10%` red, `10%~25%` yellow, `>25%` green (same thresholds as the official View Usage panel).
- Context has its **own dot**, applying the same thresholds to remaining context space (used <75% green, 75%~90% yellow, >90% red). It is a circle so it matches the quota dot visually.
- When the latest call is older than 5 minutes, speed and time to first token reset to `--`.

## Settings (quota group selection)

The gear button at the far right of the toolbar opens a popover:

- It lists every quota group the API currently returns. Checking shows the group, unchecking hides it — effective immediately and written back to `agideLite.hiddenGroups`.
- Everything is checked by default; groups added to your plan later are checked automatically.
- If every group is unchecked, the quota card shows "All quota groups are hidden" and the status bar falls back to `--`.

> On a local Pro account only `Gemini Models` is returned. Claude models exist in `GetAvailableModels`
> but are flagged `disabled: true` ("Not included with your current plan"), which is why no Claude group
> appears — the data itself says so, and the group will show up once the plan includes it.

## Sidebar

- **Account card**: email (maskable), active badge, plan tier, per-group 5h/weekly percentages and bars (short names such as `Gemini`); expanding it shows quota descriptions and rings. Both the account card and the session card collapse/expand by clicking anywhere on the card, with a height and fade transition.
- **Context**: traffic-light dot (same tiers as the status bar), used / limit, composition bar (expandable into the Breakdown legend), base overhead.
- **Recent calls**: `Time / Model (with thinking level) / Speed (request-level tok/s) / TTFT / Cache`, 50 rows by default. Hovering the speed reveals streaming rate and token/duration details.
- **Stats**: window chips, total tokens, a metric grid, a 14-day chart stacked by model, and a model ranking.

## Data source

Everything comes from read-only RPC on the local `agy --hub` process:

| Purpose | Method |
|---|---|
| Quota | `RetrieveUserQuotaSummary` |
| Account | `GetUserStatus` |
| Session list | `GetAllCascadeTrajectories` |
| Context + speed + thinking level | `GetCascadeTrajectoryGeneratorMetadata` |
| Step timestamps | `GetCascadeTrajectory` |
| Base overhead | `GetTokenBase` |

The hub port comes from the process command line (`--hub-port`). The CSRF token is tried in order:
command-line `--csrf_token` → process environment `ANTIGRAVITY_SERVER_CSRF_TOKEN` → config embedded in the page.

Statistics additionally enumerate session databases on disk (`conversations/*.db`), because the hub only
reports the currently active session.

## Configuration

| Key | Default | Description |
|---|---|---|
| `agideLite.quotaRefreshSec` | 30 | Quota refresh interval, in seconds |
| `agideLite.contextRefreshSec` | 2 | Context refresh interval while generating, in seconds; falls back to 15 s when idle |
| `agideLite.rowLimit` | 50 | Number of recent calls to show |
| `agideLite.maskEmail` | true | Whether to mask the account email |
| `agideLite.hiddenGroups` | `[]` | Hidden quota group names; an empty array shows all, written by the panel's Settings |

## Security boundaries

- **Read-only**: only `Get*` RPCs; never writes IDE state, never touches device identifiers, never kills processes.
- **No credentials**: does not read or write `oauth_creds.json` / `state.vscdb`.
- **No external network**: every request targets `127.0.0.1`; no third-party domains, no telemetry.
- **No dependencies**: no npm runtime dependencies, no external fonts.

## Commands

| Command | Description |
|---|---|
| `Antigravity Assistant: Refresh Data` | Force a refresh |
| `Antigravity Assistant: Open Panel` | Focus the sidebar |
| `Antigravity Assistant: Switch Followed Conversation` | Manually pin the session that owns the context figures |
| `Antigravity Assistant: Copy Diagnostics` | Copy anonymized connection and timing info |
| `Antigravity Assistant: Copy Session as Plain Text` | Copy session name / ID / local path as three lines (the panel's Copy button emits chip syntax instead) |

## Known limitations

- There is no authoritative signal for "the session currently on screen" (it needs a proposed API that third-party extensions are not whitelisted for). The extension infers it as running → same workspace → most recent input, with manual pinning as a fallback.
- In multi-window setups the context figures may not match the window you are looking at.
- Speed uses the **request-level metric** (output tokens / total duration, including time to first token). Cancelled or failed steps and durations under 0.5 s show `-`. Samples below 50 output tokens are still shown but flagged as short in the tooltip.
- Thinking level is parsed from the model display name (for example `Gemini 4 Hydrogen (High)` → `high`); the column stays empty when the API does not provide it.
- The Stats tab scans session databases on disk; the first full scan takes around 12 seconds, later runs are incremental.
- Free and Ultra tiers are classified from `userTier` naming; only Pro and Pro Trial have been verified on a real account.

## License

[MIT](LICENSE)
