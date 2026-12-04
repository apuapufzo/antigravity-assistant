/**
 * @fileoverview 展示层格式化：阈值分档、颜色、倒计时、状态栏文案与中文额度描述。
 *
 * 阈值与官方 View Usage 面板保持一致（源码 `jetskiAgent/main.js`）：
 * 剩余 < 10% 红、< 25% 黄、其余绿。
 *
 * 状态栏文案已接入 i18n（阶段 1），其余文案仍为中文。
 */

import { t } from './i18n.mjs';

/** 红色阈值：剩余低于此值判红 */
export const THRESHOLD_RED = 0.1;
/** 黄色阈值：剩余低于此值判黄 */
export const THRESHOLD_YELLOW = 0.25;

/** 缓存命中率良好阈值：达到即判绿 */
export const THRESHOLD_CACHE_GREEN = 0.95;
/** 缓存命中率及格阈值：低于此值判红 */
export const THRESHOLD_CACHE_YELLOW = 0.7;

/** 各档位对应的圆点字符（状态栏文本不支持富文本着色，只能用字符表达） */
const DOTS = { red: '🔴', yellow: '🟡', green: '🟢', gray: '⚪' };
/** 各档位对应的色值（webview 使用） */
const COLORS = { red: '#f85149', yellow: '#d29922', green: '#3fb950', gray: '#8b949e' };

/**
 * 按剩余比例判定档位。
 *
 * @param {number|null|undefined} fraction 剩余比例（0~1）
 * @returns {'red'|'yellow'|'green'|'gray'} 档位
 */
export function levelOf(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return 'gray';
  if (fraction < THRESHOLD_RED) return 'red';
  if (fraction < THRESHOLD_YELLOW) return 'yellow';
  return 'green';
}

/**
 * 取档位对应的状态栏圆点字符。
 *
 * @param {string} level 档位
 * @returns {string} 圆点字符
 */
export function dotOf(level) {
  return DOTS[level] || DOTS.gray;
}

/**
 * 按「上下文已用比例」取档位。
 *
 * 语义与额度一致：越紧张越红。已用 10% 等价于剩余 90%，判为绿色。
 *
 * @param {number|null|undefined} usedFraction 已用比例（0~1）
 * @returns {'red'|'yellow'|'green'|'gray'} 档位
 */
export function contextLevelOf(usedFraction) {
  if (typeof usedFraction !== 'number' || !Number.isFinite(usedFraction)) return 'gray';
  return levelOf(1 - usedFraction);
}

/**
 * 取档位对应的色值。
 *
 * @param {string} level 档位
 * @returns {string} 十六进制色值
 */
export function colorOf(level) {
  return COLORS[level] || COLORS.gray;
}

/**
 * 按缓存命中率判定档位（越高越好，与额度档位方向一致）。
 *
 * @param {number|null|undefined} ratio 缓存命中率（0~1）
 * @returns {'red'|'yellow'|'green'|'gray'} 档位
 */
export function cacheLevelOf(ratio) {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return 'gray';
  if (ratio >= THRESHOLD_CACHE_GREEN) return 'green';
  if (ratio >= THRESHOLD_CACHE_YELLOW) return 'yellow';
  return 'red';
}

/**
 * 缓存命中率文本（保留 1 位小数）。
 *
 * 整数百分比会把 94.2% 和 94.8% 都显示成 94%，缓存列因此看不出细微差别。
 *
 * @param {number|null} ratio 命中率
 * @returns {string} 形如 `99.0%`，无数据时 `--`
 */
export function cachePercentText(ratio) {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return '--';
  return `${(ratio * 100).toFixed(1)}%`;
}

/**
 * 百分比文本。
 *
 * @param {number|null} fraction 剩余比例
 * @returns {string} 形如 `88%`，无数据时 `--`
 */
export function percentText(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return '--';
  return `${Math.round(fraction * 100)}%`;
}

/**
 * 千分位数字。
 *
 * @param {number} value 数值
 * @returns {string} 形如 `486,341`
 */
export function formatTokens(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '-';
  return num.toLocaleString('en-US');
}

/**
 * 紧凑 Token 数值（统计页用，避免 6,150,612 这类长串挤占版面）。
 *
 * 分级规则：
 * - `< 10 000`：保持千分位原值（8,540）；
 * - `< 100 万`：`K`，保留 1 位小数（63.2K、967.5K）；
 * - `< 10 亿`：`M`，保留 2 位小数并去掉多余的 0（6.15M、12M）；
 * - 更大：`B`，保留 2 位小数。
 *
 * @param {number} value 数值
 * @returns {string} 形如 `967.5K` / `6.15M` / `1.2B`
 */
export function formatTokensCompact(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '-';
  const abs = Math.abs(num);
  if (abs < 10000) return num.toLocaleString('en-US');
  if (abs < 1e6) return `${(num / 1e3).toFixed(1)}K`;
  if (abs < 1e9) {
    return `${(num / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  return `${(num / 1e9).toFixed(2).replace(/\.?0+$/, '')}B`;
}

/**
 * 生成速度文本（保留 1 位小数）。
 *
 * @param {number|null} value tok/s
 * @returns {string} 形如 `225.0`，无值时 `-`
 */
export function formatSpeed(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '-';
  return value.toFixed(1);
}

/**
 * 首字延迟文本。
 *
 * @param {number|null} seconds 秒
 * @returns {string} 形如 `9.5s`，无值时 `-`
 */
export function formatTtft(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '-';
  return `${seconds.toFixed(1)}s`;
}

/**
 * 重置倒计时文本（与官方口径一致：天/时/分，最小粒度到分）。
 *
 * @param {number} resetAtMs 重置时间戳
 * @param {number} [nowMs=Date.now()] 当前时间戳
 * @returns {string} 形如 `5 天 20 小时` / `1 小时 49 分钟` / `不足 1 分钟`
 */
export function countdownText(resetAtMs, nowMs = Date.now()) {
  const lessThanMinute = t('unit.lessThanMinute');
  const diffMs = Number(resetAtMs) - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return lessThanMinute;
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  // 单位后缀自带分隔：中文「 天」，英文「d」，拼接后分别是「5 天」与「5d」
  const dayUnit = t('unit.day');
  const hourUnit = t('unit.hour');
  const minuteUnit = t('unit.minute');
  if (days > 0) {
    return hours > 0 ? `${days}${dayUnit} ${hours}${hourUnit}` : `${days}${dayUnit}`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}${hourUnit} ${minutes}${minuteUnit}` : `${hours}${hourUnit}`;
  }
  if (minutes > 0) return `${minutes}${minuteUnit}`;
  return lessThanMinute;
}

/**
 * 相对时间文本。
 *
 * @param {number} ms 目标时间戳
 * @param {number} [nowMs=Date.now()] 当前时间戳
 * @returns {string} 形如 `刚刚` / `3 分钟前`，无数据时 `--`
 */
export function relativeText(ms, nowMs = Date.now()) {
  const justNow = t('rel.justNow');
  if (!ms) return '--';
  const diff = nowMs - ms;
  if (diff < 0 || diff < 60000) return justNow;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return `${minutes}${t('rel.minutesAgo')}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}${t('rel.hoursAgo')}`;
  return `${Math.floor(hours / 24)}${t('rel.daysAgo')}`;
}

/**
 * 邮箱打码：保留用户名前 3 位，其余替换为 `****`。
 *
 * @param {string} email 原始邮箱
 * @returns {string} 形如 `arn****@gmail.com`
 */
export function maskEmail(email) {
  const text = String(email || '');
  const at = text.indexOf('@');
  if (at <= 0) return text || '--';
  const local = text.slice(0, at);
  const domain = text.slice(at);
  const keep = local.length > 3 ? 3 : Math.max(1, local.length - 1);
  return `${local.slice(0, keep)}****${domain}`;
}

/**
 * 生成中文额度描述（接口只返回英文，需自行拼装）。
 *
 * @param {'5h'|'weekly'} window 额度窗口
 * @param {number} remaining 剩余比例
 * @param {number} resetAtMs 重置时间戳
 * @param {number} [nowMs=Date.now()] 当前时间戳
 * @returns {string} 中文描述
 */
export function chineseBucketText(window, remaining, resetAtMs, nowMs = Date.now()) {
  const label = window === 'weekly' ? '周' : '五小时';
  const phrase = window === 'weekly' ? '本周额度' : '本五小时周期额度';
  if (typeof remaining !== 'number' || !Number.isFinite(remaining)) {
    return '暂无额度数据。';
  }
  if (remaining >= 0.999) return `${phrase}尚未消耗。`;
  const countdown = countdownText(resetAtMs, nowMs);
  if (remaining <= 0) return `${phrase}已用尽，将在 ${countdown}后重置。`;
  return `您已消耗部分${label}额度，将在 ${countdown}后完全重置。`;
}

/**
 * 构建会话信息的复制文本。
 *
 * @param {{ title: string, id: string, dir: string }} input 会话标题、ID 与本机目录
 * @returns {string} 三行文本：会话 / ID / 目录
 */
export function buildSessionCopyText(input) {
  const { title, id, dir } = input || {};
  return [
    `会话：${title || '(未命名会话)'}`,
    `ID：${id || '未知'}`,
    `目录：${dir || '未找到'}`,
  ].join('\n');
}

/**
 * 构建可被 Antigravity 输入框还原成引用芯片的单行文本。
 *
 * 输入框的粘贴解析器识别 `[显示名](类型;值)` 形式（类型含
 * `conversation` / `file` / `directory` 等），命中后整段替换为一个芯片。
 * 采用 `conversation` 类型可让芯片标题取自方括号内容、跳转目标取自会话 ID。
 *
 * @param {{ title: string, id: string, dir: string }} input 会话标题、ID 与本机目录
 * @returns {string} 单行芯片文本；缺少 ID 时回落到三行纯文本
 */
export function buildSessionChipText(input) {
  const { title, id } = input || {};
  const safeId = String(id || '').trim();
  if (!safeId) return buildSessionCopyText(input);
  // 方括号内不能出现 `]`，否则会截断芯片语法；多余空白也压缩掉
  const name = String(title || '')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `[${name || '(未命名会话)'}](conversation;${safeId})`;
}

/**
 * 取额度分组在状态栏里的简称。
 *
 * 接口返回的分组名形如 `Gemini Models`，状态栏空间有限，去掉 `Models` 后缀。
 *
 * @param {string} name 分组全名
 * @returns {string} 简称，缺省为 `额度`
 */
export function groupLabelText(name) {
  const text = String(name || '').trim();
  if (!text) return t('group.fallback');
  return text.replace(/\s*models?$/i, '').trim() || text;
}

/**
 * 构建状态栏文本。
 *
 * 布局（严格内联）：
 * `{圆点} {分组简称}: 5小时 {x}% / 周 {y}% | 上下文 {z}% | {纯生成速度} tok/s · {首字}`
 *
 * 无速度与首字数据时，用两个 `--` 占位且不显示单位。
 *
 * @param {{ quota: object|null, context: object|null, latestRow: object|null, nowMs?: number }} input 数据快照
 * @returns {string} 状态栏文本
 */
export function buildStatusText(input) {
  const { quota, context, latestRow, nowMs = Date.now() } = input || {};
  const fiveHour = quota?.fiveHour || null;
  const weekly = quota?.weekly || null;

  // 圆点取两个窗口中更紧张的那个，代表当前最容易触顶的限制
  const tightest = [fiveHour?.remaining, weekly?.remaining]
    .filter((value) => typeof value === 'number' && Number.isFinite(value));
  const level = tightest.length ? levelOf(Math.min(...tightest)) : 'gray';

  const head = `${dotOf(level)} ${groupLabelText(quota?.name)}: ${t('status.fiveHour')} ${percentText(fiveHour?.remaining)} / ${t('status.weekly')} ${percentText(weekly?.remaining)}`;
  // 上下文单独带一个灯：绿色余量充足、黄色接近告警、红色即将触顶。
  // 状态栏文本无法调字号，方块 emoji 视觉上比同字号圆圈大一整圈，故统一用圆点。
  const ctxLight = `${dotOf(contextLevelOf(context?.percent))} `;
  const ctxPart = `${ctxLight}${t('status.context')} ${context ? percentText(context.percent) : '--'}`;

  // 超过 5 分钟没有新调用则归零，避免状态栏长期挂着历史数值
  let speedPart = '-- · --';
  if (latestRow) {
    const finishedAtMs =
      (Number(latestRow.timeMs) || 0) +
      ((Number(latestRow.ttftSec) || 0) + (Number(latestRow.streamingSec) || 0)) * 1000;
    const fresh = latestRow.isLive || (finishedAtMs > 0 && nowMs - finishedAtMs <= 5 * 60 * 1000);
    if (fresh) {
      speedPart = `${formatSpeed(latestRow.speed)} tok/s · ${formatTtft(latestRow.ttftSec)}`;
    }
  }

  return `${head} | ${ctxPart} | ${speedPart}`;
}
