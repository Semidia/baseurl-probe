/**
 * index.js — baseurl-probe 的 Cordis 宿主插件薄壳
 *
 * 职责：
 *  1. 监听 llm-pi-ai 设置命名空间的变更（settings/updated）
 *  2. 用 probe-core（纯逻辑，已在沙盒独立验证）探测每个 provider 的 baseURL
 *  3. 若判定需要补 /v1，自动通过 settings.mutate 修正
 *
 * 安全设计：
 *  - 探测零成本（GET 不存在的路径，无需 key）
 *  - 只在"裸路径返回前端页面、/v1 是 API"时修正；其余情况只记录不改
 *  - 已带 /vN 的配置跳过；探测失败不改
 *  - 修正写入失败不影响配置原值（settings 服务校验通过才落盘）
 */

import { probeAll } from './probe-core.js';

const NS = 'llm-pi-ai';
const LOG_PREFIX = '[baseurl-probe] ';

export function apply(ctx) {
  const log = (...args) => {
    console.log(LOG_PREFIX, ...args);
    try {
      ctx.logger?.info?.(LOG_PREFIX + args.join(' '));
    } catch { /* logger optional */ }
  };
  const warn = (...args) => {
    console.error(LOG_PREFIX, ...args);
    try {
      ctx.logger?.warn?.(LOG_PREFIX + args.join(' '));
    } catch { /* logger optional */ }
  };

  const settings = ctx.get('settings');
  const credentials = ctx.get('credentials');
  const timer = ctx.get('timer');
  if (!settings) {
    warn('settings 服务不可用，插件不生效');
    return;
  }

  // 解析 provider 的 apiKey（用于 /v1/models 探测的鉴权，可选）
  const resolveApiKey = async (envName) => {
    if (!credentials || !envName) return undefined;
    try {
      const resolved = await credentials.resolve(envName);
      return resolved ? resolved.value : undefined;
    } catch {
      return undefined;
    }
  };

  // 读取 llm-pi-ai 配置并探测
  async function runProbe(dryRun = false) {
    let raw;
    try {
      raw = settings.get(NS);
    } catch (e) {
      warn('读取 llm-pi-ai 设置失败:', e && e.message ? e.message : e);
      return { ok: false, error: 'read-failed' };
    }
    const results = await probeAll(raw, { resolveApiKey });
    const fixes = results.filter((r) => r.status === 'fix');
    for (const r of results) {
      if (r.status === 'fix') log(`建议修正 ${r.provider}: ${r.baseURL} -> ${r.fixedBaseURL}`);
      else if (r.status === 'fail') warn(`${r.provider}: ${r.reason} (${r.baseURL})`);
    }
    if (fixes.length === 0) return { ok: true, results, fixes: [] };
    if (dryRun) return { ok: true, results, fixes, dryRun: true };
    const ops = fixes.map((f) => ({
      op: 'set',
      path: ['providers', f.provider, 'baseURL'],
      value: f.fixedBaseURL,
    }));
    try {
      await settings.mutate(NS, ops);
      log('已自动修正', fixes.map((f) => `${f.provider} -> ${f.fixedBaseURL}`).join(', '));
      return { ok: true, results, fixes, applied: true };
    } catch (e) {
      warn('自动修正写入失败:', e && e.message ? e.message : e);
      return { ok: false, results, fixes, error: 'write-failed' };
    }
  }

  // 监听 llm-pi-ai 命名空间变更，去抖后自动探测修正
  let debounceDisposer = null;
  ctx.on('settings/updated', (ns) => {
    if (String(ns) !== NS) return;
    if (debounceDisposer) {
      try { debounceDisposer(); } catch { /* ignore */ }
      debounceDisposer = null;
    }
    if (timer) {
      debounceDisposer = timer.debounce(() => {
        debounceDisposer = null;
        runProbe(false).catch((e) => warn('探测异常:', e && e.message ? e.message : e));
      }, 1500);
    }
  });

  // 启动时做一次 dry-run 诊断（不改配置）
  if (timer) {
    timer.timeout(() => {
      runProbe(true).catch((e) => warn('启动诊断异常:', e && e.message ? e.message : e));
    }, 2000);
  }

}

export const name = 'baseurl-probe';
export const inject = ['settings'];
