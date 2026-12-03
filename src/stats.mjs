/**
 * @fileoverview 历史 Token 用量统计。
 *
 * 数据来源（全部只读）：
 * - 会话 ID：扫描 `~/.gemini/antigravity{,-ide}/conversations/*.db` 的文件名（UUID）
 *   与修改时间——hub 的 `GetAllCascadeTrajectories` 只返回当前活跃会话，
 *   磁盘上的历史会话必须靠文件名枚举；
 * - 用量：`GetCascadeTrajectoryGeneratorMetadata`（每会话一次）；
 * - 时间：`GetCascadeTrajectory` 的 `steps[].metadata.createdAt`
 *   （`chatStartMetadata.createdAt` 实测缺失率 100%，不能用于按天聚合）。
 *
 * 设计要点：
 * - 只聚合数字（输入 / 缓存 / 输出 / 思考 / 次数），不保留任何对话内容或步骤明细；
 * - 按会话缓存聚合结果，键为「会话 ID + db 修改时间」，未变化直接复用；
 * - 并发受限，避免与 IDE 自身的 hub 调用抢占。
 */

import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { callRpc } from './hub.mjs';
import { fetchGeneratorMeta, fetchStepTimes } from './context.mjs';

/** 缓存结构版本，字段变化时递增以让旧缓存失效 */
export const STATS_CACHE_VERSION = 2;
/** 扫描历史会话时的并发上限（与 IDE 共用 hub，不宜过高） */
export const SCAN_CONCURRENCY = 4;
/** 单个会话的 RPC 超时（毫秒） */
const SESSION_TIMEOUT_MS = 20000;

/** 数据根目录（新版在前，同名会话以新版为准） */
const DATA_ROOTS = [
  join(homedir(), '.gemini', 'antigravity', 'conversations'),
  join(homedir(), '.gemini', 'antigravity-ide', 'conversations'),
];

/**
 * 枚举磁盘上的全部会话库。
 *
 * @returns {Array<{ id: string, mtimeMs: number }>} 按修改时间倒序的会话列表
 */
export function listSessions() {
  const seen = new Map();
  for (const dir of DATA_ROOTS) {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue; // 目录不存在（例如只装了新版）
    }
    for (const name of names) {
      if (!name.endsWith('.db')) continue;
      const id = name.slice(0, -3);
      if (seen.has(id)) continue; // 新版已收录，跳过旧版同名文件
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(join(dir, name)).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      seen.set(id, { id, mtimeMs });
    }
  }
  return [...seen.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * 把时间戳格式化为本地自然日键（YYYY-MM-DD）。
 *
 * @param {number} ms 时间戳
 * @returns {string} 日期键
 */
export function dayKeyOf(ms) {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * 创建一个空的用量桶。
 *
 * @returns {{ input: number, cache: number, output: number, thinking: number, calls: number }} 空桶
 */
function emptyBucket() {
  return { input: 0, cache: 0, output: 0, thinking: 0, calls: 0 };
}

/**
 * 把一条调用记录累加进桶。
 *
 * @param {object} bucket 目标桶
 * @param {object} entry 归一化记录
 * @returns {void}
 */
function addEntry(bucket, entry) {
  bucket.input += entry.inputTokens || 0;
  bucket.cache += entry.cacheReadTokens || 0;
  bucket.output += entry.outputTokens || 0;
  bucket.thinking += entry.thinkingTokens || 0;
  bucket.calls += 1;
}

/**
 * 采集单个会话的用量聚合。
 *
 * 时间关联方式与「最近调用」列表一致：`stepIndices[0]` → `steps[i].metadata.createdAt`。
 * 步骤拉取失败时退化为「会话最后修改时间」，
 * 保证数据仍计入总量，只是日期可能归到最近一天。
 *
 * @param {string} cascadeId 会话 ID
 * @param {number} mtimeMs db 文件修改时间（兜底时间）
 * @returns {Promise<{ days: Record<string, object>, models: Record<string, object>, calls: number, fallbackDays: number }>}
 *   按天与按模型的聚合；`fallbackDays` 表示有多少条记录只能用文件时间兜底
 */
export async function collectSession(cascadeId, mtimeMs) {
  const entries = await fetchGeneratorMeta(cascadeId, SESSION_TIMEOUT_MS);

  /** @type {Map<number, number>} 步骤索引 → 开始时间 */
  let times = new Map();
  /** @type {Map<number, object>} 步骤索引 → 计时与状态 */
  let stepMeta = new Map();
  let stepFailed = false;
  try {
    const stepInfo = await fetchStepTimes(cascadeId, SESSION_TIMEOUT_MS);
    times = stepInfo.times;
    stepMeta = stepInfo.meta;
  } catch {
    stepFailed = true;
  }

  /** @type {Record<string, object>} 天 → 用量桶 */
  const days = {};
  /** @type {Record<string, Record<string, object>>} 模型 → 天 → 用量桶 */
  const models = {};
  let fallbackDays = 0;

  for (const entry of entries) {
    const timeMs =
      times.get(entry.stepIndex) ||
      stepMeta.get(entry.stepIndex)?.startMs ||
      entry.createdAtMs ||
      0;
    const effectiveMs = timeMs > 0 ? timeMs : mtimeMs;
    if (!(timeMs > 0)) fallbackDays += 1;
    if (!(effectiveMs > 0)) continue;

    const day = dayKeyOf(effectiveMs);
    if (!days[day]) days[day] = emptyBucket();
    addEntry(days[day], entry);

    const model = entry.model || '(未知模型)';
    if (!models[model]) models[model] = {};
    if (!models[model][day]) models[model][day] = emptyBucket();
    addEntry(models[model][day], entry);
  }

  return { days, models, calls: entries.length, fallbackDays, stepFailed };
}

/**
 * 以固定并发把任务跑完。
 *
 * @param {Array<any>} items 任务参数列表
 * @param {number} limit 并发上限
 * @param {(item: any) => Promise<any>} worker 任务函数
 * @returns {Promise<Array<any>>} 与输入同序的结果
 */
async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = new Array(Math.min(limit, items.length)).fill(null).map(async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index]);
      } catch (err) {
        results[index] = { error: String(err && err.message ? err.message : err) };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 全量采集历史用量（带缓存与增量）。
 *
 * @param {object} [options] 选项
 * @param {Record<string, { mtimeMs: number, data: object }>} [options.cache] 上次的缓存（键为会话 ID）
 * @param {number} [options.sinceMs=0] 只扫描修改时间晚于此值的会话；0 表示全部
 * @param {(done: number, total: number) => void} [options.onProgress] 进度回调
 * @param {number} [options.concurrency=SCAN_CONCURRENCY] 并发上限
 * @returns {Promise<{ sessions: Record<string, { mtimeMs: number, data: object }>, scanned: number, reused: number, failed: number, total: number }>}
 *   新的缓存、本次实际扫描数、复用数、失败数与会话总数
 */
export async function collectAll(options = {}) {
  const {
    cache = {},
    sinceMs = 0,
    onProgress = null,
    concurrency = SCAN_CONCURRENCY,
  } = options;

  const all = listSessions();
  const targets = sinceMs > 0 ? all.filter((s) => s.mtimeMs >= sinceMs) : all;
  const nextCache = {};
  const pending = [];
  let reused = 0;

  for (const session of targets) {
    const cached = cache[session.id];
    if (cached && cached.mtimeMs === session.mtimeMs && cached.data) {
      nextCache[session.id] = cached;
      reused += 1;
    } else {
      pending.push(session);
    }
  }

  let done = 0;
  const failedIds = new Set();
  await runWithConcurrency(pending, concurrency, async (session) => {
    try {
      const data = await collectSession(session.id, session.mtimeMs);
      nextCache[session.id] = { mtimeMs: session.mtimeMs, data };
    } catch {
      failedIds.add(session.id);
    }
    done += 1;
    if (onProgress) onProgress(done, pending.length);
  });

  return {
    sessions: nextCache,
    scanned: pending.length,
    reused,
    failed: failedIds.size,
    total: targets.length,
  };
}

/**
 * 在缓存之上按时间窗汇总。
 *
 * 除窗口内的 `totals` / `daily` / `models` 外，还给出与窗口无关的
 * `recent`（最近 14 天逐日用量）——「今天」这类单日窗口下，
 * 只有一天的柱状图没有意义，图表固定用最近 14 天展示趋势。
 *
 * @param {Record<string, { mtimeMs: number, data: object }>} sessions 会话缓存
 * @param {{ fromMs: number, toMs: number }} range 统计区间（含首尾）
 * @returns {{ totals: object, daily: Array<object>, models: Array<object>, recent: Array<object> }} 汇总结果
 */
export function summarize(sessions, range) {
  const totals = emptyBucket();
  const byDay = new Map();
  const byModel = new Map();
  const fromDay = dayKeyOf(range.fromMs);
  const toDay = dayKeyOf(range.toMs);

  for (const item of Object.values(sessions)) {
    const data = item?.data;
    if (!data) continue;
    for (const [day, bucket] of Object.entries(data.days || {})) {
      const target = byDay.get(day) || emptyBucket();
      mergeBucket(target, bucket);
      byDay.set(day, target);

      if (day >= fromDay && day <= toDay) {
        mergeBucket(totals, bucket);
      }
    }
    // 模型维度同样按天过滤（models[model][day]），避免跨窗口重复计数
    for (const [model, dayMap] of Object.entries(data.models || {})) {
      for (const [day, bucket] of Object.entries(dayMap || {})) {
        if (day < fromDay || day > toDay) continue;
        const target = byModel.get(model) || emptyBucket();
        mergeBucket(target, bucket);
        byModel.set(model, target);
      }
    }
  }

  const sortedDays = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const recentFrom = dayKeyOf(Date.now() - 13 * 86400000);

  // 最近 14 天的「天 → 模型」分解，供堆叠柱状图使用
  const recentDayModels = new Map();
  for (const item of Object.values(sessions)) {
    const data = item?.data;
    if (!data) continue;
    for (const [model, dayMap] of Object.entries(data.models || {})) {
      for (const [day, bucket] of Object.entries(dayMap || {})) {
        if (day < recentFrom) continue;
        if (!recentDayModels.has(day)) recentDayModels.set(day, {});
        const dayModels = recentDayModels.get(day);
        if (!dayModels[model]) dayModels[model] = emptyBucket();
        mergeBucket(dayModels[model], bucket);
      }
    }
  }

  return {
    totals,
    daily: sortedDays
      .filter(([day]) => day >= fromDay && day <= toDay)
      .map(([day, bucket]) => ({ day, ...bucket })),
    models: [...byModel.entries()]
      .map(([model, bucket]) => ({ model, ...bucket }))
      .sort((a, b) => b.output - a.output),
    recent: sortedDays
      .filter(([day]) => day >= recentFrom)
      .map(([day, bucket]) => ({
        day,
        ...bucket,
        models: recentDayModels.get(day) || {},
      })),
  };
}

/**
 * 把源桶累加进目标桶。
 *
 * @param {object} target 目标桶
 * @param {object} source 源桶
 * @returns {void}
 */
function mergeBucket(target, source) {
  target.input += source.input || 0;
  target.cache += source.cache || 0;
  target.output += source.output || 0;
  target.thinking += source.thinking || 0;
  target.calls += source.calls || 0;
}

/**
 * 计算时间窗的起止时间戳。
 *
 * @param {'today'|'7d'|'30d'|'all'} window 时间窗
 * @param {number} [nowMs=Date.now()] 当前时间
 * @returns {{ fromMs: number, toMs: number }} 区间
 */
export function windowRange(window, nowMs = Date.now()) {
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const todayStart = startOfToday.getTime();
  if (window === 'today') return { fromMs: todayStart, toMs: nowMs };
  if (window === '7d') return { fromMs: todayStart - 6 * 86400000, toMs: nowMs };
  if (window === '30d') return { fromMs: todayStart - 29 * 86400000, toMs: nowMs };
  return { fromMs: 0, toMs: nowMs };
}
