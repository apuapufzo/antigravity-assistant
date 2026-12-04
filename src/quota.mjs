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
import { t } from './i18n.mjs';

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
 * 解析账号的订阅档位。
 *
 * 上游的 `planStatus.planInfo.planName` **不足以区分档位**：
 * Ultra 订阅同样返回 `"Pro"`，试用与付费也不做区分。真正的信号在 `userTier` 上：
 * - `userTier.id`：形如 `g1-pro-tier` / `g1-ultra-tier` / `g1-ultra-5x-tier`；
 * - `userTier.name`：形如 `Google AI Pro · Trial`，试用会带 `· Trial`。
 *
 * 判定顺序为 Ultra → Free → Pro（试用单列），与上游的实际取值域一致。
 *
 * @param {object} status GetUserStatus 返回的 userStatus 对象
 * @returns {{ tier: string, label: string, trial: boolean, rawName: string }} 归一化档位
 */
function resolvePlanTier(status) {
  const tierId = String(status?.userTier?.id || '').trim();
  const tierName = String(status?.userTier?.name || '').trim();
  const tierDesc = String(status?.userTier?.description || '').trim();
  const planName = String(status?.planStatus?.planInfo?.planName || '').trim();

  const idLower = tierId.toLowerCase();
  const textLower = `${idLower} ${tierName} ${tierDesc}`.toLowerCase();
  const isTrial = /\btrial\b/.test(textLower);

  // Ultra：id 或名称含 ultra，倍率按 5x / 20x 标记还原
  if (textLower.includes('ultra')) {
    let multiplier = '';
    if (/5x|ultra[-_]?lite/.test(textLower)) multiplier = '5x';
    else if (/20x/.test(textLower) || idLower === 'g1-ultra-tier') multiplier = '20x';
    const suffix = multiplier ? ` ${multiplier.replace('x', '×')}` : '';
    return {
      tier: multiplier ? `ultra-${multiplier}` : 'ultra',
      label: `Ultra${suffix}${isTrial ? ' ' + t('plan.trial') : ''}`,
      trial: isTrial,
      rawName: tierName || planName || 'Google AI Ultra',
    };
  }

  // Free：id / 名称含 free 或 standard，或上游三项信息全空
  if (/free|standard/.test(`${idLower} ${tierName}`.toLowerCase()) || (!tierId && !planName)) {
    return {
      tier: 'free',
      label: 'Free',
      trial: false,
      rawName: tierName || planName || 'Google AI Free',
    };
  }

  // 其余按 Pro 处理（上游对 Pro 与 Ultra 都返回 "Pro"，Ultra 已在上方分流）
  if (isTrial) {
    return {
      tier: 'pro-trial',
      label: 'Pro ' + t('plan.trial'),
      trial: true,
      rawName: tierName || planName || 'Google AI Pro · Trial',
    };
  }
  if (planName || idLower.includes('pro')) {
    return {
      tier: 'pro',
      label: planName || 'Pro',
      trial: false,
      rawName: tierName || planName || 'Google AI Pro',
    };
  }

  return { tier: 'unknown', label: '', trial: false, rawName: tierName };
}

/**
 * 拉取当前登录账号的基本信息。
 *
 * @param {number} [timeoutMs=6000] 超时（毫秒）
 * @returns {Promise<{ name: string, email: string, planName: string, planTier: string, planLabel: string, planTrial: boolean, planRawName: string }>} 账号信息
 */
export async function fetchAccount(timeoutMs = 6000) {
  const raw = await callRpc('GetUserStatus', {}, timeoutMs);
  const status = raw?.userStatus || {};
  const plan = resolvePlanTier(status);
  return {
    name: String(status.name || ''),
    email: String(status.email || ''),
    // planName 保留为展示文案，兼容既有调用点
    planName: plan.label,
    planTier: plan.tier,
    planLabel: plan.label,
    planTrial: plan.trial,
    planRawName: plan.rawName,
  };
}

/**
 * 暴露档位解析，供测试直接覆盖各种上游取值组合。
 *
 * @param {object} status userStatus 对象
 * @returns {{ tier: string, label: string, trial: boolean, rawName: string }} 归一化档位
 */
export { resolvePlanTier };
