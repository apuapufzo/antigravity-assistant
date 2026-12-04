/**
 * @fileoverview Antigravity Assistant（AGA）扩展入口。
 *
 * 三处呈现：
 * - 状态栏：圆点（额度档位）+ 5h/周剩余 + 上下文占用 + 纯生成速度 + 首字延迟；
 * - 侧边栏 webview：账号卡（可展开额度详情）+ 上下文占用 + 最近调用列表；
 * - 命令：刷新、打开面板、切换会话、复制诊断信息。
 *
 * 全程只读：仅调用 `Get*` 类 RPC，不写 IDE 状态、不读写凭据、不访问外部网络。
 */

const vscode = require('vscode');

/** @type {Promise<object>|null} 数据模块的单例 Promise */
let modsPromise = null;
/**
 * 文案取值函数。数据模块加载前返回 key 本身（不会崩，只是短暂显示键名），
 * 加载后由 i18n.t 接管。
 *
 * @type {(key: string) => string}
 */
let T = (key) => key;
/** @type {object|null} i18n 模块引用，供 buildHtml 取整表注入 webview */
let i18nRef = null;
/** @type {vscode.StatusBarItem|null} 状态栏项 */
let statusItem = null;
/** @type {vscode.WebviewView|null} 当前面板视图 */
let currentView = null;
/** @type {vscode.ExtensionContext|null} 扩展上下文 */
let extensionContext = null;
/** @type {NodeJS.Timeout|null} 主调度定时器 */
let ticker = null;

/** 运行中状态标记 */
const RUNNING_STATUS = 'CASCADE_RUN_STATUS_RUNNING';
/** 主循环心跳间隔 */
const TICK_MS = 1000;
/** 空闲时上下文刷新间隔（秒） */
const IDLE_CONTEXT_REFRESH_SEC = 15;
/**
 * 停在统计页时的自动增量刷新间隔（秒）。
 *
 * 只做增量（未变化的会话直接命中缓存），成本约几十毫秒；全量重扫要十余秒，
 * 因此不挂在主循环上，仍由统计页「刷新」按钮手动触发。
 */
const STATS_AUTO_REFRESH_SEC = 60;

/** 扩展运行时状态 */
const state = {
  account: null,
  quota: null,
  context: null,
  rows: [],
  summaries: [],
  conversationId: '',
  conversationTitle: '',
  conversationSource: 'none',
  runningCount: 0,
  base: null,
  baseTried: false,
  error: null,
  hubReady: false,
  lastQuotaAtMs: 0,
  lastContextAtMs: 0,
  lastQuotaAttemptMs: 0,
  lastContextAttemptMs: 0,
  quotaInFlight: false,
  contextInFlight: false,
  /** 用户点「会话刷新」时的进行中标记，用于按钮态与防重入 */
  sessionRefreshing: false,
  diag: { quotaMs: 0, contextMs: 0, hubPort: 0 },
  stats: {
    /** 面板顶部的 tab：overview（概览）或 stats（统计） */
    tab: 'overview',
    /** 当前统计时间窗 */
    window: 'today',
    /** 会话级聚合缓存：{ [id]: { mtimeMs, data } } */
    sessions: {},
    /** 正在扫描的进度，null 表示空闲 */
    scanning: null,
    /** 当前窗口的汇总结果 */
    result: null,
    /** 扫描完成时间 */
    lastScanAtMs: 0,
    /** 统计错误信息 */
    error: null,
    /** 是否已从磁盘载入缓存 */
    cacheLoaded: false,
    /** 扫描是否进行中（避免重入） */
    scanBusy: false,
    /** 上次扫描失败的会话数 */
    lastFailed: 0,
  },
};

/** 逐次调用元数据缓存（按会话与步骤指纹失效） */
const metaCache = {
  cascadeId: '',
  totalSteps: -1,
  lastModifiedMs: 0,
  entries: [],
  stepInfo: { times: new Map(), meta: new Map() },
};

/**
 * 懒加载 ESM 数据模块（失败时清空缓存以便下一轮重试）。
 *
 * @returns {Promise<object>} 各模块命名空间
 */
function getMods() {
  if (!modsPromise) {
    modsPromise = Promise.all([
      import('./src/hub.mjs'),
      import('./src/quota.mjs'),
      import('./src/context.mjs'),
      import('./src/picker.mjs'),
      import('./src/format.mjs'),
      import('./src/stats.mjs'),
      import('./src/i18n.mjs'),
    ])
      .then(([hub, quota, context, picker, format, stats, i18n]) => {
        // 语言必须在任何格式化调用之前就绪，故在此统一切换
        i18n.setLocale(vscode.env.language);
        // 交给同步取值函数，供 buildHtml 与状态栏直接调用
        T = (key) => i18n.t(key);
        i18nRef = i18n;
        return {
          hub,
          quota,
          context,
          picker,
          format,
          stats,
          i18n,
        };
      })
      .catch((err) => {
        modsPromise = null;
        throw err;
      });
  }
  return modsPromise;
}

/**
 * 读取扩展配置。
 *
 * @param {string} key 配置键（不含 `agideLite.` 前缀）
 * @param {*} fallback 缺省值
 * @returns {*} 配置值
 */
function readConfig(key, fallback) {
  const value = vscode.workspace.getConfiguration('agideLite').get(key);
  return value === undefined ? fallback : value;
}

/**
 * 取当前 VS Code 工作区 URI 字符串。
 *
 * @returns {string} 形如 `file:///Users/...`，无工作区时为空串
 */
function workspaceUri() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || !folders.length) return '';
  return folders[0].uri.toString();
}

/**
 * 取手动锁定的会话 ID。
 *
 * @returns {string} 会话 ID，未锁定时为空串
 */
function pinnedConversationId() {
  if (!extensionContext) return '';
  return String(extensionContext.workspaceState.get('pinnedConversationId', '') || '');
}

/**
 * 取被隐藏的额度分组名集合。
 *
 * 配置项 `hiddenGroups` 存的是「被取消勾选」的分组名；缺省为空数组，
 * 语义即「全部显示」，这样将来新增分组也会默认勾选。
 *
 * @returns {Set<string>} 隐藏的分组名
 */
function hiddenQuotaGroups() {
  const value = readConfig('hiddenGroups', []);
  return new Set(Array.isArray(value) ? value.map(String) : []);
}

/**
 * 过滤出界面需要展示的额度分组。
 *
 * @param {{ groups: Array<object> }|null} quota 额度快照
 * @returns {Array<object>} 可见分组（顺序与接口一致）
 */
function visibleQuotaGroups(quota) {
  const hidden = hiddenQuotaGroups();
  return (quota?.groups || []).filter((group) => !hidden.has(group.name));
}

/**
 * 刷新额度与账号信息。
 *
 * @returns {Promise<void>}
 */
async function refreshQuota() {
  if (state.quotaInFlight) return;
  state.quotaInFlight = true;
  state.lastQuotaAttemptMs = Date.now();
  const startedAt = Date.now();
  try {
    const { quota } = await getMods();
    const [quotaData, account] = await Promise.all([quota.fetchQuota(), quota.fetchAccount()]);
    state.quota = quotaData;
    state.account = account;
    state.error = null;
    state.hubReady = true;
    state.lastQuotaAtMs = Date.now();
    state.diag.quotaMs = Date.now() - startedAt;
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    state.error = message;
    // hub 未就绪属于启动早期的正常状态，不作为故障展示
    state.hubReady = !/未发现可用的/.test(message);
  } finally {
    state.quotaInFlight = false;
  }
  render();
}

/**
 * 刷新会话列表、上下文占用与调用列表。
 *
 * @returns {Promise<void>}
 */
async function refreshContext() {
  if (state.contextInFlight) return;
  state.contextInFlight = true;
  state.lastContextAttemptMs = Date.now();
  const startedAt = Date.now();
  try {
    const { context, picker, hub } = await getMods();
    const raw = await hub.callRpc('GetAllCascadeTrajectories', {}, 8000);
    state.summaries = picker.normalizeSummaries(raw);

    const picked = picker.pickConversation(
      state.summaries,
      workspaceUri(),
      pinnedConversationId()
    );
    state.conversationSource = picked.source;
    state.runningCount = picked.runningCount;

    const conversation = picked.conversation;
    if (!conversation) {
      state.conversationId = '';
      state.conversationTitle = '';
      state.context = null;
      state.rows = [];
      state.diag.contextMs = Date.now() - startedAt;
      render();
      return;
    }

    state.conversationId = conversation.id;
    state.conversationTitle = conversation.title;

    // 指纹未变化时复用缓存，避免无谓地拉取 590 KB 元数据
    const sameConversation = metaCache.cascadeId === conversation.id;
    const sameFingerprint =
      sameConversation &&
      metaCache.totalSteps === conversation.stepCount &&
      metaCache.lastModifiedMs === conversation.lastModifiedMs;

    if (!sameFingerprint) {
      const entries = await context.fetchGeneratorMeta(conversation.id);
      let stepInfo = { times: new Map(), meta: new Map() };
      try {
        stepInfo = await context.fetchStepTimes(conversation.id);
      } catch {
        // 步骤信息拉取失败不影响其余列，时间列显示 `--:--`、速度列显示 `-`
      }
      metaCache.cascadeId = conversation.id;
      metaCache.totalSteps = conversation.stepCount;
      metaCache.lastModifiedMs = conversation.lastModifiedMs;
      metaCache.entries = entries;
      metaCache.stepInfo = stepInfo;
    }

    state.context = context.buildContext(metaCache.entries);
    state.rows = context.buildRows(metaCache.entries, metaCache.stepInfo, {
      limit: Number(readConfig('rowLimit', 50)) || 50,
    });

    if (!state.base && !state.baseTried) {
      state.baseTried = true;
      try {
        state.base = await context.fetchTokenBase();
      } catch {
        state.base = null;
      }
    }
    state.diag.contextMs = Date.now() - startedAt;
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    state.error = message;
    state.hubReady = !/未发现可用的/.test(message);
  } finally {
    state.contextInFlight = false;
  }
  render();
}

/**
 * 统计缓存的磁盘文件位置。
 *
 * 只写扩展自己的 globalStorage 目录，不碰 IDE 的 state.vscdb。
 *
 * @returns {vscode.Uri|null} 文件 URI，扩展上下文缺失时为 null
 */
function statsCacheUri() {
  if (!extensionContext?.globalStorageUri) return null;
  return vscode.Uri.joinPath(extensionContext.globalStorageUri, 'stats-cache.json');
}

/**
 * 从磁盘载入统计缓存。
 *
 * @returns {Promise<void>}
 */
async function loadStatsCache() {
  if (state.stats.cacheLoaded) return;
  state.stats.cacheLoaded = true;
  const uri = statsCacheUri();
  if (!uri) return;
  try {
    const raw = await vscode.workspace.fs.readFile(uri);
    const parsed = JSON.parse(Buffer.from(raw).toString('utf8'));
    if (parsed?.version === 1 && parsed.sessions && typeof parsed.sessions === 'object') {
      state.stats.sessions = parsed.sessions;
    }
  } catch {
    // 首次运行没有缓存文件，属正常情况
  }
}

/**
 * 把统计缓存写回磁盘。
 *
 * @returns {Promise<void>}
 */
async function saveStatsCache() {
  const uri = statsCacheUri();
  if (!uri) return;
  try {
    const body = JSON.stringify({ version: 1, sessions: state.stats.sessions });
    await vscode.workspace.fs.writeFile(uri, Buffer.from(body, 'utf8'));
  } catch {
    // 写盘失败不影响界面展示
  }
}

/**
 * 重新扫描历史会话并汇总当前时间窗。
 *
 * 流程：先用已有缓存出结果（瞬时），再在后台增量扫描磁盘上的会话，
 * 扫描过程中通过进度回调刷新界面，完成后落盘缓存。
 *
 * @param {boolean} [force=false] 忽略缓存，全部重扫
 * @returns {Promise<void>}
 */
async function refreshStats(force = false) {
  if (state.stats.scanBusy) return;
  state.stats.scanBusy = true;
  try {
    const { stats } = await getMods();
    await loadStatsCache();

    const range = stats.windowRange(state.stats.window);
    // 先用现有缓存给出结果，避免切换时间窗时白屏
    if (!state.stats.result) {
      state.stats.result = stats.summarize(state.stats.sessions, range);
    }

    const cache = force ? {} : state.stats.sessions;
    // 始终覆盖全部历史会话：时间窗只影响汇总，不影响扫描范围。
    // 否则切到「今天」时只会扫今天写过的会话，历史趋势图会缺天。
    const sinceMs = 0;
    let lastRenderAt = 0;

    const collected = await stats.collectAll({
      cache,
      sinceMs,
      onProgress: (done, total) => {
        state.stats.scanning = { done, total };
        const now = Date.now();
        // 进度刷新节流，避免每扫一个会话就重绘整个面板
        if (now - lastRenderAt > 250 || done === total) {
          lastRenderAt = now;
          render();
        }
      },
    });

    state.stats.sessions = collected.sessions;
    state.stats.scanning = null;
    state.stats.result = stats.summarize(collected.sessions, stats.windowRange(state.stats.window));
    state.stats.lastScanAtMs = Date.now();
    state.stats.error = null;
    state.stats.lastFailed = collected.failed;
    await saveStatsCache();
  } catch (err) {
    state.stats.error = String(err && err.message ? err.message : err);
    state.stats.scanning = null;
  } finally {
    state.stats.scanBusy = false;
  }
  render();
}

/**
 * 切换统计时间窗并重算汇总。
 *
 * @param {'today'|'7d'|'30d'|'all'} window 目标时间窗
 * @returns {Promise<void>}
 */
async function setStatsWindow(window) {
  state.stats.window = window;
  try {
    const { stats } = await getMods();
    state.stats.result = stats.summarize(state.stats.sessions, stats.windowRange(window));
  } catch {
    state.stats.result = null;
  }
  render();
  void refreshStats(false);
}

/**
 * 强制重新识别当前会话并拉取最新上下文。
 *
 * 与定时刷新不同：这里会清空元数据缓存，即使 `stepCount` / `lastModifiedTime`
 * 没有变化也重新拉取，用于「面板显示的不是我刚打开的会话」这类手动纠偏。
 *
 * @returns {Promise<void>}
 */
async function refreshSessionNow() {
  if (state.sessionRefreshing) return;
  state.sessionRefreshing = true;
  render();
  try {
    // 已有刷新在跑时先等它结束，避免并发向 hub 发重复请求
    const started = Date.now();
    while (state.contextInFlight && Date.now() - started < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    metaCache.cascadeId = '';
    metaCache.totalSteps = -1;
    metaCache.lastModifiedMs = 0;
    state.lastContextAttemptMs = 0;
    await refreshContext();
  } finally {
    state.sessionRefreshing = false;
  }
  render();
}

/**
 * 更新状态栏并推送面板数据。
 *
 * @returns {void}
 */
function render() {
  void (async () => {
    const { format } = await getMods().catch(() => ({ format: null }));
    if (!format) return;

    if (statusItem) {
      if (!state.hubReady && !state.quota) {
        statusItem.text = '$(pulse) ' + T('status.waiting');
        statusItem.tooltip = T('status.notConnected');
      } else if (state.error && !state.quota) {
        statusItem.text = T('status.connFailed');
        statusItem.tooltip = state.error;
      } else {
        const primary = visibleQuotaGroups(state.quota)[0] || null;
        statusItem.text = format.buildStatusText({
          quota: primary,
          context: state.context,
          latestRow: state.rows[0] || null,
        });
        statusItem.tooltip = buildTooltip(format);
      }
      statusItem.show();
    }

    if (currentView) {
      currentView.webview.postMessage({
        type: 'state',
        payload: buildPayload(format),
      });
    }
  })();
}

/**
 * 构建状态栏悬停提示。
 *
 * @param {object} format 格式化模块
 * @returns {vscode.MarkdownString} 悬停提示
 */
function buildTooltip(format) {
  const lines = [];
  const masked = readConfig('maskEmail', true);
  const email = state.account?.email || '';
  const who = [state.account?.name || '', email ? (masked ? format.maskEmail(email) : email) : '']
    .filter(Boolean)
    .join(' · ');
  lines.push(who || T('tooltip.unknownAccount'));
  // 优先展示上游原值（含 Trial 等后缀），缺失时回落到归一化文案
  const planText = state.account?.planRawName || state.account?.planLabel || state.account?.planName;
  if (planText) lines.push(T('plan.prefix') + planText);

  const groups = visibleQuotaGroups(state.quota);
  for (const group of groups) {
    if (groups.length > 1) lines.push(`**${format.groupLabelText(group.name)}**`);
    const buckets = [
      [T('bucket.fiveHourShort'), group.fiveHour],
      [T('bucket.weekShort'), group.weekly],
    ];
    for (const [label, bucket] of buckets) {
      if (!bucket) continue;
      lines.push(
        `${label}${T('tooltip.remaining')}${format.percentText(bucket.remaining)}${T('diag.parenOpen')}${format.countdownText(bucket.resetAtMs)}${T('tooltip.resetAfter')}`
      );
    }
  }
  if (state.context) {
    lines.push(
      `${T('ui.ctx.label')} ${format.formatTokens(state.context.used)} / ${format.formatTokens(state.context.max)}${T('diag.parenOpen')}${format.percentText(state.context.percent)}${T('diag.parenClose')}`
    );
  }
  if (state.conversationTitle) lines.push(T('tooltip.session') + state.conversationTitle);
  lines.push(
    state.lastQuotaAtMs
      ? T('tooltip.updatedAt') + new Date(state.lastQuotaAtMs).toLocaleTimeString(i18nRef ? i18nRef.currentLocale() : 'zh-CN', { hour12: false })
      : T('tooltip.notRefreshed')
  );
  lines.push(T('status.openPanel'));

  const md = new vscode.MarkdownString(lines.join('  \n'));
  md.isTrusted = false;
  return md;
}

/**
 * 组装推送给 webview 的数据载荷。
 *
 * @param {object} format 格式化模块
 * @returns {object} 载荷对象
 */
function buildPayload(format) {
  const nowMs = Date.now();
  const mask = readConfig('maskEmail', true);
  const email = state.account?.email || '';

  /**
   * 把单个额度桶转成界面载荷。
   *
   * @param {object|null} bucket 归一化桶
   * @param {string} window '5h' 或 'weekly'
   * @returns {object|null} 载荷，无数据时为 null
   */
  const bucketPayload = (bucket, window) => {
    if (!bucket) return null;
    const level = format.levelOf(bucket.remaining);
    return {
      percentText: format.percentText(bucket.remaining),
      percent: Math.round(bucket.remaining * 100),
      level,
      color: format.colorOf(level),
      description: format.chineseBucketText(window, bucket.remaining, bucket.resetAtMs, nowMs),
    };
  };

  const visibleGroups = visibleQuotaGroups(state.quota).map((group) => {
    const remainings = [group.fiveHour?.remaining, group.weekly?.remaining].filter(
      (value) => typeof value === 'number' && Number.isFinite(value)
    );
    const level = remainings.length ? format.levelOf(Math.min(...remainings)) : 'gray';
    return {
      name: group.name,
      // 展示用简称（去掉 "Models" 后缀），原始 name 仅用于配置键与勾选匹配
      label: format.groupLabelText(group.name),
      description: group.description,
      level,
      color: format.colorOf(level),
      fiveHour: bucketPayload(group.fiveHour, '5h'),
      weekly: bucketPayload(group.weekly, 'weekly'),
    };
  });

  return {
    account: {
      emailText: email ? (mask ? format.maskEmail(email) : email) : T('ui.email.loggedOut'),
      planName: state.account?.planName || '',
      planLabel: state.account?.planLabel || '',
      planTier: state.account?.planTier || '',
      planTrial: Boolean(state.account?.planTrial),
      planRawName: state.account?.planRawName || '',
      name: state.account?.name || '',
    },
    privacyHidden: mask,
    quota: state.quota
      ? {
          groups: visibleGroups,
          allGroups: state.quota.groups.map((group) => group.name),
          groupItems: state.quota.groups.map((group) => ({
            name: group.name,
            label: format.groupLabelText(group.name),
          })),
          hiddenGroups: [...hiddenQuotaGroups()],
          updatedText: format.relativeText(state.lastQuotaAtMs, nowMs),
        }
      : null,
    context: state.context
      ? {
          id: state.conversationId,
          title: state.conversationTitle,
          source: state.conversationSource,
          runningCount: state.runningCount,
          usedText: format.formatTokens(state.context.used),
          maxText: format.formatTokens(state.context.max),
          percentText: format.percentText(state.context.percent),
          percent: state.context.percent,
          level: format.levelOf(1 - state.context.percent),
          segments: state.context.breakdown.groups.slice(0, 8).map((group) => ({
            name: group.name,
            tokens: group.numTokens,
            // 分母用上下文上限而不是已用总量：分段只占左侧已用部分，
            // 右侧留空即「剩余可用」，与参考图一致
            width: state.context.max > 0 ? (group.numTokens / state.context.max) * 100 : 0,
            text: format.formatTokens(group.numTokens),
          })),
          base: state.base
            ? {
                totalText: format.formatTokens(state.base.total),
                detail: state.base.groups
                  .map((group) => `${group.name} ${format.formatTokens(group.numTokens)}`)
                  .join(' · '),
              }
            : null,
        }
      : null,
    rows: state.rows.map((row, index) => ({
      index: index + 1,
      timeDateText: row.timeMs ? formatDateText(row.timeMs) : '',
      timeClockText: row.timeMs ? formatClockText(row.timeMs) : '--:--',
      timeTitle: row.timeMs ? new Date(row.timeMs).toLocaleString('zh-CN') : '',
      model: row.model || T('stats.unknownModel'),
      modelTitle: row.modelDisplay || row.model || '',
      thinkingText: row.thinkingLabel || '',
      hasSubagent: Boolean(row.hasSubagent),
      subagentTitle: row.hasSubagent
        ? T('rows.subagentTitle')
        : '',
      speedText: (row.isLive && row.speed !== null ? '~' : '') + format.formatSpeed(row.speed),
      speedUnit: row.speed === null ? '' : 'tok/s',
      speedTitle: speedTitleOf(row, format),
      ttftText: format.formatTtft(row.ttftSec),
      cacheText: format.cachePercentText(row.cacheRatio),
      cacheColor: format.colorOf(format.cacheLevelOf(row.cacheRatio)),
      cacheTitle:
        row.cacheRatio === null
          ? T('rows.noCacheTokens')
          : T('stats.cachePrefix') + format.formatTokens(row.cacheReadTokens) + T('rows.freshInput') + format.formatTokens(row.inputTokens),
      isLive: row.isLive,
    })),
    error: state.error,
    hubReady: state.hubReady,
    sessionRefreshing: Boolean(state.sessionRefreshing),
    stats: buildStatsPayload(format, nowMs),
  };
}

/**
 * 组装统计 tab 的载荷。
 *
 * @param {object} format 格式化模块
 * @param {number} nowMs 当前时间戳
 * @returns {object} 统计载荷
 */
function buildStatsPayload(format, nowMs) {
  const result = state.stats.result;
  const totals = result?.totals || null;
  // 模型 → 调色板下标：按最近 14 天的用量排序后固定。
  // 不能只按当前窗口的模型排行分配，否则窗口外出现的模型会拿到 -1、颜色随窗口漂移。
  const modelTotals = new Map();
  for (const day of result?.recent || []) {
    for (const [model, bucket] of Object.entries(day.models || {})) {
      modelTotals.set(
        model,
        (modelTotals.get(model) || 0) + (bucket.output || 0) + (bucket.input || 0)
      );
    }
  }
  const modelColorIndex = new Map();
  [...modelTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([model], index) => modelColorIndex.set(model, index));
  // 图表固定展示最近 14 天（含没有调用的空白日），单日窗口下也能看出趋势
  const recentMap = new Map((result?.recent || []).map((item) => [item.day, item]));
  const chartDays = [];
  for (let i = 13; i >= 0; i -= 1) {
    const ms = nowMs - i * 86400000;
    const date = new Date(ms);
    const key =
      date.getFullYear() +
      '-' +
      String(date.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(date.getDate()).padStart(2, '0');
    const item = recentMap.get(key) || { output: 0, input: 0, models: {} };
    const total = (item.output || 0) + (item.input || 0);
    // 当天按模型拆成堆叠段：颜色按「全局模型排行」固定，跨天保持一致
    const segments = Object.entries(item.models || {})
      .map(([model, bucket]) => ({
        model,
        value: (bucket.output || 0) + (bucket.input || 0),
        output: bucket.output || 0,
        input: bucket.input || 0,
        calls: bucket.calls || 0,
        colorIndex: modelColorIndex.get(model) ?? -1,
      }))
      .filter((seg) => seg.value > 0)
      .sort((a, b) => b.value - a.value);
    chartDays.push({
      day: key,
      label: key.slice(5),
      output: item.output,
      input: item.input,
      total,
      segments,
    });
  }
  const peak = chartDays.reduce((max, item) => Math.max(max, item.total), 0);

  return {
    tab: state.stats.tab,
    window: state.stats.window,
    scanning: state.stats.scanning,
    error: state.stats.error,
    updatedText: state.stats.lastScanAtMs
      ? format.relativeText(state.stats.lastScanAtMs, nowMs)
      : '',
    totals: totals
      ? {
          total: totals.input + totals.output,
          totalText: format.formatTokensCompact(totals.input + totals.output),
          exactTotal: format.formatTokens(totals.input + totals.output),
          inputText: format.formatTokensCompact(totals.input),
          exactInput: format.formatTokens(totals.input),
          outputText: format.formatTokensCompact(totals.output),
          exactOutput: format.formatTokens(totals.output),
          cacheText: format.formatTokensCompact(totals.cache),
          exactCache: format.formatTokens(totals.cache),
          thinkingText: format.formatTokensCompact(totals.thinking),
          exactThinking: format.formatTokens(totals.thinking),
          callsText: String(totals.calls),
          calls: totals.calls,
          cacheRatio:
            totals.input + totals.cache > 0
              ? totals.cache / (totals.input + totals.cache)
              : null,
        }
      : null,
    daily: chartDays.map((item) => ({
      day: item.day,
      label: item.label,
      output: item.output,
      input: item.input,
      total: item.total,
      totalText: format.formatTokensCompact(item.total),
      exactText: format.formatTokens(item.total),
      // 百分比高度：交给前端按容器高度换算，避免在 HTML 里写内联样式
      ratio: peak > 0 ? item.total / peak : 0,
      segments: item.segments.map((seg) => ({
        model: seg.model,
        value: seg.value,
        valueText: format.formatTokensCompact(seg.value),
        exactText: format.formatTokens(seg.value),
        ratio: item.total > 0 ? seg.value / item.total : 0,
        colorIndex: seg.colorIndex,
      })),
    })),
    peakText: peak > 0 ? format.formatTokensCompact(peak) : '',
    models: (result?.models || [])
      // 过滤零 Token 的条目：`MODEL_PLACEHOLDER_M318` 这类内部占位符只有调用次数、
      // 没有任何 Token 贡献，留在列表里只会把真正的模型挤下去
      .filter((item) => (item.output || 0) + (item.input || 0) > 0)
      .slice(0, 8)
      .map((item, index) => ({
        model: item.model,
        outputText: format.formatTokensCompact(item.output),
        exactText: format.formatTokens(item.output),
        output: item.output,
        calls: item.calls,
        // 与柱状图共用调色板：最近 14 天出现过的模型沿用其固定下标，
        // 只在更早窗口出现的模型顺延分配，避免与已用颜色撞车
        colorIndex: modelColorIndex.has(item.model)
          ? modelColorIndex.get(item.model)
          : modelColorIndex.size + index,
        ratio:
          totals && totals.output > 0 ? item.output / totals.output : 0,
      })),
  };
}

/**
 * 组装「速度」单元格的悬停说明。
 *
 * 主数值为请求级吞吐（首字 + 流式，口径对齐 antigravity-usage-monitor），
 * 悬停里补充吐字速率（流式窗口内）与不可用原因。
 *
 * @param {object} row 行数据
 * @param {object} format 格式化模块
 * @returns {string} 说明文本，无内容时为空串
 */
function speedTitleOf(row, format) {
  const parts = [];
  switch (row.speedReason) {
    case 'live_estimate':
      parts.push(T('speed.live'));
      break;
    case 'short_sample':
      parts.push(T('speed.shortSample'));
      break;
    case 'timing_too_short':
      parts.push(T('speed.tooShort'));
      break;
    case 'no_total_duration':
      parts.push(T('speed.noEnd'));
      break;
    case 'no_output_tokens':
      parts.push(T('speed.noOutput'));
      break;
    case 'inconsistent_timing':
      parts.push(T('speed.badTiming'));
      break;
    default:
      if (typeof row.speedReason === 'string' && row.speedReason.startsWith('status_')) {
        parts.push(T('speed.canceled') + row.speedReason.slice(7) + T('speed.canceledSuffix'));
      }
  }
  if (row.speed !== null && row.totalSec) {
    parts.push(T('speed.requestLevel') + format.formatTokens(row.outputTokens) + ' tok / ' + row.totalSec.toFixed(2) + ' s');
  }
  if (typeof row.streamSpeed === 'number' && Number.isFinite(row.streamSpeed)) {
    parts.push(T('speed.streamRate') + row.streamSpeed.toFixed(1) + ' tok/s' + T('speed.streamSuffix') + Number(row.streamingSec).toFixed(2) + ' s)');
  }
  return parts.join('\n');
}

/**
 * 时间列日期部分：`MM-DD`。
 *
 * @param {number} ms 时间戳
 * @returns {string} 日期文本
 */
function formatDateText(ms) {
  const date = new Date(ms);
  const pad = (num) => String(num).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 时间列时刻部分：`HH:mm`。
 *
 * @param {number} ms 时间戳
 * @returns {string} 时刻文本
 */
function formatClockText(ms) {
  const date = new Date(ms);
  const pad = (num) => String(num).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 生成 webview 的 HTML。
 *
 * @param {vscode.Webview} webview 目标 webview
 * @returns {string} HTML 字符串
 */
function buildHtml(webview) {
  const nonce = String(Math.random()).slice(2);
  const csp = [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  // 注入当前语言的整张文案表，供 webview 内的动态文案使用
  const messages = JSON.stringify(i18nRef ? i18nRef.messages() : {});
  const htmlLang = i18nRef && i18nRef.currentLocale().startsWith('zh') ? 'zh-CN' : 'en';

  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  html { height: 100%; }
  body {
    margin: 0; padding: 0; height: 100vh;
    display: flex; flex-direction: column; overflow: hidden;
    font-family: var(--vscode-font-family);
    font-size: 12px;
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
  }

  /* 顶部工具条 */
  .header {
    flex: 0 0 auto;
    display: flex; align-items: center; justify-content: flex-end;
    padding: 6px 10px;
    background: var(--vscode-sideBar-background);
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .icon-btn {
    width: 30px; height: 28px; padding: 0;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent;
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, rgba(128,128,128,0.3)));
    border-radius: 5px;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
    cursor: pointer; font-size: 16px; line-height: 1;
  }
  .icon-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.2)); }
  .icon-btn:active { background: var(--vscode-toolbar-activeBackground, rgba(128,128,128,0.3)); }
  .icon-btn svg { display: block; width: 17px; height: 17px; }
  #privacy-slash { display: none; }
  .icon-btn.masked #privacy-slash { display: block; }
  .header-actions { display: inline-flex; align-items: center; gap: 6px; }
  .icon-btn.on {
    background: var(--vscode-toolbar-activeBackground, rgba(128,128,128,0.3));
    border-color: color-mix(in srgb, var(--vscode-foreground, #cccccc) 45%, transparent);
  }

  /* 设置浮层 */
  .settings-pop {
    display: none; position: absolute; right: 10px; top: 42px; z-index: 20;
    min-width: 220px; max-width: calc(100% - 20px);
    padding: 10px 12px; border-radius: 8px;
    background: var(--vscode-editorWidget-background, #202020);
    border: 1px solid color-mix(in srgb, var(--vscode-foreground, #cccccc) 22%, transparent);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.38);
  }
  .settings-pop.open { display: block; }
  .settings-title { font-size: 11px; font-weight: 600; margin-bottom: 8px; }
  .settings-item {
    display: flex; align-items: center; gap: 7px;
    padding: 4px 0; font-size: 11px; cursor: pointer;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .settings-item input { margin: 0; flex: 0 0 auto; }
  .settings-hint {
    margin-top: 8px; font-size: 10px; line-height: 1.5;
    color: var(--vscode-descriptionForeground);
  }

  /* 卡片：模块之间用背景色 + 边框 + 间距分隔 */
  .card {
    flex: 0 0 auto;
    /* 纵向间隔 = 左右边距 10px：卡片各出一半，视觉上与两侧留白同宽 */
    margin: 5px 10px; padding: 12px 14px;
    /* 兜底：主题自带的 widget 底色（多数主题与侧边栏过于接近） */
    background: var(--vscode-editorWidget-background, #202020);
    /* 主体：在 widget 底色上混入前景色，保证深浅主题都能拉开层次 */
    --card-bg: color-mix(in srgb, var(--vscode-foreground, #cccccc) 8%, var(--vscode-editorWidget-background, #202020));
    background: var(--card-bg);
    border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, rgba(128,128,128,0.3)));
    border: 1px solid color-mix(in srgb, var(--vscode-foreground, #cccccc) 16%, transparent);
    border-radius: 8px;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
  }
  /* 最近调用卡：占满剩余高度，仅表格内部滚动 */
  .card.rows-card {
    flex: 1 1 auto; min-height: 0;
    display: flex; flex-direction: column;
    margin-bottom: 5px;
  }
  .card.rows-card .card-title { flex: 0 0 auto; }
  .table-wrap { flex: 1 1 auto; min-height: 0; overflow: auto; }
  .table-wrap thead th { position: sticky; top: 0; z-index: 1; background: var(--card-bg); }
  .card.accent { border-left: 2px solid var(--vscode-focusBorder, #007acc); }

  /* 顶部 tab：概览 / 统计 */
  .tabs {
    flex: 0 0 auto;
    display: flex; gap: 2px;
    padding: 0 10px;
    border-bottom: 1px solid var(--vscode-panel-border);
    background: var(--vscode-sideBar-background);
  }
  .tab {
    appearance: none; background: transparent;
    border: none; border-bottom: 2px solid transparent;
    color: var(--vscode-descriptionForeground);
    font-family: inherit; font-size: 11px; font-weight: 600;
    padding: 7px 10px 6px; cursor: pointer;
  }
  .tab:hover { color: var(--vscode-foreground); }
  .tab.active {
    color: var(--vscode-foreground);
    border-bottom-color: var(--vscode-focusBorder, #007acc);
  }
  #overview-view {
    flex: 1 1 auto; min-height: 0;
    display: flex; flex-direction: column;
  }
  #stats-view {
    flex: 1 1 auto; min-height: 0;
    display: flex; flex-direction: column;
    overflow: auto;
  }
  #overview-view[hidden], #stats-view[hidden] { display: none; }

  /* 统计：时间窗切换 */
  .stat-range {
    flex: 0 0 auto;
    display: flex; gap: 6px; align-items: center;
    padding: 9px 10px 4px;
  }
  .stat-range .spacer { flex: 1 1 auto; }
  .stat-refresh {
    appearance: none; background: transparent;
    border: 1px solid color-mix(in srgb, var(--vscode-foreground, #cccccc) 22%, transparent);
    border-radius: 999px;
    color: var(--vscode-descriptionForeground);
    font-family: inherit; font-size: 10px;
    padding: 3px 10px; cursor: pointer;
  }
  .stat-refresh:hover { color: var(--vscode-foreground); }
  .stat-refresh:disabled {
    cursor: default; opacity: 0.6; color: var(--vscode-descriptionForeground);
  }
  .chip {
    appearance: none; background: transparent;
    border: 1px solid color-mix(in srgb, var(--vscode-foreground, #cccccc) 22%, transparent);
    border-radius: 999px;
    color: var(--vscode-descriptionForeground);
    font-family: inherit; font-size: 10px;
    padding: 3px 10px; cursor: pointer;
  }
  .chip:hover { color: var(--vscode-foreground); }
  .chip.active {
    color: var(--vscode-foreground);
    border-color: color-mix(in srgb, var(--vscode-foreground, #cccccc) 55%, transparent);
    background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 12%, transparent);
  }
  .stat-scan {
    flex: 0 0 auto;
    margin: 2px 10px 0; font-size: 10px; line-height: 1.5;
    color: var(--vscode-descriptionForeground);
  }

  /* 统计：总量卡 */
  .stat-total {
    font-size: 26px; font-weight: 700; line-height: 1.15;
    font-variant-numeric: tabular-nums;
  }
  .stat-total-label {
    margin-top: 2px; font-size: 10px;
    color: var(--vscode-descriptionForeground);
  }
  .stat-sub {
    margin-top: 6px; font-size: 10px; line-height: 1.5;
    color: var(--vscode-descriptionForeground);
  }

  /* 统计：指标网格 */
  .stat-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(64px, 1fr));
    gap: 8px 6px;
  }
  .stat-cell { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .stat-cell .stat-v {
    font-size: 12px; font-weight: 600;
    font-variant-numeric: tabular-nums;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .stat-cell em {
    font-style: normal; font-size: 9px;
    color: var(--vscode-descriptionForeground);
  }

  /* 统计：每日柱状图（SVG，宽度自适应） */
  .stat-chart { margin-top: 8px; }
  .stat-chart svg { display: block; width: 100%; height: 132px; overflow: visible; }
  /* 类名不能叫 .bar：额度进度条已有 .bar { width: 52px; height: 5px }，会覆盖 SVG 矩形尺寸。
     颜色由 JS 通过 style.fill 设定（按模型区分），这里不能写死 fill，否则会盖掉分段色。 */
  .stat-chart .chart-hit { fill: transparent; }
  .stat-chart .axis { fill: var(--vscode-descriptionForeground); font-size: 10px; }

  /* 统计：柱状图悬停提示 */
  .stat-tip {
    position: fixed; z-index: 40; pointer-events: none;
    min-width: 120px; max-width: 240px;
    padding: 6px 8px; border-radius: 6px;
    background: var(--vscode-editorWidget-background, #202020);
    border: 1px solid color-mix(in srgb, var(--vscode-foreground, #cccccc) 22%, transparent);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.36);
    font-size: 10px; line-height: 1.55;
  }
  .stat-tip .tip-title {
    font-weight: 600; margin-bottom: 3px;
    color: var(--vscode-foreground);
  }
  .stat-tip .tip-row {
    display: flex; align-items: center; gap: 5px;
    color: var(--vscode-descriptionForeground);
  }
  .stat-tip .tip-row i {
    width: 7px; height: 7px; border-radius: 2px; flex: 0 0 auto;
  }
  .stat-tip .tip-row span {
    flex: 1 1 auto; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .stat-tip .tip-row b {
    font-weight: 600; font-variant-numeric: tabular-nums;
    color: var(--vscode-foreground);
  }

  /* 统计：模型排行 */
  .stat-models { margin-top: 6px; display: flex; flex-direction: column; gap: 6px; }
  .stat-model {
    display: grid; grid-template-columns: minmax(0, 1fr) auto;
    gap: 2px 8px; align-items: center;
  }
  .stat-model .nm {
    font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .stat-model .vl {
    font-size: 10px; font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground);
  }
  /* 与上下文进度条（.ctx-bar）同高同圆角，视觉上是同一套进度语言 */
  .stat-model .track {
    grid-column: 1 / -1; height: 7px; border-radius: 4px;
    background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 12%, transparent);
    overflow: hidden;
  }
  .stat-model .fill {
    height: 100%; border-radius: 4px;
    background: var(--vscode-charts-blue, #4e94ce);
  }
  /* 可折叠卡片：整卡可点，交互子元素保持自身指针 */
  .card.collapsible { cursor: pointer; transition: border-color 0.12s ease; }
  .card.collapsible:hover { border-color: color-mix(in srgb, var(--vscode-foreground, #cccccc) 28%, transparent); }
  .card.collapsible button,
  .card.collapsible .detail,
  .card.collapsible .ctx-detail { cursor: auto; }
  .card.collapsible button { cursor: pointer; }
  .card-title {
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11px; font-weight: 600; margin-bottom: 8px;
  }
  .card-title .muted { font-weight: 400; color: var(--vscode-descriptionForeground); }
  .title-actions { display: inline-flex; align-items: center; gap: 2px; }
  .link-btn {
    background: transparent; border: none; border-radius: 4px;
    padding: 3px 6px; font-size: 11px;
    color: var(--vscode-textLink-foreground); cursor: pointer;
  }
  .link-btn:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.2)); }
  .link-btn:disabled {
    color: var(--vscode-descriptionForeground);
    cursor: default;
    background: transparent;
  }

  .card-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 9px; }
  .email { font-weight: 600; font-size: 13px; }
  .badge {
    font-size: 11px; padding: 2px 8px; border-radius: 6px; line-height: 16px;
    font-weight: 500; border: 1px solid transparent;
    color: var(--vscode-descriptionForeground);
    white-space: nowrap;
  }
  .badge.active {
    color: var(--vscode-charts-green, #3fb950);
    background: rgba(63, 185, 80, 0.14);
    background: color-mix(in srgb, currentColor 14%, transparent);
    border-color: rgba(63, 185, 80, 0.45);
    border-color: color-mix(in srgb, currentColor 45%, transparent);
  }
  .badge.plan {
    /* 默认隐藏：初始显隐走样式表，避免依赖会被 CSP 丢弃的内联 style 属性 */
    display: none;
    color: var(--vscode-charts-blue, #3794ff);
    background: rgba(55, 148, 255, 0.14);
    background: color-mix(in srgb, currentColor 14%, transparent);
    border-color: rgba(55, 148, 255, 0.45);
    border-color: color-mix(in srgb, currentColor 45%, transparent);
  }
  /* 订阅档位配色：背景与描边由上面的 currentColor 混合自动跟随 */
  .badge.plan.tier-free { color: var(--vscode-descriptionForeground, #8b949e); }
  .badge.plan.tier-pro { color: var(--vscode-charts-blue, #3794ff); }
  .badge.plan.tier-pro-trial { color: var(--vscode-charts-orange, #d29922); }
  .badge.plan.tier-ultra,
  .badge.plan.tier-ultra-5x { color: var(--vscode-charts-purple, #b180f0); }
  .badge.plan.tier-ultra-20x { color: var(--vscode-charts-yellow, #e3b341); }

  .quota-summary { display: flex; align-items: center; gap: 9px; }
  .quota-row { display: flex; align-items: center; gap: 7px; }
  .quota-row + .quota-row { margin-top: 5px; }
  .quota-row .metric { flex: 0 0 auto; }
  .quota-row .metric-value { min-width: 26px; }
  .quota-row .bar { width: 36px; }
  .quota-row .group-label {
    flex: 1 1 auto; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .quota-row .chevron { flex: 0 0 auto; }
  .chevron-spacer { flex: 0 0 auto; width: 14px; }
  .dot { font-size: 11px; line-height: 1; }
  .group-label { font-weight: 600; font-size: 12px; }
  .metric { display: inline-flex; align-items: center; gap: 5px; }
  .metric-label { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .metric-value { font-weight: 600; font-size: 12px; min-width: 30px; }
  .bar {
    display: inline-block; width: 52px; height: 5px; border-radius: 3px;
    background: var(--vscode-panel-border); overflow: hidden;
  }
  .bar > i { display: block; height: 100%; border-radius: 3px; }
  .chevron {
    margin-left: auto;
    display: inline-flex; align-items: center; justify-content: center;
    width: 14px; height: 14px;
    color: var(--vscode-descriptionForeground);
    font-size: 14px; line-height: 1;
    background: none; border: 0; padding: 0;
    pointer-events: none;
    transition: transform 0.15s ease;
  }
  .chevron.open { transform: rotate(90deg); }

  .updated { margin-top: 9px; font-size: 10px; color: var(--vscode-descriptionForeground); }

  .detail {
    display: grid; grid-template-rows: 0fr; opacity: 0;
    margin-top: 0; overflow: hidden; visibility: hidden;
    transition: grid-template-rows 0.24s ease, opacity 0.2s ease, margin-top 0.24s ease,
      visibility 0s linear 0.24s;
  }
  .detail.open {
    grid-template-rows: 1fr; opacity: 1; margin-top: 10px; visibility: visible;
    transition: grid-template-rows 0.24s ease, opacity 0.2s ease, margin-top 0.24s ease,
      visibility 0s;
  }
  .detail > .expand-clip { min-height: 0; overflow: hidden; }
  .detail-box {
    border: 1px solid color-mix(in srgb, var(--vscode-foreground, #cccccc) 10%, transparent);
    border-radius: 6px; padding: 10px;
    background: var(--vscode-sideBar-background, #181818);
  }
  .detail-title { font-weight: 600; font-size: 11px; }
  .detail-row { display: flex; align-items: center; gap: 10px; padding: 9px 0 7px; }
  .detail-row + .detail-row { border-top: 1px solid var(--vscode-panel-border); }
  .detail-left { flex: 1; min-width: 0; }
  .detail-label { font-weight: 600; font-size: 11px; }
  .detail-desc {
    font-size: 10px; color: var(--vscode-descriptionForeground);
    line-height: 1.6; margin-top: 3px;
  }
  .detail-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  /* 12 点起点的进度环：旋转必须写在样式表里，内联 style 属性会被 CSP 丢弃 */
  .detail-right svg { transform: rotate(-90deg); }
  .detail-pct { font-weight: 600; font-size: 13px; min-width: 36px; text-align: right; }

  .conv-line {
    display: flex; align-items: baseline; gap: 2px;
    margin-bottom: 9px; font-size: 12px; min-width: 0;
  }
  .conv-label { flex: 0 0 auto; color: var(--vscode-descriptionForeground); font-size: 11px; }
  .conv-name {
    flex: 0 1 auto; min-width: 0; font-weight: 600;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .conv-id-wrap {
    display: inline-flex; align-items: baseline;
    flex: 0 1 auto; min-width: 0; max-width: 52%;
  }
  /* white-space: pre 让英文的半角括号保留前导空格，中文全角括号不受影响 */
  .conv-paren { flex: 0 0 auto; color: var(--vscode-descriptionForeground); font-size: 10px; white-space: pre; }
  .conv-id {
    flex: 0 1 auto; min-width: 0;
    color: var(--vscode-descriptionForeground);
    font-family: var(--vscode-editor-font-family);
    font-size: 10px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .ctx-line { display: flex; align-items: baseline; gap: 6px; margin-bottom: 6px; }
  /* 上下文红绿灯：圆点，字号与相邻文字一致，避免行首方块显得过大 */
  .ctx-line .dot { font-size: 11px; margin-right: -3px; }
  .ctx-line .label { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .ctx-line .value { font-weight: 600; font-size: 12px; }
  .ctx-line .pct { margin-left: auto; font-weight: 600; font-size: 12px; }
  .ctx-line .chevron { margin-left: 6px; align-self: center; }
  .ctx-bar {
    display: flex; height: 7px; border-radius: 4px; overflow: hidden;
    background: var(--vscode-panel-border);
  }
  .ctx-bar > i { display: block; height: 100%; }
  .ctx-base {
    margin-top: 8px; font-size: 10px; color: var(--vscode-descriptionForeground);
    line-height: 1.6;
  }
  .ctx-detail {
    display: grid; grid-template-rows: 0fr; opacity: 0;
    margin-top: 0; overflow: hidden; visibility: hidden;
    transition: grid-template-rows 0.24s ease, opacity 0.2s ease, margin-top 0.24s ease,
      visibility 0s linear 0.24s;
  }
  .ctx-detail.open {
    grid-template-rows: 1fr; opacity: 1; margin-top: 9px; visibility: visible;
    transition: grid-template-rows 0.24s ease, opacity 0.2s ease, margin-top 0.24s ease,
      visibility 0s;
  }
  .ctx-detail > .expand-clip { min-height: 0; overflow: hidden; }
  .ctx-legend-title {
    font-size: 10px; font-weight: 600; color: var(--vscode-descriptionForeground);
    margin-bottom: 5px;
  }
  .ctx-legend {
    display: grid;
    grid-template-columns: 10px minmax(0, 1fr) auto auto;
    align-items: center; gap: 5px 8px;
    font-size: 10px;
  }
  .ctx-legend .sw { width: 8px; height: 8px; border-radius: 2px; }
  .ctx-legend .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ctx-legend .tk {
    text-align: right; color: var(--vscode-descriptionForeground);
    font-variant-numeric: tabular-nums;
  }
  .ctx-legend .pc {
    text-align: right; min-width: 40px; font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground);
  }

  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead th {
    text-align: left; font-weight: 600; font-size: 10px;
    color: var(--vscode-descriptionForeground);
    padding: 5px 3px; white-space: nowrap;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  td {
    padding: 4px 3px; font-size: 10px; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis;
  }
  tbody tr:nth-child(even) { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.08)); }
  /* 时间列按「11 个数字宽 + 内边距」自适应：不同字体（PingFang / SF / 系统默认）下都不会截断
     MM-DD HH:mm 正好 11 个等宽字符，ch 随字体变化，避免写死 px 换台机器又被截 */
  th.time, td.time {
    width: calc(11ch + 16px);
    color: var(--vscode-descriptionForeground);
    font-variant-numeric: tabular-nums;
  }
  th.speed, td.speed { width: 62px; text-align: right; }
  td.speed .unit {
    margin-left: 2px; font-weight: 400; font-size: 9px;
    color: var(--vscode-descriptionForeground);
  }
  /* 首字列按「6 个数字宽 + 内边距」自适应：写死 32px 时 4 位数（如 25.7s→777.7s）会被截成 25....  */
  th.ttft, td.ttft {
    width: calc(6ch + 12px); text-align: right;
    font-variant-numeric: tabular-nums;
  }
  /* 缓存列按「6 个数字宽 + 内边距」：一位小数后最长是 100.0%，写死像素会在换字体时截断 */
  th.cache, td.cache {
    width: calc(6ch + 18px); text-align: right; font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  td.model { font-family: var(--vscode-editor-font-family); white-space: nowrap; }
  td.model .m-name {
    display: inline-block; max-width: calc(100% - 34px); vertical-align: bottom;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  td.model.has-sub .m-name { max-width: calc(100% - 50px); }
  td.model .think {
    display: inline-block;
    margin-left: 2px; padding: 0 1px; border-radius: 3px;
    font-family: var(--vscode-font-family); font-size: 8px; font-weight: 400;
    vertical-align: 1px;
    color: var(--vscode-descriptionForeground);
    background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 15%, transparent);
  }
  /* 子代理标记：与思考强度徽标同尺寸，用强调色区分 */
  td.model .subagent {
    display: inline-block;
    margin-left: 2px; padding: 0 2px; border-radius: 3px;
    font-family: var(--vscode-font-family); font-size: 8px; font-weight: 600;
    vertical-align: 1px;
    color: var(--vscode-charts-orange, #d18616);
    background: color-mix(in srgb, var(--vscode-charts-orange, #d18616) 22%, transparent);
  }
  td.speed { color: var(--vscode-charts-purple, #b180f0); font-weight: 600; }
  /* 生成中：行首 2px 强调条，替代原来的序号列圆点 */
  tr.live td:first-child { box-shadow: inset 2px 0 0 var(--vscode-charts-orange, #d18616); }
  /* 空态占位默认隐藏，由脚本显式打开 */
  .empty { display: none; padding: 12px 2px; font-size: 10px; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
  <div class="header">
    <span class="header-actions">
      <button id="settings" class="icon-btn" title="${T('ui.settings.btnTitle')}">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path>
          <circle cx="12" cy="12" r="3"></circle>
        </svg>
      </button>
      <button id="privacy" class="icon-btn" title="${T('ui.privacy.hide')}">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
             stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1.6 8S3.9 3.9 8 3.9 14.4 8 14.4 8 12.1 12.1 8 12.1 1.6 8 1.6 8Z"></path>
          <circle cx="8" cy="8" r="2.1"></circle>
          <path id="privacy-slash" d="M2.2 2.2 13.8 13.8"></path>
        </svg>
      </button>
      <button id="refresh" class="icon-btn" title="${T('ui.refresh.title')}">
        <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor"
             stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M13.1 8a5.1 5.1 0 1 1-1.49-3.61"></path>
          <path d="M13.1 2.6v3.4h-3.4"></path>
        </svg>
      </button>
    </span>
  </div>

  <div class="settings-pop" id="settings-pop">
    <div class="settings-title">${T('ui.settings.title')}</div>
    <div id="settings-list"></div>
    <div class="settings-hint" id="settings-hint">${T('ui.settings.hint')}</div>
  </div>

  <div class="tabs">
    <button class="tab active" id="tab-overview" data-tab="overview">${T('ui.tab.overview')}</button>
    <button class="tab" id="tab-stats" data-tab="stats">${T('ui.tab.stats')}</button>
  </div>

  <div id="overview-view">
  <div class="card accent collapsible" id="account-card">
    <div class="card-head">
      <span class="email" id="email">${T('ui.email.loggedOut')}</span>
      <span class="badge active">${T('ui.badge.active')}</span>
      <span class="badge plan" id="plan"></span>
    </div>
    <div id="group-rows"></div>
    <div class="updated" id="updated">${T('ui.updated.waiting')}</div>
    <div class="detail" id="detail">
      <div class="expand-clip">
        <div id="detail-groups"></div>
      </div>
    </div>
  </div>

  <div class="card collapsible" id="ctx-card">
    <div class="card-title">
      <span>${T('ui.card.session')}</span>
      <span class="title-actions">
        <button class="link-btn" id="copy-session" title="${T('ui.btn.copyTitle')}">${T('ui.btn.copy')}</button>
        <button class="link-btn" id="pick">${T('ui.btn.switch')}</button>
        <button class="link-btn" id="refresh-session" title="${T('ui.btn.refreshSessionTitle')}">${T('ui.btn.refreshSession')}</button>
      </span>
    </div>
    <div class="conv-line">
      <span class="conv-label">${T('ui.conv.label')}</span>
      <span class="conv-name" id="conv-name">--</span>
      <span class="conv-id-wrap" id="conv-id-wrap">
        <span class="conv-paren">${T('diag.parenOpen')}</span><span class="conv-id" id="conv-id"></span><span class="conv-paren">${T('diag.parenClose')}</span>
      </span>
    </div>
    <div class="ctx-line" id="ctx-line">
      <span class="dot" id="ctx-light"></span>
      <span class="label">${T('ui.ctx.label')}</span>
      <span class="value" id="ctx-num">--</span>
      <span class="pct" id="ctx-pct">--</span>
      <span class="chevron" id="ctx-chevron" aria-hidden="true">›</span>
    </div>
    <div class="ctx-bar" id="ctx-bar"></div>
    <div class="ctx-base" id="ctx-base"></div>
    <div class="ctx-detail" id="ctx-detail">
      <div class="expand-clip">
        <div class="ctx-legend-title">${T('ui.ctx.legend')}</div>
        <div class="ctx-legend" id="ctx-legend"></div>
      </div>
    </div>
  </div>

  <div class="card rows-card" id="rows-card">
    <div class="card-title">
      <span>${T('ui.card.recent')}</span>
      <span class="muted" id="rows-hint"></span>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th class="time">${T('ui.col.time')}</th>
            <th>${T('ui.col.model')}</th>
            <th class="speed" title="${T('ui.col.speedTitle')}">${T('ui.col.speed')}</th>
            <th class="ttft">${T('ui.col.ttft')}</th>
            <th class="cache">${T('ui.col.cache')}</th>
          </tr>
        </thead>
        <tbody id="rows"></tbody>
      </table>
    </div>
    <div class="empty" id="rows-empty"></div>
  </div>
  </div>

  <div id="stats-view" hidden>
    <div class="stat-range">
      <button class="chip active" data-window="today">${T('ui.window.today')}</button>
      <button class="chip" data-window="7d">${T('ui.window.7d')}</button>
      <button class="chip" data-window="30d">${T('ui.window.30d')}</button>
      <button class="chip" data-window="all">${T('ui.window.all')}</button>
      <span class="spacer"></span>
      <button class="stat-refresh" id="stat-refresh" title="${T('ui.btn.rescanTitle')}">${T('ui.btn.rescan')}</button>
    </div>
    <div class="stat-scan" id="stat-scan" hidden></div>

    <div class="card stat-total-card">
      <div class="stat-total" id="stat-total">--</div>
      <div class="stat-total-label">${T('ui.stat.total')}</div>
      <div class="stat-sub" id="stat-sub"></div>
    </div>

    <div class="card">
      <div class="stat-grid">
        <div class="stat-cell"><span class="stat-v" id="stat-input">--</span><em>${T('ui.stat.input')}</em></div>
        <div class="stat-cell"><span class="stat-v" id="stat-output">--</span><em>${T('ui.stat.output')}</em></div>
        <div class="stat-cell"><span class="stat-v" id="stat-thinking">--</span><em>${T('ui.stat.thinking')}</em></div>
        <div class="stat-cell"><span class="stat-v" id="stat-cache">--</span><em>${T('ui.stat.cacheRead')}</em></div>
        <div class="stat-cell"><span class="stat-v" id="stat-calls">--</span><em>${T('ui.stat.calls')}</em></div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>${T('ui.card.last14')}</span>
        <span class="muted" id="stat-chart-hint"></span>
      </div>
      <div class="stat-chart" id="stat-chart"></div>
    </div>

    <div class="card">
      <div class="card-title"><span>${T('ui.card.byModel')}</span></div>
      <div class="stat-models" id="stat-models"></div>
    </div>
  </div>
  <div class="stat-tip" id="stat-tip" hidden></div>
<script nonce="${nonce}">
  /** 由扩展宿主注入的当前语言文案表 */
  const MESSAGES = ${messages};
  /** webview 内取文案：缺失时回落到 key 本身，避免出现 undefined */
  const t = (key) => (MESSAGES[key] != null ? MESSAGES[key] : key);
  const vscode = acquireVsCodeApi();
  const RING_CIRCUMFERENCE = 2 * Math.PI * 13;
  const $ = (id) => document.getElementById(id);
  /** 最近一次柱状图数据：面板宽度变化时按新宽度重绘，避免文字被拉伸 */
  let lastChart = { days: [], peakText: '' };

  /** 上下文构成的分段配色：进度条与图例共用同一数组，保证颜色一一对应 */
  const SEG_PALETTE = ['#4e94ce', '#d18616', '#3fb950', '#bc8cff', '#e5534b', '#39c5cf', '#db6d28', '#768390'];
  /* 统计柱状图配色：首个颜色与「速度」列一致（vscode-charts-purple），
     上下文分段条继续用上面的 SEG_PALETTE，两者互不影响 */
  const CHART_PALETTE = ['#b180f0', '#4e94ce', '#d18616', '#3fb950', '#39c5cf', '#e5534b', '#bc8cff', '#768390'];
  /** 分段名称的文案键（未知名称原样展示） */
  const SEG_NAME_KEYS = {
    'Chat Messages': 'seg.chatMessages',
    Tools: 'seg.tools',
    Skills: 'seg.skills',
    'System Prompt': 'seg.systemPrompt',
    'Mcp Tools': 'seg.mcpTools',
    Subagents: 'seg.subagents',
    Plugins: 'seg.plugins',
    Rules: 'seg.rules',
  };

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value == null ? '' : String(value);
  }

  /**
   * 转义要拼进 HTML 的文本（分组名与描述来自接口，不可直接插入）。
   *
   * @param {*} value 原始值
   * @returns {string} 转义后的文本
   */
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  /**
   * 依据档位取圆点字符。
   *
   * @param {string} level red / yellow / green
   * @returns {string} 圆点
   */
  function dotOf(level) {
    return level === 'red' ? '🔴' : level === 'yellow' ? '🟡' : level === 'green' ? '🟢' : '⚪';
  }

  function renderRing(ring, fraction, color) {
    if (!ring) return;
    if (typeof fraction !== 'number' || !isFinite(fraction)) {
      ring.setAttribute('stroke-dashoffset', String(RING_CIRCUMFERENCE));
      ring.style.stroke = 'var(--vscode-descriptionForeground)';
      return;
    }
    ring.style.stroke = color || 'currentColor';
    ring.setAttribute('stroke-dashoffset', String(RING_CIRCUMFERENCE * (1 - fraction)));
  }

  /**
   * 生成摘要行里的单桶指标节点（标签 + 百分比 + 进度条）。
   *
   * 注意：CSP 为 style-src 只放行带 nonce 的 style 元素，HTML 字符串里的内联
   * style 属性会被浏览器整条丢弃，因此进度条的宽度与颜色必须通过 CSSOM 写入。
   *
   * @param {string} label 5h / 周
   * @param {object|null} bucket 桶数据
   * @returns {HTMLSpanElement} 指标节点
   */
  function metricEl(label, bucket) {
    const wrap = document.createElement('span');
    wrap.className = 'metric';

    const labelEl = document.createElement('span');
    labelEl.className = 'metric-label';
    labelEl.textContent = label;

    const valueEl = document.createElement('span');
    valueEl.className = 'metric-value';
    valueEl.textContent = bucket ? bucket.percentText : '--';

    const barEl = document.createElement('span');
    barEl.className = 'bar';
    const fillEl = document.createElement('i');
    if (bucket) {
      const width = Math.max(0, Math.min(100, Number(bucket.percent) || 0));
      fillEl.style.width = width + '%';
      fillEl.style.background = bucket.color;
    }
    barEl.appendChild(fillEl);

    wrap.append(labelEl, valueEl, barEl);
    return wrap;
  }

  /**
   * 生成展开区里的单行（标题 + 描述 + 百分比 + 环形）。
   *
   * @param {string} label 行标题
   * @param {string} descId 描述元素 id
   * @param {string} pctId 百分比元素 id
   * @param {string} ringId 环形元素 id
   * @param {object|null} bucket 桶数据
   * @returns {string} HTML 片段
   */
  function detailRowHtml(label, descId, pctId, ringId, bucket) {
    return '<div class="detail-row">'
      + '<div class="detail-left">'
      + '<div class="detail-label">' + label + '</div>'
      + '<div class="detail-desc" id="' + descId + '">' + (bucket ? esc(bucket.description) : '--') + '</div>'
      + '</div>'
      + '<div class="detail-right">'
      + '<span class="detail-pct" id="' + pctId + '">' + (bucket ? esc(bucket.percentText) : '--') + '</span>'
      + '<svg width="28" height="28" viewBox="0 0 32 32">'
      + '<circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" stroke-opacity="0.25" stroke-width="4"></circle>'
      + '<circle id="' + ringId + '" cx="16" cy="16" r="13" fill="none" stroke-width="4"'
      + ' stroke-linecap="butt" stroke-dasharray="81.68" stroke-dashoffset="81.68"></circle>'
      + '</svg>'
      + '</div></div>';
  }

  function renderQuota(payload) {
    const quota = payload.quota;
    const rows = $('group-rows');
    const detail = $('detail-groups');
    rows.innerHTML = '';
    detail.innerHTML = '';
    const groups = quota && Array.isArray(quota.groups) ? quota.groups : [];

    if (!groups.length) {
      const message = quota
        ? (quota.allGroups && quota.allGroups.length ? t('quota.hiddenAll') : t('quota.empty'))
        : (payload.error ? t('quota.connectFailed') : t('quota.waiting'));
      rows.innerHTML = '<div class="quota-row"><span class="dot">⚪</span>'
        + '<span class="group-label">' + esc(message) + '</span>'
        + '<span class="chevron-spacer"></span></div>';
      setText('updated', quota && quota.updatedText ? t('quota.updatedPrefix') + quota.updatedText + t('quota.updatedSuffix') : '');
      return;
    }

    groups.forEach((group, index) => {
      const row = document.createElement('div');
      row.className = 'quota-row';

      const dotEl = document.createElement('span');
      dotEl.className = 'dot';
      dotEl.textContent = dotOf(group.level);

      const labelEl = document.createElement('span');
      labelEl.className = 'group-label';
      labelEl.textContent = group.label || group.name;

      const chevronEl = document.createElement('span');
      if (index === 0) {
        chevronEl.className = 'chevron';
        chevronEl.setAttribute('aria-hidden', 'true');
        chevronEl.textContent = '›';
      } else {
        chevronEl.className = 'chevron-spacer';
      }

      row.append(dotEl, labelEl, metricEl('5h', group.fiveHour), metricEl(t('bucket.weekShort'), group.weekly), chevronEl);
      rows.appendChild(row);

      const block = document.createElement('div');
      block.className = 'detail-box';
      block.innerHTML = '<div class="detail-title">' + esc(group.label || group.name) + '</div>'
        + detailRowHtml(t('bucket.fiveHour'), 'desc-5h-' + index, 'pct-5h-' + index, 'ring-5h-' + index, group.fiveHour)
        + detailRowHtml(t('bucket.weekly'), 'desc-w-' + index, 'pct-w-' + index, 'ring-w-' + index, group.weekly);
      detail.appendChild(block);
    });

    setText('updated', quota.updatedText ? t('quota.updatedPrefix') + quota.updatedText + t('quota.updatedSuffix') : '');
    groups.forEach((group, index) => {
      renderRing(
        $('ring-5h-' + index),
        group.fiveHour ? group.fiveHour.percent / 100 : null,
        group.fiveHour ? group.fiveHour.color : null
      );
      renderRing(
        $('ring-w-' + index),
        group.weekly ? group.weekly.percent / 100 : null,
        group.weekly ? group.weekly.color : null
      );
    });
  }

  /**
   * 渲染设置浮层里的额度分组勾选项。
   *
   * @param {object} payload 面板载荷
   * @returns {void}
   */
  function renderSettings(payload) {
    const quota = payload.quota;
    const hidden = new Set((quota && quota.hiddenGroups) || []);
    // groupItems 带展示简称；老载荷只有 allGroups 时按原样兜底
    const items = quota && Array.isArray(quota.groupItems)
      ? quota.groupItems
      : (quota && Array.isArray(quota.allGroups) ? quota.allGroups.map((name) => ({ name, label: name })) : []);
    const list = $('settings-list');
    list.innerHTML = '';
    if (!items.length) {
      list.innerHTML = '<div class="settings-hint">' + t('settings.empty') + '</div>';
      return;
    }
    items.forEach((entry) => {
      const name = entry.name;
      const item = document.createElement('label');
      item.className = 'settings-item';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !hidden.has(name);
      box.addEventListener('change', () => vscode.postMessage({ type: 'toggleGroup', group: name }));
      const text = document.createElement('span');
      // 只显示模型名（Gemini / Claude / GPT），完整分组名放 tooltip
      text.textContent = entry.label || name;
      item.appendChild(box);
      item.appendChild(text);
      item.title = name;
      list.appendChild(item);
    });
  }

  function renderContext(payload) {
    const ctx = payload.context;
    const bar = $('ctx-bar');
    const legend = $('ctx-legend');
    if (!ctx) {
      setText('conv-name', t('session.none'));
      const emptyWrap = $('conv-id-wrap');
      if (emptyWrap) emptyWrap.style.display = 'none';
      setText('ctx-num', '--');
      setText('ctx-pct', '--');
      setText('ctx-light', '');
      bar.innerHTML = '';
      legend.textContent = '';
      setText('ctx-base', '');
      return;
    }
    const running = ctx.runningCount > 1 ? t('session.runningPrefix') + ctx.runningCount + t('session.runningSuffix') : '';
    setText('conv-name', (ctx.title || t('session.unnamed')) + running);
    const idWrap = $('conv-id-wrap');
    if (idWrap) idWrap.style.display = ctx.id ? '' : 'none';
    setText('conv-id', ctx.id || '');
    const idEl = $('conv-id');
    if (idEl && ctx.id) idEl.title = t('session.fullId') + ctx.id;
    setText('ctx-num', ctx.usedText + ' / ' + ctx.maxText);
    setText('ctx-pct', ctx.percentText);
    setText('ctx-light', dotOf(ctx.level));
    const ctxLightEl = $('ctx-light');
    if (ctxLightEl) {
      ctxLightEl.title = t('session.levelLabel')
        + (ctx.level === 'red' ? t('session.levelHigh') : ctx.level === 'yellow' ? t('session.levelMedium') : ctx.level === 'green' ? t('session.levelLow') : t('session.unknown'));
    }

    bar.innerHTML = '';
    legend.textContent = '';
    let usedPct = 0;
    (ctx.segments || []).forEach((seg, i) => {
      if (usedPct >= 100) return;
      const color = SEG_PALETTE[i % SEG_PALETTE.length];
      const el = document.createElement('i');
      // 分段宽度之和不超过 100%，剩余部分露出轨道底色即「可用余量」
      const width = Math.min(Math.max(0.5, seg.width), 100 - usedPct);
      usedPct += width;
      el.style.width = width + '%';
      el.style.background = color;
      el.title = seg.name + '：' + seg.text + ' tokens';
      bar.appendChild(el);

      const swatch = document.createElement('span');
      swatch.className = 'sw';
      swatch.style.background = color;
      const name = document.createElement('span');
      name.className = 'nm';
      name.textContent = SEG_NAME_KEYS[seg.name] ? t(SEG_NAME_KEYS[seg.name]) : seg.name;
      if (SEG_NAME_KEYS[seg.name]) name.title = seg.name;
      const tokens = document.createElement('span');
      tokens.className = 'tk';
      tokens.textContent = seg.text;
      const share = document.createElement('span');
      share.className = 'pc';
      share.textContent = (Number(seg.width) || 0).toFixed(1) + '%';
      legend.append(swatch, name, tokens, share);
    });

    setText('ctx-base', ctx.base ? t('session.baseOverhead') + ctx.base.totalText + t('diag.parenOpen') + ctx.base.detail + t('diag.parenClose') : '');
  }

  function renderRows(payload) {
    const tbody = $('rows');
    const empty = $('rows-empty');
    tbody.textContent = '';
    const rows = payload.rows || [];
    setText('rows-hint', rows.length ? t('session.recentPrefix') + rows.length + t('session.timesSuffix') : '');
    if (!rows.length) {
      empty.style.display = 'block';
      empty.textContent = payload.hubReady
        ? t('rows.empty')
        : t('rows.noHub');
      return;
    }
    empty.style.display = 'none';
    const frag = document.createDocumentFragment();
    rows.forEach((row) => {
      const tr = document.createElement('tr');
      if (row.isLive) tr.className = 'live';
      // 日期与时刻合并成单行「MM-DD HH:mm」，时间列已加宽，不再插日期分隔行
      const timeText = [row.timeDateText, row.timeClockText].filter(Boolean).join(' ');
      const cells = [
        { cls: 'time', text: timeText, title: row.timeTitle },
        { cls: 'model', text: row.model, title: row.modelTitle, tag: row.thinkingText, sub: row.hasSubagent },
        { cls: 'speed', text: row.speedText, title: row.speedTitle, unit: row.speedUnit },
        { cls: 'ttft', text: row.ttftText },
        { cls: 'cache', text: row.cacheText, title: row.cacheTitle, color: row.cacheColor },
      ];
      cells.forEach((cell) => {
        const td = document.createElement('td');
        td.className = cell.cls;
        if (cell.unit) {
          td.appendChild(document.createTextNode(cell.text == null ? '' : String(cell.text)));
          const unit = document.createElement('span');
          unit.className = 'unit';
          unit.textContent = cell.unit;
          td.appendChild(unit);
        } else {
          td.textContent = cell.text == null ? '' : String(cell.text);
          if (cell.tag) {
            // 模型名独占剩余空间并省略，强度标记始终完整可见
            const name = document.createElement('span');
            name.className = 'm-name';
            name.textContent = td.textContent;
            td.textContent = '';
            td.appendChild(name);
          }
        }
        if (cell.tag) {
          const tag = document.createElement('span');
          tag.className = 'think';
          tag.textContent = cell.tag;
          tag.title = t('thinking.prefix') + cell.tag;
          td.appendChild(tag);
        }
        if (cell.sub) {
          // 子代理标记：该次执行里发起了 invoke_subagent / send_message
          const sub = document.createElement('span');
          sub.className = 'subagent';
          sub.textContent = t('badge.sub');
          sub.title = t('badge.subTitle');
          td.appendChild(sub);
          td.classList.add('has-sub');
        }
        if (cell.title) td.title = cell.title;
        if (cell.color) td.style.color = cell.color;
        tr.appendChild(td);
      });
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);
  }

  function render(payload) {
    const account = payload.account || {};
    setText('email', account.emailText || t('ui.email.loggedOut'));

    const privacy = $('privacy');
    if (privacy) {
      const masked = payload.privacyHidden !== false;
      privacy.classList.toggle('masked', masked);
      privacy.title = masked ? t('ui.privacy.show') : t('ui.privacy.hide');
    }
    const plan = $('plan');
    if (plan) {
      const planLabel = account.planLabel || account.planName;
      if (planLabel) {
        plan.style.display = 'inline';
        plan.textContent = planLabel;
        plan.className = 'badge plan tier-' + (account.planTier || 'unknown');
        plan.title = account.planRawName ? t('plan.prefix') + account.planRawName : '';
      } else {
        plan.style.display = 'none';
      }
    }
    renderQuota(payload);
    renderContext(payload);
    renderRows(payload);
    renderSettings(payload);
    renderTabs(payload);
    renderStats(payload);
    renderSessionRefresh(payload);
  }

  /**
   * 更新「会话刷新」按钮的忙碌态。
   *
   * @param {object} payload 面板载荷
   * @returns {void}
   */
  function renderSessionRefresh(payload) {
    const btn = $('refresh-session');
    if (!btn) return;
    const busy = Boolean(payload.sessionRefreshing);
    btn.disabled = busy;
    btn.textContent = busy ? t('session.refreshing') : t('ui.btn.refreshSession');
  }

  /**
   * 切换「概览 / 统计」两个 tab。
   *
   * @param {object} payload 面板载荷
   * @returns {void}
   */
  function renderTabs(payload) {
    const tab = (payload.stats && payload.stats.tab) === 'stats' ? 'stats' : 'overview';
    $('overview-view').hidden = tab !== 'overview';
    $('stats-view').hidden = tab !== 'stats';
    $('tab-overview').classList.toggle('active', tab === 'overview');
    $('tab-stats').classList.toggle('active', tab === 'stats');
  }

  /**
   * 渲染统计视图：总量、指标网格、每日柱状图、模型排行。
   *
   * 图表用 SVG 元素绘制——CSP 只放行带 nonce 的 <style> 与 CSSOM，
   * HTML 字符串里的内联 style 会被丢弃，因此所有动态尺寸都走元素属性或 style 赋值。
   *
   * @param {object} payload 面板载荷
   * @returns {void}
   */
  function renderStats(payload) {
    const stats = payload.stats || {};
    const totals = stats.totals || null;

    // 时间窗按钮
    document.querySelectorAll('.chip[data-window]').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.window === stats.window);
    });

    // 扫描进度
    const scan = $('stat-scan');
    const refreshBtn = $('stat-refresh');
    if (refreshBtn) {
      const busy = Boolean(stats.scanning);
      refreshBtn.disabled = busy;
      refreshBtn.textContent = busy ? t('session.refreshing') : t('ui.btn.refreshSession');
    }
    if (stats.scanning) {
      scan.hidden = false;
      scan.textContent =
        t('stats.scanning') + stats.scanning.done + '/' + stats.scanning.total + '…';
    } else if (stats.error) {
      scan.hidden = false;
      scan.textContent = t('stats.failed') + stats.error;
    } else {
      scan.hidden = true;
      scan.textContent = '';
    }

    setText('stat-total', totals ? totals.totalText : '--');
    setText('stat-input', totals ? totals.inputText : '--');
    setText('stat-output', totals ? totals.outputText : '--');
    setText('stat-thinking', totals ? totals.thinkingText : '--');
    setText('stat-cache', totals ? totals.cacheText : '--');
    setText('stat-calls', totals ? totals.callsText : '--');
    // 紧凑格式会丢精度，悬停给出精确值
    $('stat-total').title = totals ? t('stats.totalPrefix') + totals.exactTotal + ' Token' : '';
    $('stat-input').title = totals ? t('stats.inputPrefix') + totals.exactInput : '';
    $('stat-output').title = totals ? t('stats.outputPrefix') + totals.exactOutput : '';
    $('stat-thinking').title = totals ? t('stats.thinkingPrefix') + totals.exactThinking : '';
    $('stat-cache').title = totals ? t('stats.cachePrefix') + totals.exactCache : '';

    const sub = $('stat-sub');
    if (totals) {
      const cacheRate = totals.cacheRatio === null
        ? t('stats.noCache')
        : t('stats.cacheHit') + (totals.cacheRatio * 100).toFixed(0) + '%';
      const updated = stats.updatedText ? ' · ' + stats.updatedText : '';
      sub.textContent = totals.callsText + t('stats.callsSuffix') + cacheRate + updated;
    } else {
      sub.textContent = t('stats.empty');
    }

    renderStatChart(stats.daily || [], stats.peakText || '');
    renderStatModels(stats.models || []);
  }

  /**
   * 绘制每日柱状图。
   *
   * @param {Array<{ label: string, ratio: number, total: number }>} days 每日数据
   * @param {string} peakText 峰值文本
   * @returns {void}
   */
  function renderStatChart(days, peakText) {
    const box = $('stat-chart');
    const hint = $('stat-chart-hint');
    lastChart = { days, peakText };
    box.textContent = '';
    if (!days.length) {
      hint.textContent = t('stats.noData');
      return;
    }
    hint.textContent = peakText ? t('stats.peak') + peakText : '';

    const NS = 'http://www.w3.org/2000/svg';
    const height = 132;
    const axisH = 18;
    const plotH = height - axisH;
    // viewBox 宽度跟随容器实际宽度：否则 preserveAspectRatio="none" 会把日期文字横向拉扁
    const width = Math.max(160, Math.round(box.clientWidth || 300));
    const slot = width / days.length;
    const barW = Math.max(6, Math.min(18, slot * 0.66));

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    days.forEach((day, index) => {
      const x = index * slot + (slot - barW) / 2;
      // 堆叠：按模型分段自下而上累加，段高与 Token 成正比
      let accH = 0;
      const segments = (day.segments || []).filter((seg) => seg.value > 0);
      if (!segments.length && day.total > 0) {
        segments.push({ value: day.total, ratio: 1, colorIndex: 0, model: t('stats.unknownModel'), valueText: day.totalText });
      }
      segments.forEach((seg) => {
        const segH = (seg.value / Math.max(day.total, 1)) * day.ratio * (plotH - 2);
        if (segH <= 0) return;
        const rect = document.createElementNS(NS, 'rect');
        rect.setAttribute('class', 'chart-bar');
        rect.setAttribute('x', String(x.toFixed(2)));
        rect.setAttribute('y', String((plotH - accH - segH).toFixed(2)));
        rect.setAttribute('width', String(barW.toFixed(2)));
        rect.setAttribute('height', String(segH.toFixed(2)));
        // 用 CSSOM 设色：preset attribute 会被同名的 CSS 类规则覆盖
        rect.style.fill =
          CHART_PALETTE[((seg.colorIndex % CHART_PALETTE.length) + CHART_PALETTE.length) % CHART_PALETTE.length];
        // 顶部一段加圆角，其余保持直角，堆叠块之间不留缝
        svg.appendChild(rect);
        accH += segH;
      });

      // 命中区域：整列可悬停，比只悬停细柱好点中
      const hit = document.createElementNS(NS, 'rect');
      hit.setAttribute('class', 'chart-hit');
      hit.setAttribute('x', String((index * slot).toFixed(2)));
      hit.setAttribute('y', '0');
      hit.setAttribute('width', String(slot.toFixed(2)));
      hit.setAttribute('height', String(plotH));
      hit.addEventListener('mouseenter', (event) => showChartTip(day, event));
      hit.addEventListener('mousemove', (event) => moveChartTip(event));
      hit.addEventListener('mouseleave', hideChartTip);
      svg.appendChild(hit);

      // 只在首、中、末标注日期，避免密集重叠
      if (index === 0 || index === days.length - 1 || index === Math.floor(days.length / 2)) {
        const text = document.createElementNS(NS, 'text');
        text.setAttribute('class', 'axis');
        text.setAttribute('x', String((index * slot + slot / 2).toFixed(2)));
        text.setAttribute('y', String(height - 4));
        text.setAttribute('text-anchor', 'middle');
        text.textContent = day.label;
        svg.appendChild(text);
      }
    });

    box.appendChild(svg);
  }

  /**
   * 显示柱状图悬停提示。
   *
   * @param {object} day 当天数据
   * @param {MouseEvent} event 鼠标事件
   * @returns {void}
   */
  function showChartTip(day, event) {
    const tip = $('stat-tip');
    if (!tip) return;
    tip.textContent = '';

    const title = document.createElement('div');
    title.className = 'tip-title';
    title.textContent = day.day + ' · ' + day.totalText;
    tip.appendChild(title);

    (day.segments || []).forEach((seg) => {
      const row = document.createElement('div');
      row.className = 'tip-row';
      const dot = document.createElement('i');
      dot.style.background =
        CHART_PALETTE[((seg.colorIndex % CHART_PALETTE.length) + CHART_PALETTE.length) % CHART_PALETTE.length];
      const name = document.createElement('span');
      name.textContent = seg.model;
      const value = document.createElement('b');
      value.textContent = seg.valueText;
      row.append(dot, name, value);
      tip.appendChild(row);
    });

    tip.hidden = false;
    moveChartTip(event);
  }

  /**
   * 跟随鼠标移动提示框，并保证不超出面板边界。
   *
   * @param {MouseEvent} event 鼠标事件
   * @returns {void}
   */
  function moveChartTip(event) {
    const tip = $('stat-tip');
    if (!tip || tip.hidden) return;
    const pad = 10;
    const rect = tip.getBoundingClientRect();
    let left = event.clientX + 12;
    let top = event.clientY - rect.height - 8;
    if (left + rect.width > window.innerWidth - pad) left = window.innerWidth - rect.width - pad;
    if (top < pad) top = event.clientY + 14;
    tip.style.left = Math.max(pad, left) + 'px';
    tip.style.top = Math.max(pad, top) + 'px';
  }

  /**
   * 隐藏柱状图提示。
   *
   * @returns {void}
   */
  function hideChartTip() {
    const tip = $('stat-tip');
    if (tip) tip.hidden = true;
  }

  /**
   * 渲染按模型的输出 Token 排行。
   *
   * @param {Array<{ model: string, outputText: string, calls: number, ratio: number }>} models 模型数据
   * @returns {void}
   */
  function renderStatModels(models) {
    const box = $('stat-models');
    box.textContent = '';
    if (!models.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = t('stats.empty');
      box.appendChild(empty);
      return;
    }
    for (const item of models) {
      const row = document.createElement('div');
      row.className = 'stat-model';

      const name = document.createElement('span');
      name.className = 'nm';
      name.textContent = item.model;
      name.title = item.model;

      const value = document.createElement('span');
      value.className = 'vl';
      value.textContent = item.outputText + ' · ' + item.calls + t('session.timesSuffix');
      if (item.exactText) value.title = t('stats.outputPrefix') + item.exactText + ' Token';

      const track = document.createElement('div');
      track.className = 'track';
      const fill = document.createElement('div');
      fill.className = 'fill';
      // 动态宽度只能走 CSSOM：CSP 会丢弃 HTML 字符串里的内联 style
      fill.style.width = Math.max(2, Math.round(item.ratio * 100)) + '%';
      // 与柱状图同色：同一模型在两处颜色一致
      if (typeof item.colorIndex === 'number') {
        fill.style.background =
          CHART_PALETTE[((item.colorIndex % CHART_PALETTE.length) + CHART_PALETTE.length) % CHART_PALETTE.length];
      }
      track.appendChild(fill);

      row.append(name, value, track);
      box.appendChild(row);
    }
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.type !== 'state') return;
    render(msg.payload || {});
  });

  // 面板宽度变化时重绘柱状图（viewBox 依赖实际宽度）
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (!lastChart.days.length) return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      renderStatChart(lastChart.days, lastChart.peakText);
    }, 120);
  });

  /**
   * 绑定整卡折叠：点击卡片上的非交互区域即切换展开态。
   *
   * 按钮与已展开内容不触发折叠，避免误收起正在阅读/选择的区域。
   * 指示箭头按卡片内的 .chevron 查找（额度卡可能有多行摘要）。
   *
   * @param {string} cardId 卡片容器 id
   * @param {string} detailId 折叠内容容器 id
   * @returns {void}
   */
  function bindCardToggle(cardId, detailId) {
    const card = $(cardId);
    const detail = $(detailId);
    if (!card || !detail) return;
    card.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      if (detail.contains(event.target)) return;
      const open = detail.classList.toggle('open');
      const chevron = card.querySelector('.chevron');
      if (chevron) chevron.classList.toggle('open', open);
    });
  }
  bindCardToggle('account-card', 'detail');
  bindCardToggle('ctx-card', 'ctx-detail');
  $('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
  $('tab-overview').addEventListener('click', () => vscode.postMessage({ type: 'setTab', tab: 'overview' }));
  $('tab-stats').addEventListener('click', () => vscode.postMessage({ type: 'setTab', tab: 'stats' }));
  document.querySelectorAll('.chip[data-window]').forEach((chip) => {
    chip.addEventListener('click', () => {
      vscode.postMessage({ type: 'setWindow', window: chip.dataset.window });
    });
  });
  $('privacy').addEventListener('click', () => vscode.postMessage({ type: 'togglePrivacy' }));
  $('pick').addEventListener('click', () => vscode.postMessage({ type: 'pick' }));
  $('refresh-session').addEventListener('click', () => vscode.postMessage({ type: 'refreshSession' }));
  $('stat-refresh').addEventListener('click', () => vscode.postMessage({ type: 'refreshStats' }));
  $('copy-session').addEventListener('click', () => vscode.postMessage({ type: 'copySession' }));
  $('settings').addEventListener('click', (event) => {
    event.stopPropagation();
    const open = $('settings-pop').classList.toggle('open');
    $('settings').classList.toggle('on', open);
  });
  document.addEventListener('click', (event) => {
    const pop = $('settings-pop');
    if (!pop.classList.contains('open')) return;
    if (pop.contains(event.target) || event.target.closest('#settings')) return;
    pop.classList.remove('open');
    $('settings').classList.remove('on');
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}

/**
 * 会话切换：列出同工作区最近会话供手动锁定。
 *
 * @returns {Promise<void>}
 */
async function pickConversationCommand() {
  const { format } = await getMods();
  if (!state.summaries.length) await refreshContext();
  const nowMs = Date.now();
  const items = [{ label: T('picker.auto'), id: '' }];
  for (const summary of state.summaries.slice(0, 60)) {
    const running = summary.status === RUNNING_STATUS ? '$(sync~spin) ' : '';
    items.push({
      label: running + summary.title,
      description: format.relativeText(summary.lastInputMs || summary.lastModifiedMs, nowMs),
      id: summary.id,
    });
  }
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: T('picker.title'),
  });
  if (!picked) return;
  if (extensionContext) {
    await extensionContext.workspaceState.update('pinnedConversationId', picked.id || '');
  }
  await refreshContext();
}

/**
 * 切换邮箱隐私模式。
 *
 * 直接写回 `agideLite.maskEmail` 设置，保证面板按钮与设置页状态一致，
 * 避免出现两处开关互相覆盖。
 *
 * @returns {Promise<void>}
 */
async function togglePrivacy() {
  const current = readConfig('maskEmail', true);
  await vscode.workspace
    .getConfiguration('agideLite')
    .update('maskEmail', !current, vscode.ConfigurationTarget.Global);
  render();
}

/**
 * 切换某个额度分组的显示状态。
 *
 * 写入配置项 `hiddenGroups`（被隐藏的分组名数组），空数组表示全部显示。
 *
 * @param {string} name 分组显示名
 * @returns {Promise<void>}
 */
async function toggleQuotaGroup(name) {
  const hidden = hiddenQuotaGroups();
  if (hidden.has(name)) hidden.delete(name);
  else hidden.add(name);
  await vscode.workspace
    .getConfiguration('agideLite')
    .update('hiddenGroups', [...hidden], vscode.ConfigurationTarget.Global);
  render();
}

/**
 * 复制当前会话的名称、ID 与本机目录。
 *
 * 输出格式：
 * ```
 * 会话：会话标题
 * ID：<会话 ID>
 * 目录：<数据根>/brain/<会话 ID>
 * ```
 *
 * @returns {Promise<void>}
 */
async function copySessionInfo() {
  if (!state.conversationId) {
    vscode.window.showWarningMessage(T('copy.noSession'));
    return;
  }
  const { context, format } = await getMods();
  const dir = context.resolveConversationPath(state.conversationId);
  const text = format.buildSessionChipText({
    title: state.conversationTitle,
    id: state.conversationId,
    dir,
  });
  await vscode.env.clipboard.writeText(text);
  vscode.window.showInformationMessage(T('copy.chipDone'));
}

/**
 * 复制会话的纯文本三行信息（会话名 / ID / 本机目录）。
 *
 * 面板上的「复制」已改为输出芯片语法，此处供需要原始路径时使用。
 *
 * @returns {Promise<void>}
 */
async function copySessionPlainCommand() {
  if (!state.conversationId) {
    vscode.window.showWarningMessage(T('copy.noSession'));
    return;
  }
  const { context, format } = await getMods();
  const dir = context.resolveConversationPath(state.conversationId);
  const text = format.buildSessionCopyText({
    title: state.conversationTitle,
    id: state.conversationId,
    dir,
  });
  await vscode.env.clipboard.writeText(text);
  vscode.window.showInformationMessage(T('copy.plainDone'));
}

/**
 * 复制脱敏后的诊断信息。
 *
 * @returns {Promise<void>}
 */
async function copyDiagnostics() {
  const lines = [
    T('diag.title'),
    T('diag.time') + new Date().toLocaleString(i18nRef ? i18nRef.currentLocale() : 'zh-CN'),
    T('diag.hubReady') + (state.hubReady ? T('diag.yes') : T('diag.no')),
    T('diag.quotaRpc') + state.diag.quotaMs + ' ms',
    T('diag.ctxRpc') + state.diag.contextMs + ' ms',
    T('diag.quotaUpdated') + (state.lastQuotaAtMs ? new Date(state.lastQuotaAtMs).toLocaleString(i18nRef ? i18nRef.currentLocale() : 'zh-CN') : T('diag.neverRefreshed')),
    T('diag.currentSession') + (state.conversationId ? state.conversationId.slice(0, 8) + '…' : T('diag.none')) + T('diag.parenOpen') + state.conversationSource + T('diag.parenClose'),
    T('diag.runningCount') + state.runningCount,
    T('diag.callCount') + state.rows.length,
    T('diag.error') + (state.error || T('diag.none')),
  ];
  await vscode.env.clipboard.writeText(lines.join('\n'));
  vscode.window.showInformationMessage(T('diag.copied'));
}

/**
 * 主调度：按配置节奏分别刷新额度与上下文。
 *
 * @returns {void}
 */
function startTicker() {
  if (ticker) clearInterval(ticker);
  ticker = setInterval(() => {
    const now = Date.now();
    const quotaSec = Math.max(10, Number(readConfig('quotaRefreshSec', 30)) || 30);
    if (now - state.lastQuotaAttemptMs >= quotaSec * 1000) {
      void refreshQuota();
    }
    const ctxSec =
      state.runningCount > 0
        ? Math.max(1, Number(readConfig('contextRefreshSec', 2)) || 2)
        : IDLE_CONTEXT_REFRESH_SEC;
    if (now - state.lastContextAttemptMs >= ctxSec * 1000) {
      void refreshContext();
    }
    // 统计：仅当面板可见且停在统计页时，按固定间隔做增量刷新。
    // 面板不可见或停在概览页时不跑，避免无谓的磁盘扫描。
    const statsVisible = Boolean(currentView && currentView.visible && state.stats.tab === 'stats');
    if (
      statsVisible &&
      !state.stats.scanBusy &&
      now - state.stats.lastScanAtMs >= STATS_AUTO_REFRESH_SEC * 1000
    ) {
      void refreshStats(false);
    }
  }, TICK_MS);
}

/**
 * 扩展激活入口。
 *
 * @param {vscode.ExtensionContext} context 扩展上下文
 * @returns {void}
 */
function activate(context) {
  extensionContext = context;

  // 数据模块加载前就要显示状态栏，此处用最轻量的语言判断占位，随后由 i18n 接管
  const uiIsZh = /^zh/i.test(vscode.env.language || '');
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.command = 'agideLite.focus';
  statusItem.text = '$(pulse) ' + (uiIsZh ? '等待会话' : 'Waiting for session');
  statusItem.tooltip = uiIsZh ? '点击打开 AGA 面板' : 'Click to open the AGA panel';
  statusItem.show();
  context.subscriptions.push(statusItem);

  const provider = {
    /**
     * 解析 webview 视图。
     *
     * @param {vscode.WebviewView} webviewView 视图实例
     * @returns {void}
     */
    resolveWebviewView(webviewView) {
      currentView = webviewView;
      webviewView.webview.options = { enableScripts: true };
      webviewView.webview.html = buildHtml(webviewView.webview);
      webviewView.webview.onDidReceiveMessage((msg) => {
        if (msg?.type === 'ready') {
          render();
          return;
        }
        if (msg?.type === 'refresh') {
          state.base = null;
          state.baseTried = false;
          void refreshQuota();
          void refreshContext();
          // 统计只做增量：全量重扫走统计页自己的刷新按钮，避免工具条刷新卡 12 秒
          void refreshStats(false);
          return;
        }
        if (msg?.type === 'setTab' && (msg.tab === 'overview' || msg.tab === 'stats')) {
          state.stats.tab = msg.tab;
          render();
          if (msg.tab === 'stats' && !state.stats.scanBusy) {
            // 切回统计时若距上次扫描超过 30 秒，做一次增量刷新（缓存命中会很快）
            const stale = Date.now() - state.stats.lastScanAtMs > 30000;
            if (!state.stats.result || stale) void refreshStats(false);
          }
          return;
        }
        if (msg?.type === 'refreshStats') {
          void refreshStats(true);
          return;
        }
        if (
          msg?.type === 'setWindow' &&
          ['today', '7d', '30d', 'all'].includes(msg.window)
        ) {
          void setStatsWindow(msg.window);
          return;
        }
        if (msg?.type === 'pick') {
          void pickConversationCommand();
        }
        if (msg?.type === 'refreshSession') {
          void refreshSessionNow();
          return;
        }
        if (msg?.type === 'togglePrivacy') {
          void togglePrivacy();
        }
        if (msg?.type === 'toggleGroup' && typeof msg.group === 'string') {
          void toggleQuotaGroup(msg.group);
        }
        if (msg?.type === 'copySession') {
          void copySessionInfo();
        }
      });
      webviewView.onDidDispose(() => {
        if (currentView === webviewView) currentView = null;
      });
      render();
    },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('agideLite.usageView', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('agideLite.refresh', async () => {
      state.base = null;
      state.baseTried = false;
      await Promise.all([refreshQuota(), refreshContext()]);
      vscode.window.showInformationMessage(
        state.error ? T('cmd.refreshFailed') + state.error : T('cmd.refreshed') + state.rows.length + T('session.timesSuffix')
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('agideLite.focus', () => {
      void vscode.commands.executeCommand('agideLite.usageView.focus');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('agideLite.pickConversation', () => pickConversationCommand())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('agideLite.copyDiagnostics', () => copyDiagnostics())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('agideLite.copySessionPlain', () => copySessionPlainCommand())
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('agideLite')) {
        startTicker();
        render();
      }
    })
  );

  // 首轮全量加载，随后进入定时调度
  void refreshQuota();
  void refreshContext();
  // 统计走后台增量扫描：先读磁盘缓存瞬时出结果，再补齐变化的会话。
  // 延后启动，避免与首屏的额度/上下文刷新抢 hub。
  setTimeout(() => {
    if (extensionContext) void refreshStats(false);
  }, 3000);
  startTicker();
}

/**
 * 扩展停用清理。
 *
 * @returns {void}
 */
function deactivate() {
  if (ticker) clearInterval(ticker);
  ticker = null;
  currentView = null;
}

module.exports = { activate, deactivate };
