/**
 * @fileoverview 会话选取：决定「上下文占用」跟随哪个会话。
 *
 * 背景：权威信号 `uss-activeCascadeIds` 依赖 proposed API `antigravityUnifiedStateSync`，
 * 扩展宿主有硬门禁（`extensionEnabledApiProposals` 白名单不含第三方扩展），
 * 第三方插件无法使用。故只能按规则推断，并提供手动锁定作为兜底。
 *
 * 推断优先级（从高到低）：
 * 1. 本工作区 · 运行中 · 最近提问
 * 2. 其它工作区 · 运行中 · 最近提问
 * 3. 本工作区 · 空闲 · 最近提问
 * 4. 全局 · 最近提问
 */

/** 运行中状态标记 */
const RUNNING_STATUS = 'CASCADE_RUN_STATUS_RUNNING';

/**
 * 判断某会话是否归当前工作区所有。
 *
 * @param {object} summary 轨迹摘要
 * @param {string} workspaceUri 当前 VS Code 工作区 URI（形如 `file:///...`）
 * @returns {boolean} 是否匹配
 */
function belongsToWorkspace(summary, workspaceUri) {
  if (!workspaceUri) return false;
  const list = Array.isArray(summary?.workspaces) ? summary.workspaces : [];
  return list.some((item) => {
    const uri = item?.workspaceFolderAbsoluteUri || item?.repository?.workspaceUri;
    if (!uri) return false;
    // 只比较路径部分，忽略 scheme 与尾部斜杠差异
    return decodeURIComponent(String(uri)).replace(/\/+$/, '') ===
      decodeURIComponent(String(workspaceUri)).replace(/\/+$/, '');
  });
}

/**
 * 从轨迹摘要中选取要跟随的会话。
 *
 * @param {Array<object>} summaries 已归一化的轨迹摘要数组
 * @param {string} workspaceUri 当前工作区 URI
 * @param {string} [pinnedId=''] 手动锁定的会话 ID，非空且存在时直接返回
 * @returns {{ conversation: object|null, source: 'pinned'|'running-local'|'running-global'|'idle-local'|'idle-global'|'none', runningCount: number }} 选取结果
 */
export function pickConversation(summaries, workspaceUri, pinnedId = '') {
  const list = Array.isArray(summaries) ? summaries : [];
  const runningCount = list.filter((item) => String(item?.status || '') === RUNNING_STATUS).length;
  if (!list.length) return { conversation: null, source: 'none', runningCount: 0 };

  if (pinnedId) {
    const pinned = list.find((item) => item.id === pinnedId);
    if (pinned) return { conversation: pinned, source: 'pinned', runningCount };
  }

  const decorated = list.map((item) => ({
    item,
    running: String(item?.status || '') === RUNNING_STATUS,
    local: belongsToWorkspace(item, workspaceUri),
  }));

  /** 同一优先级内按最近提问时间倒序（缺失时退回最近修改时间） */
  const byRecency = (a, b) =>
    (b.item.lastInputMs || b.item.lastModifiedMs || 0) -
    (a.item.lastInputMs || a.item.lastModifiedMs || 0);

  const tiers = [
    { name: 'running-local', predicate: (x) => x.running && x.local },
    { name: 'running-global', predicate: (x) => x.running },
    { name: 'idle-local', predicate: (x) => x.local },
    { name: 'idle-global', predicate: () => true },
  ];

  for (const tier of tiers) {
    const matched = decorated.filter(tier.predicate);
    if (!matched.length) continue;
    matched.sort(byRecency);
    return { conversation: matched[0].item, source: tier.name, runningCount };
  }

  return { conversation: null, source: 'none', runningCount };
}

/**
 * 把 `GetAllCascadeTrajectories` 的原始映射归一化为数组。
 *
 * @param {object} raw RPC 原始响应
 * @returns {Array<{ id: string, title: string, status: string, lastInputMs: number, lastModifiedMs: number, workspaces: object[] }>} 摘要数组
 */
export function normalizeSummaries(raw) {
  const map = raw?.trajectorySummaries;
  if (!map || typeof map !== 'object') return [];
  const list = [];
  for (const [id, value] of Object.entries(map)) {
    if (!value || typeof value !== 'object') continue;
    list.push({
      id,
      title: String(value.summary || '(未命名会话)'),
      status: String(value.status || ''),
      stepCount: Number(value.stepCount) || 0,
      lastInputMs: value.lastUserInputTime ? Date.parse(value.lastUserInputTime) || 0 : 0,
      lastModifiedMs: value.lastModifiedTime ? Date.parse(value.lastModifiedTime) || 0 : 0,
      workspaces: Array.isArray(value.workspaces) ? value.workspaces : [],
    });
  }
  return list;
}
