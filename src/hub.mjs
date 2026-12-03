/**
 * @fileoverview Antigravity agent hub 发现与 Connect RPC 客户端。
 *
 * hub 是 `agy --hub` 进程提供的本地 HTTP 服务：
 * - `--hub-port=<port>`：回环监听端口；
 * - `--csrf_token=<token>`：RPC 鉴权头。
 *
 * 本模块只读枚举进程列表还原参数，再发起只读 RPC，不写入、不修改目标进程。
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** RPC 服务前缀 */
const RPC_PREFIX = '/exa.language_server_pb.LanguageServerService';
/** 匹配 `--hub` 独立开关（避免误匹配 `--hub-port` 等同前缀参数） */
const HUB_FLAG_RE = /(?:^|\s)--hub(?:\s|$)/;
/** 匹配 `--hub-port=<port>` */
const HUB_PORT_RE = /--hub-port=(\d{1,5})\b/;
/** 匹配 `--csrf_token=<token>` */
const CSRF_TOKEN_RE = /--csrf_token=([A-Za-z0-9_-]{8,})\b/;

/** 已解析的 hub 连接参数缓存 */
let cachedHub = null;

/**
 * 读取当前系统进程列表。
 *
 * @param {number} [timeoutMs=5000] 命令超时（毫秒）
 * @returns {Promise<Array<{ pid: number, ppid: number, command: string }>>} 进程行
 */
async function listProcesses(timeoutMs = 5000) {
  const { stdout } = await execFileAsync('ps', ['-axww', '-o', 'pid=,ppid=,command='], {
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  const rows = [];
  for (const line of String(stdout || '').split('\n')) {
    const matched = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (matched) {
      rows.push({ pid: Number(matched[1]), ppid: Number(matched[2]), command: matched[3] });
    }
  }
  return rows;
}

/**
 * 探测 hub 根路径，取页面内嵌的 CSRF token 作为进程参数的兜底。
 *
 * @param {number} port 端口
 * @param {number} [timeoutMs=2500] 超时（毫秒）
 * @returns {Promise<{ available: boolean, csrfToken: string|null }>} 探测结果
 */
async function probeHub(port, timeoutMs = 2500) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok || !text.includes('__APP_CONFIG__')) {
      return { available: false, csrfToken: null };
    }
    const matched = /window\.__APP_CONFIG__\s*=\s*(\{[\s\S]*?\});/.exec(text);
    let csrfToken = null;
    if (matched) {
      try {
        const config = JSON.parse(matched[1]);
        csrfToken = typeof config.csrfToken === 'string' ? config.csrfToken : null;
      } catch {
        // 配置片段非法 JSON 时忽略
      }
    }
    return { available: true, csrfToken };
  } catch {
    return { available: false, csrfToken: null };
  }
}

/**
 * 从进程环境变量中读取 CSRF token。
 *
 * 新版 Antigravity 不再把 `--csrf_token` 写进命令行，改为通过环境变量
 * `ANTIGRAVITY_SERVER_CSRF_TOKEN` 传给 hub 进程（hub 是扩展宿主的子进程）。
 * `ps -E`（Linux 为 `ps eww`）可读取同用户进程的环境块。
 *
 * @param {number} pid 目标进程号
 * @returns {Promise<string>} token，取不到时返回空串
 */
async function readEnvToken(pid) {
  const attempts =
    process.platform === 'linux'
      ? [['eww', '-p', String(pid), '-o', 'command=']]
      : [['-p', String(pid), '-E', '-ww', '-o', 'command=']];
  for (const args of attempts) {
    try {
      const { stdout } = await execFileAsync('ps', args, {
        timeout: 4000,
        maxBuffer: 8 * 1024 * 1024,
      });
      const matched = /ANTIGRAVITY_SERVER_CSRF_TOKEN=([A-Za-z0-9._-]+)/.exec(String(stdout || ''));
      if (matched) return matched[1];
    } catch {
      // 该平台不支持此参数组合时继续尝试下一种
    }
  }
  return '';
}

/**
 * 枚举全部 `agy --hub` 进程并标注归属。
 *
 * 父进程为 launchd（ppid=1）的 hub 属于孤儿进程：拉起它的应用实例已退出，
 * 虽仍能响应 RPC，但返回的是陈旧数据，故默认排除。
 *
 * token 获取优先级：命令行 `--csrf_token=` → 进程环境变量 → 页面内嵌配置。
 *
 * @returns {Promise<Array<object>>} hub 列表，按「IDE 直接拉起 → 可用 → pid」排序
 */
export async function discoverHubs() {
  const processes = await listProcesses();
  const commandByPid = new Map(processes.map((item) => [item.pid, item.command]));
  const seenPorts = new Set();
  const candidates = [];

  for (const item of processes) {
    const text = item.command || '';
    if (!HUB_FLAG_RE.test(text)) continue;
    const portMatched = HUB_PORT_RE.exec(text);
    if (!portMatched) continue;
    const port = Number(portMatched[1]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
    if (seenPorts.has(port)) continue;
    if (item.ppid === 1) continue; // 孤儿 hub
    seenPorts.add(port);
    const tokenMatched = CSRF_TOKEN_RE.exec(text);
    const parentCommand = commandByPid.get(item.ppid) || '';
    candidates.push({
      pid: item.pid,
      port,
      token: tokenMatched ? tokenMatched[1] : '',
      ideOwned: /Antigravity IDE/i.test(parentCommand),
    });
  }

  const probed = [];
  for (const hub of candidates) {
    const envToken = hub.token ? '' : await readEnvToken(hub.pid);
    const result = await probeHub(hub.port);
    probed.push({
      ...hub,
      token: hub.token || envToken || result.csrfToken || '',
      available: result.available,
    });
  }

  const usable = probed.filter((item) => item.available);
  usable.sort((a, b) => {
    if (a.ideOwned !== b.ideOwned) return a.ideOwned ? -1 : 1;
    return a.pid - b.pid;
  });
  return usable;
}

/**
 * 解析（并缓存）当前可用的 hub。
 *
 * @param {{ force?: boolean }} [options] `force` 为 true 时忽略缓存重新发现
 * @returns {Promise<{ port: number, token: string, pid: number }>} hub 连接参数
 */
export async function resolveHub(options = {}) {
  if (cachedHub && !options.force) return cachedHub;
  const hubs = await discoverHubs();
  if (!hubs.length) {
    throw new Error('未发现可用的 Antigravity agent hub');
  }
  cachedHub = { port: hubs[0].port, token: hubs[0].token, pid: hubs[0].pid };
  return cachedHub;
}

/**
 * 清空 hub 缓存，使下一轮重新发现。
 *
 * 用于 hub 端口失效（IDE 重启）或连接失败后的自愈。
 *
 * @returns {void}
 */
export function resetHub() {
  cachedHub = null;
}

/**
 * 调用本地 Language Service 的只读 RPC。
 *
 * @param {string} method RPC 方法名（如 `GetUserStatus`）
 * @param {object} [body={}] 请求载荷
 * @param {number} [timeoutMs=6000] 超时（毫秒）
 * @returns {Promise<object>} 解析后的 JSON 响应
 */
export async function callRpc(method, body = {}, timeoutMs = 6000) {
  const hub = await resolveHub();
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${hub.port}${RPC_PREFIX}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-codeium-csrf-token': hub.token || '',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // 端口失效多半是 IDE 重启，丢弃缓存让下一轮重新发现
    resetHub();
    throw new Error(`RPC ${method} 连接失败：${err && err.message ? err.message : err}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`RPC ${method} 失败（${res.status}）：${text.slice(0, 200)}`);
  }
  return res.json();
}
