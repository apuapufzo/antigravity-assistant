/**
 * @fileoverview 上下文占用与调用速度采集。
 *
 * 数据来源（只读 RPC）：
 * - `GetCascadeTrajectoryGeneratorMetadata`：逐次调用的模型、Token、TTFT、流式时长，
 *   以及 `contextWindowMetadata`（上下文占用与构成明细）；
 * - `GetCascadeTrajectory`：步骤时间戳（用于列表的「时间」列）；
 * - `GetTokenBase`：常驻上下文开销（Rules / Skills / MCP Tools）。
 *
 * 注意：`GetCascadeTrajectorySteps` 对包含 MCP 工具的会话会返回 proto 解析错误，
 * 本模块**不使用**该接口。
 */

import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { callRpc } from './hub.mjs';

/** 速度样本的最小请求总耗时（秒），低于此值计时粒度噪声过大 */
export const MIN_SPEED_DURATION_SECONDS = 0.5;
/** 短样本阈值：输出 Token 少于此值时速度照常显示，但标注样本偏短 */
export const MIN_MEAN_OUTPUT_TOKENS = 50;
/** 吐字速率（流式窗口内）的最小窗口时长（秒），仅用于悬停说明 */
export const MIN_STREAMING_SECONDS = 0.5;

/** 明确不计入速度的终止状态（未正常完成，耗时与 Token 都不完整） */
const EXCLUDED_STATUSES = new Set([
  'CORTEX_STEP_STATUS_CANCELED',
  'CORTEX_STEP_STATUS_ERROR',
  'CORTEX_STEP_STATUS_INTERRUPTED',
]);

/**
 * 解析形如 `"9.488462334s"` 的时长字段。
 *
 * @param {*} value 原始值（字符串或数字）
 * @returns {number|null} 秒数，无法解析时返回 null
 */
export function parseDuration(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const matched = /^(-?\d+(?:\.\d+)?)s?$/.exec(value.trim());
  if (!matched) return null;
  const num = Number(matched[1]);
  return Number.isFinite(num) ? num : null;
}

/**
 * 把 `timeBreakdown.groups` 归一化为顶层分组（用于分段条）。
 *
 * @param {object} contextWindow `contextWindowMetadata` 对象
 * @returns {{ total: number, groups: Array<{ name: string, numTokens: number }> }} 构成明细
 */
function normalizeBreakdown(contextWindow) {
  const breakdown = contextWindow?.tokenBreakdown;
  const groups = Array.isArray(breakdown?.groups) ? breakdown.groups : [];
  const normalized = groups
    .map((group) => ({
      name: String(group?.name || '未分类'),
      numTokens: Number(group?.numTokens) || 0,
    }))
    .filter((group) => group.numTokens > 0)
    .sort((a, b) => b.numTokens - a.numTokens);
  const total =
    Number(breakdown?.totalTokens) ||
    normalized.reduce((sum, group) => sum + group.numTokens, 0);
  return { total, groups: normalized };
}

/**
 * 从模型展示名或内部模型名推断思考强度。
 *
 * 实测：`chatModel.modelDisplayName` 形如 `Gemini 4 Hydrogen (High)`，
 * 括号内即思考强度；少数条目只有 `plannerConfig.modelName`（如 `gemini-4-hydrogen-medium`），
 * 后缀同样能标识。两者都没有时返回空串，界面不显示强度标记。
 *
 * 界面直接展示接口原值（`low` / `medium` / `high`），不做中文翻译。
 *
 * @param {string} modelDisplay 展示名
 * @param {string} plannerModelName 内部模型名
 * @returns {{ key: string, label: string }} 强度键与展示文本（均为小写英文原值）
 */
function detectThinking(modelDisplay, plannerModelName) {
  const bracket = /\(([^)]+)\)\s*$/.exec(String(modelDisplay || ''));
  let raw = bracket ? bracket[1] : '';
  if (!raw) {
    const match = /-(minimal|low|medium|high|maximum)$/i.exec(String(plannerModelName || ''));
    raw = match ? match[1] : '';
  }
  const key = raw.trim().toLowerCase().replace(/\s+/g, '-');
  if (!key) return { key: '', label: '' };
  return { key, label: key };
}

/**
 * 把单条 generatorMetadata 归一化为调用记录。
 *
 * @param {object} entry 原始条目
 * @returns {object} 归一化记录
 */
function normalizeEntry(entry) {
  const chat = entry?.chatModel || {};
  const usage = chat.usage || {};
  const contextWindow = chat.chatStartMetadata?.contextWindowMetadata || {};
  const stepIndices = Array.isArray(entry?.stepIndices) ? entry.stepIndices : [];
  const outputTokens = Number(usage.outputTokens) || 0;
  const streamingSec = parseDuration(chat.streamingDuration);
  const ttftSec = parseDuration(chat.timeToFirstToken);
  const contextUsed = Number(contextWindow.estimatedTokensUsed) || 0;
  const contextMax = Number(contextWindow.maxContextTokens) || 0;
  const thinking = detectThinking(chat.modelDisplayName, entry?.plannerConfig?.modelName);

  return {
    stepIndex: stepIndices.length ? Number(stepIndices[0]) : -1,
    stepIndices,
    model: String(chat.responseModel || chat.model || ''),
    modelDisplay: String(chat.modelDisplayName || ''),
    thinkingKey: thinking.key,
    thinkingLabel: thinking.label,
    inputTokens: Number(usage.inputTokens) || 0,
    cacheReadTokens: Number(usage.cacheReadTokens) || 0,
    outputTokens,
    // 输出总量的细分：思考 Token 与正文 Token（两者之和通常等于 outputTokens）
    thinkingTokens: Number(usage.thinkingOutputTokens) || 0,
    responseTokens: Number(usage.responseOutputTokens) || 0,
    ttftSec,
    streamingSec,
    contextUsed,
    contextMax,
    breakdown: normalizeBreakdown(contextWindow),
    createdAtMs: chat.chatStartMetadata?.createdAt
      ? Date.parse(chat.chatStartMetadata.createdAt) || 0
      : 0,
  };
}

/**
 * 拉取指定会话的逐次调用元数据。
 *
 * @param {string} cascadeId 会话 ID
 * @param {number} [timeoutMs=8000] 超时（毫秒）
 * @returns {Promise<Array<object>>} 按步骤序号升序排列的归一化记录
 */
export async function fetchGeneratorMeta(cascadeId, timeoutMs = 8000) {
  const raw = await callRpc('GetCascadeTrajectoryGeneratorMetadata', { cascadeId }, timeoutMs);
  const list = Array.isArray(raw?.generatorMetadata) ? raw.generatorMetadata : [];
  return list.map(normalizeEntry).sort((a, b) => a.stepIndex - b.stepIndex);
}

/**
 * 拉取指定会话的步骤时间与状态。
 *
 * `chatStartMetadata.createdAt` 在多数会话中缺失（实测缺失率 100%），
 * 因此时间列与速度都依赖步骤的 `metadata`：
 * - `createdAt` → 请求开始时间；
 * - `finishedGeneratingAt`（轨迹被清理时缺失，回落到 `completedAt`）→ 请求结束时间；
 * - `status` → 过滤被取消 / 报错 / 中断的步骤。
 *
 * @param {string} cascadeId 会话 ID
 * @param {number} [timeoutMs=15000] 超时（毫秒）
 * @returns {{ times: Map<number, number>, meta: Map<number, { startMs: number, endMs: number, status: string }>, totalSteps: number }}
 *   索引到时间戳的映射、索引到步骤计时的映射、步骤总数
 */
export async function fetchStepTimes(cascadeId, timeoutMs = 15000) {
  const raw = await callRpc('GetCascadeTrajectory', { cascadeId }, timeoutMs);
  const steps = Array.isArray(raw?.trajectory?.steps) ? raw.trajectory.steps : [];
  const times = new Map();
  const meta = new Map();
  steps.forEach((step, index) => {
    const metadata = step?.metadata || {};
    const startMs = Date.parse(metadata.createdAt || '') || 0;
    // CLEARED 是「轨迹被清理」而非「生成未完成」，仍需原始生成结束时间
    const endMs = Date.parse(metadata.finishedGeneratingAt || metadata.completedAt || '') || 0;
    if (startMs > 0) times.set(index, startMs);
    meta.set(index, {
      startMs,
      endMs,
      status: String(step?.status || ''),
      // 子代理判断依据：`CORTEX_STEP_TYPE_INVOKE_SUBAGENT` 或 `send_message` 工具调用
      type: String(step?.type || ''),
      tool: String(metadata.toolCall?.name || ''),
      executionId: String(metadata.executionId || ''),
    });
  });
  return { times, meta, totalSteps: Number(raw?.numTotalSteps) || steps.length };
}

/**
 * 拉取常驻上下文开销（Rules / Skills / MCP Tools）。
 *
 * @param {number} [timeoutMs=6000] 超时（毫秒）
 * @returns {Promise<{ total: number, groups: Array<{ name: string, numTokens: number }> }>} 常驻开销
 */
export async function fetchTokenBase(timeoutMs = 6000) {
  const raw = await callRpc('GetTokenBase', {}, timeoutMs);
  const groups = Array.isArray(raw?.customizationTokenBase?.groups)
    ? raw.customizationTokenBase.groups
    : [];
  const normalized = groups
    .map((group) => ({
      name: String(group?.name || '未分类'),
      numTokens: Number(group?.numTokens) || 0,
    }))
    .filter((group) => group.numTokens > 0);
  return {
    total: normalized.reduce((sum, group) => sum + group.numTokens, 0),
    groups: normalized,
  };
}

/**
 * 从记录数组构建面板所需的上下文快照。
 *
 * 取最后一个「上下文用量 > 0」的条目作为当前占用。
 *
 * @param {Array<object>} entries 归一化记录（升序）
 * @returns {{ used: number, max: number, percent: number, breakdown: object }|null} 上下文快照
 */
export function buildContext(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i];
    if (item.contextUsed > 0 && item.contextMax > 0) {
      return {
        used: item.contextUsed,
        max: item.contextMax,
        percent: item.contextUsed / item.contextMax,
        breakdown: item.breakdown,
      };
    }
  }
  return null;
}

/**
 * 本机可能存在的 app 数据目录名。
 *
 * 新版客户端（`agy --hub --app_data_dir=antigravity`）写在 `antigravity/`，
 * 旧版写在 `antigravity-ide/`，两者可能同时存在且各自保留历史会话。
 */
const APP_DATA_DIR_NAMES = ['antigravity', 'antigravity-ide'];

/**
 * 列出本机存在的 app 数据根目录，按「会话目录最近写入时间」降序排列。
 *
 * 排序只用于让当前活跃的根目录优先命中，不影响能否找到会话：
 * 所有存在的根目录都会被遍历。
 *
 * @returns {string[]} 数据根目录绝对路径
 */
function resolveAppDataRoots() {
  const roots = [];
  for (const name of APP_DATA_DIR_NAMES) {
    const dir = join(homedir(), '.gemini', name);
    if (!existsSync(dir)) continue;
    let weight = 0;
    try {
      weight = statSync(join(dir, 'conversations')).mtimeMs || 0;
    } catch {
      // 缺少 conversations 子目录时按最旧处理，不影响后续遍历
      weight = 0;
    }
    roots.push({ dir, weight });
  }
  roots.sort((a, b) => b.weight - a.weight);
  return roots.map((item) => item.dir);
}

/**
 * 解析会话在本机的索引路径。
 *
 * 同一会话在磁盘上有三处可能的产物：
 * - `brain/<id>/`：该会话的附件与生成物目录；
 * - `conversations/<id>.db`：会话轨迹数据库文件；
 * - `conversations/<id>.pb`：仅以 protobuf 快照留存的老会话。
 *
 * 按「目录优先」语义逐个根目录查找，任一命中即返回。
 *
 * @param {string} cascadeId 会话 ID
 * @returns {string} 绝对路径，全部未命中时返回空串
 */
export function resolveConversationPath(cascadeId) {
  const id = String(cascadeId || '').trim();
  if (!id) return '';
  for (const root of resolveAppDataRoots()) {
    const brainDir = join(root, 'brain', id);
    if (existsSync(brainDir)) return brainDir;
    const dbFile = join(root, 'conversations', `${id}.db`);
    if (existsSync(dbFile)) return dbFile;
    const pbFile = join(root, 'conversations', `${id}.pb`);
    if (existsSync(pbFile)) return pbFile;
  }
  return '';
}

/**
 * 计算单次调用的请求级吞吐（TPS）。
 *
 * 口径与 `antigravity-usage-monitor` 对齐：
 * `outputTokens / (finishedGeneratingAt - metadata.createdAt)`，即实测
 * `总耗时 = 首字 + 流式时长`，包含首字等待，反映用户真实感知的输出速率。
 *
 * 排除规则：
 * - 缺结束时间（步骤仍在生成）→ `no_total_duration`；
 * - `CANCELED / ERROR / INTERRUPTED` → 状态名作为原因，不计速度；
 * - 总耗时 < 0.5s → `timing_too_short`；
 * - 无输出 Token → `no_output_tokens`；
 * - 首字晚于总耗时（时间戳自相矛盾）→ `inconsistent_timing`；
 * - 输出 < 50 Token：**照常给值**，仅标记 `short_sample`（与参考插件一致）。
 *
 * @param {object} entry 归一化记录
 * @param {{ startMs?: number, endMs?: number, status?: string }|null} stepMeta 步骤计时与状态
 * @returns {{ speed: number|null, reason: string|null }} 请求级吞吐与原因
 */
export function computeSpeed(entry, stepMeta) {
  const output = Number(entry?.outputTokens) || 0;
  const startMs = Number(stepMeta?.startMs) || 0;
  const endMs = Number(stepMeta?.endMs) || 0;
  const status = String(stepMeta?.status || '');
  const totalSec = startMs > 0 && endMs > startMs ? (endMs - startMs) / 1000 : 0;

  if (!(totalSec > 0)) return { speed: null, reason: 'no_total_duration' };
  if (EXCLUDED_STATUSES.has(status)) {
    return { speed: null, reason: 'status_' + status.replace('CORTEX_STEP_STATUS_', '').toLowerCase() };
  }
  if (totalSec < MIN_SPEED_DURATION_SECONDS) return { speed: null, reason: 'timing_too_short' };
  if (!(output > 0)) return { speed: null, reason: 'no_output_tokens' };
  if (entry.ttftSec > totalSec + 0.01) return { speed: null, reason: 'inconsistent_timing' };

  return {
    speed: output / totalSec,
    reason: output < MIN_MEAN_OUTPUT_TOKENS ? 'short_sample' : null,
  };
}

/**
 * 构建面板的「最近调用」行数据。
 *
 * @param {Array<object>} entries 归一化记录（升序）
 * @param {{ times?: Map<number, number>, meta?: Map<number, object> }|Map<number, number>} stepInfo
 *   步骤计时信息；为兼容旧调用，也接受「索引 → 时间戳」的 Map（此时速度列不可用）
 * @param {{ limit?: number, nowMs?: number }} [options] 条数上限与当前时间
 * @returns {Array<object>} 倒序排列的行数据
 */
export function buildRows(entries, stepInfo, options = {}) {
  const { limit = 50, nowMs = Date.now() } = options;
  const liveWindowMs = 5 * 60 * 1000;
  const legacyMap = stepInfo instanceof Map;
  const times = legacyMap ? stepInfo : (stepInfo?.times instanceof Map ? stepInfo.times : new Map());
  const meta = legacyMap || !(stepInfo?.meta instanceof Map) ? new Map() : stepInfo.meta;
  // 发起过子代理的执行器：这些 executionId 下的调用行标注「含子代理」
  const subagentExecs = new Set();
  for (const stepMeta of meta.values()) {
    if (
      stepMeta?.type === 'CORTEX_STEP_TYPE_INVOKE_SUBAGENT' ||
      stepMeta?.tool === 'invoke_subagent' ||
      stepMeta?.tool === 'send_message'
    ) {
      if (stepMeta.executionId) subagentExecs.add(stepMeta.executionId);
    }
  }
  const rows = [];

  for (const entry of entries) {
    const stepMeta = meta.get(entry.stepIndex) || null;
    const timeMs = times.get(entry.stepIndex) || stepMeta?.startMs || entry.createdAtMs || 0;
    const { speed, reason } = computeSpeed(entry, stepMeta);

    // 生成中：结束时间尚未写入，按同一「请求总耗时」口径外推，完成后不会跳变
    const inProgress = !(stepMeta?.endMs > stepMeta.startMs);
    const isLive =
      inProgress &&
      entry.outputTokens > 0 &&
      timeMs > 0 &&
      nowMs - timeMs < liveWindowMs;

    let liveSpeed = null;
    if (isLive) {
      const elapsedSec = (nowMs - timeMs) / 1000;
      if (elapsedSec >= MIN_SPEED_DURATION_SECONDS) liveSpeed = entry.outputTokens / elapsedSec;
    }

    // 吐字速率：流式窗口（首字之后）内的 Token 速率，仅用于悬停说明
    const streamSpeed =
      entry.streamingSec >= MIN_STREAMING_SECONDS && entry.outputTokens > 0
        ? entry.outputTokens / entry.streamingSec
        : null;

    rows.push({
      stepIndex: entry.stepIndex,
      timeMs,
      model: entry.model,
      modelDisplay: entry.modelDisplay,
      thinkingLabel: entry.thinkingLabel,
      speed: speed === null ? liveSpeed : speed,
      speedReason: speed === null ? (isLive ? 'live_estimate' : reason) : reason,
      streamSpeed,
      totalSec: stepMeta && stepMeta.endMs > stepMeta.startMs
        ? (stepMeta.endMs - stepMeta.startMs) / 1000
        : null,
      status: stepMeta?.status || '',
      // 该次调用所属执行器是否发起过子代理（子代理自身的调用不在本会话的元数据里，
      // 只能用「本次执行发起过子代理」作为可得的近似信号）
      hasSubagent: Boolean(stepMeta?.executionId && subagentExecs.has(stepMeta.executionId)),
      ttftSec: entry.ttftSec,
      outputTokens: entry.outputTokens,
      streamingSec: entry.streamingSec,
      inputTokens: entry.inputTokens,
      cacheReadTokens: entry.cacheReadTokens,
      // 缓存命中率 = 缓存读取 / (新鲜输入 + 缓存读取)，无提示词 Token 时为 null
      cacheRatio:
        entry.inputTokens + entry.cacheReadTokens > 0
          ? entry.cacheReadTokens / (entry.inputTokens + entry.cacheReadTokens)
          : null,
      isLive,
    });
  }

  rows.sort((a, b) => b.timeMs - a.timeMs || b.stepIndex - a.stepIndex);
  return limit > 0 ? rows.slice(0, limit) : rows;
}
