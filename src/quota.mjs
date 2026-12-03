/**
 * @fileoverview 额度与账号信息采集。
 *
 * 数据来源（均为只读 RPC）：
 * - `RetrieveUserQuotaSummary`：当前账号的额度分组与桶（5 小时 / 周）；
 * - `GetUserStatus`：账号名、邮箱、套餐名。
 *
 * 注意：接口返回的 `displayName` / `description` 恒为英文（传 locale 无效），
 * 中文文案由 `format.mjs` 自行拼装。
 */

import { callRpc } from './hub.mjs';

/**
 * 把单个额度桶归一化为内部结构。
 *
 * @param {object|null} bucket 原始桶对象
 * @returns {{ id: string, window: string, remaining: number, resetAtMs: number, description: string }|null} 归一化结果
 */
function normalizeBucket(bucket) {
  if (!bucket) return null;
  const fraction = Number(bucket.remainingFraction);
  return {
    id: String(bucket.bucketId || ''),
    window: String(bucket.window || ''),
    remaining: Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0,
    resetAtMs: bucket.resetTime ? Date.parse(bucket.resetTime) || 0 : 0,
    description: String(bucket.description || ''),
  };
}

/**
 * 拉取当前账号的全部额度分组。
 *
 * 接口按「模型厂商分组」返回（如 `Gemini Models`、`Claude Models`），
 * 具体有哪些分组取决于账号套餐。此处**不做过滤**，由界面按用户勾选决定展示哪些，
 * 避免写死厂商名导致新套餐上线后取不到数据。
 *
 * @param {number} [timeoutMs=6000] 超时（毫秒）
 * @returns {Promise<{ groups: Array<{ name: string, description: string, fiveHour: object|null, weekly: object|null }> }|null>} 额度快照
 */
export async function fetchQuota(timeoutMs = 6000) {
  const raw = await callRpc('RetrieveUserQuotaSummary', {}, timeoutMs);
  const groups = raw?.response?.groups;
  if (!Array.isArray(groups) || !groups.length) return null;

  /** 在分组内按窗口取桶 */
  const byWindow = (group, target) => {
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    return buckets.find((bucket) => String(bucket?.window || '').toLowerCase() === target) || null;
  };

  const normalized = [];
  for (const group of groups) {
    const name = String(group?.displayName || '').trim();
    if (!name) continue;
    normalized.push({
      name,
      description: String(group?.description || ''),
      fiveHour: normalizeBucket(byWindow(group, '5h')),
      weekly: normalizeBucket(byWindow(group, 'weekly')),
    });
  }
  if (!normalized.length) return null;

  return { groups: normalized };
}

/**
 * 拉取当前登录账号的基本信息。
 *
 * @param {number} [timeoutMs=6000] 超时（毫秒）
 * @returns {Promise<{ name: string, email: string, planName: string }>} 账号信息
 */
export async function fetchAccount(timeoutMs = 6000) {
  const raw = await callRpc('GetUserStatus', {}, timeoutMs);
  const status = raw?.userStatus || {};
  return {
    name: String(status.name || ''),
    email: String(status.email || ''),
    planName: String(status?.planStatus?.planInfo?.planName || ''),
  };
}
