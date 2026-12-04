/**
 * @fileoverview 极简国际化：按宿主界面语言选择文案表。
 *
 * 采用平铺 key-value，缺失时回落到中文表，未知 key 原样返回，
 * 保证部分迁移期间界面不会出现空白或 `undefined`。
 *
 * 覆盖范围：状态栏、命令与设置项（package.nls），以及面板静态文案（阶段 2）。
 * 面板内的动态文案（如各类空态、错误提示）随后续阶段迁移。
 */

/** 中文文案表（默认语言，同时作为回落基表） */
const ZH_CN = Object.freeze({
  // 状态栏
  'status.fiveHour': '5小时',
  'status.weekly': '周',
  'status.context': '上下文',
  'status.waiting': '等待会话',
  'status.openPanel': '点击打开 AGA 面板',
  'status.notConnected': '尚未连接 Antigravity agent hub，开始对话后会自动连接。',
  'status.connFailed': '$(warning) AGA：连接失败',
  'group.fallback': '额度',

  // 时间单位：中文带前导空格，英文用紧凑后缀
  'unit.day': ' 天',
  'unit.hour': ' 小时',
  'unit.minute': ' 分钟',
  'unit.lessThanMinute': '不足 1 分钟',

  // 状态栏悬停提示
  'tooltip.unknownAccount': '账号信息未知',
  'tooltip.remaining': '剩余 ',
  'tooltip.resetAfter': ' 后重置）',
  'tooltip.updatedAt': '更新于 ',
  'tooltip.notRefreshed': '尚未刷新',
  'tooltip.session': '会话：',

  // 工具条与设置浮层
  'ui.settings.title': '显示额度分组',
  'ui.settings.btnTitle': '设置：选择要显示的额度分组',
  'ui.settings.hint': '默认全部勾选；未列出的分组表示当前套餐未提供。',
  'ui.privacy.show': '显示完整邮箱',
  'ui.privacy.hide': '隐藏账号邮箱',
  'ui.refresh.title': '刷新',

  // 标签页
  'ui.tab.overview': '概览',
  'ui.tab.stats': '统计',

  // 账号卡
  'ui.email.loggedOut': '未登录',
  'ui.badge.active': '当前激活',
  'ui.updated.waiting': '等待数据…',

  // 当前会话卡
  'ui.card.session': '当前会话',
  'ui.btn.copy': '复制',
  'ui.btn.copyTitle': '复制会话名称、ID 与本机目录',
  'ui.btn.switch': '切换',
  'ui.btn.refreshSession': '刷新',
  'ui.btn.refreshSessionTitle': '重新读取当前打开的会话并刷新上下文',
  'ui.conv.label': '会话名称：',
  'ui.ctx.label': '上下文',
  'ui.ctx.legend': '构成明细',

  // 最近调用
  'ui.card.recent': '最近调用',
  'ui.col.time': '时间',
  'ui.col.model': '模型',
  'ui.col.speed': '速度',
  'ui.col.speedTitle': '请求级吞吐：输出 Token /（首字 + 流式时长），与 antigravity-usage-monitor 口径一致',
  'ui.col.ttft': '首字',
  'ui.col.cache': '缓存',

  // 统计页
  'ui.window.today': '今天',
  'ui.window.7d': '7 天',
  'ui.window.30d': '30 天',
  'ui.window.all': '全部',
  'ui.btn.rescan': '刷新',
  'ui.btn.rescanTitle': '重新扫描历史会话并更新统计',
  'ui.stat.total': '总 Token（输入 + 输出）',
  'ui.stat.input': '输入',
  'ui.stat.output': '输出',
  'ui.stat.thinking': '其中思考',
  'ui.stat.cacheRead': '缓存读取',
  'ui.stat.calls': '调用次数',
  'ui.card.last14': '最近 14 天',
  'ui.card.byModel': '按模型',

  // 上下文构成分段名
  'seg.chatMessages': '对话消息',
  'seg.tools': '工具调用',
  'seg.skills': '技能',
  'seg.systemPrompt': '系统提示词',
  'seg.mcpTools': 'MCP 工具',
  'seg.subagents': '子代理',
  'seg.plugins': '插件',
  'seg.rules': '规则',

  // 额度状态
  'quota.hiddenAll': '已隐藏全部额度分组',
  'quota.empty': '接口未返回额度分组',
  'quota.connectFailed': '连接失败',
  'quota.waiting': '等待数据…',
  'quota.updated': '更新',
  // 「刚刚更新」与「Updated just now」语序相反，拆成前后缀拼接
  'quota.updatedPrefix': '',
  'quota.updatedSuffix': '更新',
  'rel.justNow': '刚刚',
  'rel.minutesAgo': ' 分钟前',
  'rel.hoursAgo': ' 小时前',
  'rel.daysAgo': ' 天前',
  'plan.trial': '试用',
  'bucket.fiveHour': '五小时额度',
  'bucket.weekly': '周额度',
  'bucket.weekShort': '周',
  'bucket.fiveHourShort': '5 小时',
  'settings.empty': '尚无额度分组数据，先完成一次刷新。',

  // 会话与上下文
  'session.none': '未找到可统计的会话',
  'session.runningPrefix': '（',
  'session.runningSuffix': ' 个会话运行中）',
  'session.unnamed': '(未命名会话)',
  'session.fullId': '完整会话 ID：',
  'session.levelLabel': '上下文占用档位：',
  'session.levelHigh': '接近上限',
  'session.levelMedium': '已用较多',
  'session.levelLow': '余量充足',
  'session.unknown': '未知',
  'session.baseOverhead': '常驻开销 ',
  'session.recentPrefix': '最近 ',
  'session.timesSuffix': ' 次',
  'session.refreshing': '刷新中',
  'plan.prefix': '套餐：',
  'thinking.prefix': '思考强度：',
  'badge.sub': '子',
  'badge.subTitle': '本次执行发起了子代理',

  // 最近调用空态
  'rows.empty': '还没有可统计的调用，先去 Antigravity IDE 里聊几句。',
  'rows.noHub': '尚未连接 agent hub。',
  'rows.subagentTitle': '本次执行发起了子代理（invoke_subagent / send_message）。子代理自身的 Token 不计入本会话的调用记录。',
  'rows.noCacheTokens': '无提示词 Token 数据',
  'rows.freshInput': ' / 新鲜输入 ',

  // 速度列悬停说明
  'speed.live': '生成中：按已耗时估算（与完成后的请求级口径一致）',
  'speed.shortSample': '输出 Token 少于 50，样本偏短',
  'speed.tooShort': '请求耗时不足 0.5 秒，不计速度',
  'speed.noEnd': '缺少步骤结束时间，无法计算',
  'speed.noOutput': '本次调用没有输出 Token',
  'speed.badTiming': '首字晚于请求总耗时，时间戳自相矛盾',
  'speed.canceled': '步骤未正常结束（',
  'speed.canceledSuffix': '），不计速度',
  'speed.requestLevel': '请求级：',
  'speed.streamRate': '吐字速率 ',
  'speed.streamSuffix': '（流式 ',

  // 命令反馈
  'cmd.refreshFailed': '刷新失败：',
  'cmd.refreshed': '已刷新，',

  // 统计页动态文案
  'stats.scanning': '正在统计历史会话 ',
  'stats.failed': '统计失败：',
  'stats.totalPrefix': '总计 ',
  'stats.inputPrefix': '输入 ',
  'stats.outputPrefix': '输出 ',
  'stats.thinkingPrefix': '其中思考 ',
  'stats.cachePrefix': '缓存读取 ',
  'stats.noCache': '无缓存数据',
  'stats.cacheHit': '缓存命中 ',
  'stats.callsSuffix': ' 次调用 · ',
  'stats.empty': '暂无数据',
  'stats.noData': '无数据',
  'stats.peak': '峰值 ',
  'stats.unknownModel': '(未知模型)',

  // 会话选择与复制
  'picker.auto': '跟随自动选择',
  'picker.title': '选择要跟随的会话（上下文占用按该会话计算）',
  'copy.noSession': '当前没有可复制的会话。',
  'copy.chipDone': '已复制会话引用，粘贴到输入框会变成芯片',
  'copy.plainDone': '已复制会话纯文本',

  // 诊断信息
  'diag.title': 'Antigravity Assistant（AGA）诊断信息',
  'diag.time': '时间：',
  'diag.hubReady': 'hub 就绪：',
  'diag.quotaRpc': '额度 RPC 耗时：',
  'diag.ctxRpc': '上下文 RPC 耗时：',
  'diag.quotaUpdated': '额度更新时间：',
  'diag.currentSession': '当前会话：',
  'diag.parenOpen': '（',
  'diag.parenClose': '）',
  'diag.runningCount': '运行中会话数：',
  'diag.callCount': '调用记录数：',
  'diag.error': '错误：',
  'diag.yes': '是',
  'diag.no': '否',
  'diag.neverRefreshed': '未刷新',
  'diag.none': '无',
  'diag.copied': '诊断信息已复制（已脱敏）',
});

/** 英文文案表 */
const EN = Object.freeze({
  // 状态栏
  'status.fiveHour': '5h',
  'status.weekly': 'wk',
  'status.context': 'Context',
  'status.waiting': 'Waiting for session',
  'status.openPanel': 'Click to open the AGA panel',
  'status.notConnected': 'Antigravity agent hub not connected yet. It connects automatically once you start a conversation.',
  'status.connFailed': '$(warning) AGA: connection failed',
  'group.fallback': 'Quota',

  // 时间单位：英文用紧凑后缀（5d 20h）
  'unit.day': 'd',
  'unit.hour': 'h',
  'unit.minute': 'm',
  'unit.lessThanMinute': '<1 min',

  // 状态栏悬停提示
  'tooltip.unknownAccount': 'Account info unavailable',
  'tooltip.remaining': ' remaining ',
  'tooltip.resetAfter': ' until reset)',
  'tooltip.updatedAt': 'Updated at ',
  'tooltip.notRefreshed': 'Not refreshed yet',
  'tooltip.session': 'Session: ',

  // 工具条与设置浮层
  'ui.settings.title': 'Quota groups',
  'ui.settings.btnTitle': 'Settings: choose which quota groups to show',
  'ui.settings.hint': 'All groups are selected by default. Groups not listed are not included in your current plan.',
  'ui.privacy.show': 'Show full email',
  'ui.privacy.hide': 'Hide account email',
  'ui.refresh.title': 'Refresh',

  // 标签页
  'ui.tab.overview': 'Overview',
  'ui.tab.stats': 'Stats',

  // 账号卡
  'ui.email.loggedOut': 'Not signed in',
  'ui.badge.active': 'Active',
  'ui.updated.waiting': 'Waiting for data…',

  // 当前会话卡
  'ui.card.session': 'Current session',
  'ui.btn.copy': 'Copy',
  'ui.btn.copyTitle': 'Copy session name, ID and local path',
  'ui.btn.switch': 'Switch',
  'ui.btn.refreshSession': 'Refresh',
  'ui.btn.refreshSessionTitle': 'Re-read the currently open session and refresh context',
  'ui.conv.label': 'Session:',
  'ui.ctx.label': 'Context',
  'ui.ctx.legend': 'Breakdown',

  // 最近调用
  'ui.card.recent': 'Recent calls',
  'ui.col.time': 'Time',
  'ui.col.model': 'Model',
  'ui.col.speed': 'Speed',
  'ui.col.speedTitle': 'Request throughput: output tokens / (TTFT + streaming), same metric as antigravity-usage-monitor',
  'ui.col.ttft': 'TTFT',
  'ui.col.cache': 'Cache',

  // 统计页
  'ui.window.today': 'Today',
  'ui.window.7d': '7 days',
  'ui.window.30d': '30 days',
  'ui.window.all': 'All',
  'ui.btn.rescan': 'Refresh',
  'ui.btn.rescanTitle': 'Re-scan historical sessions and update stats',
  'ui.stat.total': 'Total tokens (input + output)',
  'ui.stat.input': 'Input',
  'ui.stat.output': 'Output',
  'ui.stat.thinking': 'Thinking',
  'ui.stat.cacheRead': 'Cache read',
  'ui.stat.calls': 'Calls',
  'ui.card.last14': 'Last 14 days',
  'ui.card.byModel': 'By model',

  // 上下文构成分段名
  'seg.chatMessages': 'Chat messages',
  'seg.tools': 'Tools',
  'seg.skills': 'Skills',
  'seg.systemPrompt': 'System prompt',
  'seg.mcpTools': 'MCP tools',
  'seg.subagents': 'Subagents',
  'seg.plugins': 'Plugins',
  'seg.rules': 'Rules',

  // 额度状态
  'quota.hiddenAll': 'All quota groups are hidden',
  'quota.empty': 'No quota groups returned',
  'quota.connectFailed': 'Connection failed',
  'quota.waiting': 'Waiting for data…',
  'quota.updated': 'updated',
  // 「刚刚更新」与「Updated just now」语序相反，拆成前后缀拼接
  'quota.updatedPrefix': 'Updated ',
  'quota.updatedSuffix': '',
  'rel.justNow': 'just now',
  'rel.minutesAgo': ' min ago',
  'rel.hoursAgo': ' h ago',
  'rel.daysAgo': ' d ago',
  'plan.trial': 'Trial',
  'bucket.fiveHour': 'Five-hour limit',
  'bucket.weekly': 'Weekly limit',
  'bucket.weekShort': 'wk',
  'bucket.fiveHourShort': '5h',
  'settings.empty': 'No quota data yet. Refresh once to load it.',

  // 会话与上下文
  'session.none': 'No session to analyze',
  'session.runningPrefix': '(',
  'session.runningSuffix': ' sessions running)',
  'session.unnamed': '(Untitled session)',
  'session.fullId': 'Full session ID: ',
  'session.levelLabel': 'Context usage: ',
  'session.levelHigh': 'near limit',
  'session.levelMedium': 'partially used',
  'session.levelLow': 'ample remaining',
  'session.unknown': 'Unknown',
  'session.baseOverhead': 'Base overhead ',
  'session.recentPrefix': 'Last ',
  'session.timesSuffix': ' calls',
  'session.refreshing': 'Refreshing',
  'plan.prefix': 'Plan: ',
  'thinking.prefix': 'Thinking: ',
  'badge.sub': 'Sub',
  'badge.subTitle': 'This run invoked a subagent',

  // 最近调用空态
  'rows.empty': 'No calls yet — start a conversation in Antigravity IDE.',
  'rows.noHub': 'Agent hub not connected yet.',
  'rows.subagentTitle': 'This run invoked a subagent (invoke_subagent / send_message). Subagent tokens are not counted in this session.',
  'rows.noCacheTokens': 'No prompt token data',
  'rows.freshInput': ' / fresh input ',

  // 速度列悬停说明
  'speed.live': 'In progress: estimated from elapsed time',
  'speed.shortSample': 'Fewer than 50 output tokens; small sample',
  'speed.tooShort': 'Request finished in under 0.5s; speed not measured',
  'speed.noEnd': 'Missing step end time; cannot compute',
  'speed.noOutput': 'No output tokens in this call',
  'speed.badTiming': 'Time to first token exceeds total duration; timestamps conflict',
  'speed.canceled': 'Step did not finish normally (',
  'speed.canceledSuffix': '); speed not measured',
  'speed.requestLevel': 'Request: ',
  'speed.streamRate': 'Streaming rate ',
  'speed.streamSuffix': ' (streaming ',

  // 命令反馈
  'cmd.refreshFailed': 'Refresh failed: ',
  'cmd.refreshed': 'Refreshed · ',

  // 统计页动态文案
  'stats.scanning': 'Scanning sessions ',
  'stats.failed': 'Stats failed: ',
  'stats.totalPrefix': 'Total ',
  'stats.inputPrefix': 'Input ',
  'stats.outputPrefix': 'Output ',
  'stats.thinkingPrefix': 'Thinking ',
  'stats.cachePrefix': 'Cache read ',
  'stats.noCache': 'No cache data',
  'stats.cacheHit': 'cache hit ',
  'stats.callsSuffix': ' calls · ',
  'stats.empty': 'No data',
  'stats.noData': 'N/A',
  'stats.peak': 'Peak ',
  'stats.unknownModel': '(Unknown model)',

  // 会话选择与复制
  'picker.auto': 'Follow automatically',
  'picker.title': 'Select a session to follow (context usage is based on it)',
  'copy.noSession': 'No session available to copy.',
  'copy.chipDone': 'Session reference copied — paste it into the input to get a chip',
  'copy.plainDone': 'Session copied as plain text',

  // 诊断信息
  'diag.title': 'Antigravity Assistant (AGA) diagnostics',
  'diag.time': 'Time: ',
  'diag.hubReady': 'Hub ready: ',
  'diag.quotaRpc': 'Quota RPC: ',
  'diag.ctxRpc': 'Context RPC: ',
  'diag.quotaUpdated': 'Quota updated: ',
  'diag.currentSession': 'Current session: ',
  'diag.parenOpen': ' (',
  'diag.parenClose': ')',
  'diag.runningCount': 'Running sessions: ',
  'diag.callCount': 'Call records: ',
  'diag.error': 'Error: ',
  'diag.yes': 'Yes',
  'diag.no': 'No',
  'diag.neverRefreshed': 'Never refreshed',
  'diag.none': 'None',
  'diag.copied': 'Diagnostics copied (anonymized)',
});

/** 当前生效的文案表 */
let table = ZH_CN;
/** 当前语言标识 */
let locale = 'zh-cn';

/**
 * 设置界面语言。
 *
 * 仅当宿主明确给出非中文语言时才切到英文。取不到语言标识时保持中文，
 * 因为面板其余文案仍是中文，回落英文会出现中英混排。
 *
 * @param {string} value VS Code 的 `env.language`，如 `zh-cn` / `en` / `en-us`
 * @returns {void}
 */
export function setLocale(value) {
  const text = String(value || '').toLowerCase();
  const isZh = !text || text.startsWith('zh');
  locale = isZh ? 'zh-cn' : text;
  table = isZh ? ZH_CN : EN;
}

/**
 * 取当前语言标识。
 *
 * @returns {string} 语言标识，默认 `zh-cn`
 */
export function currentLocale() {
  return locale;
}

/**
 * 按 key 取当前语言的文案。
 *
 * @param {string} key 文案键
 * @returns {string} 文案；未知 key 原样返回
 */
export function t(key) {
  return table[key] ?? ZH_CN[key] ?? String(key);
}

/**
 * 取当前语言的完整文案表。
 *
 * 供 webview 内嵌脚本使用：前端拿不到 ESM 模块，需要在 HTML 里注入一份。
 *
 * @returns {Record<string, string>} 文案表
 */
export function messages() {
  return table;
}
