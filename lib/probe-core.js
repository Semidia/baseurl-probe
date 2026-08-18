/**
 * probe-core.js — baseURL 智能探测核心逻辑（纯 Node 模块，零 Cordis 依赖）
 *
 * 解决场景：模型供应商 baseURL 若只写裸域名（如 https://mzeapi.top），
 * 而服务端只在 /v1 路径下提供 OpenAI 兼容 API，对话会失败。
 * 本模块负责探测 {base}/models 与 {base}/v1/models 哪个是真正的 JSON API，
 * 并给出建议的修正值。
 *
 * 设计目标：
 *  - 不依赖 Cordis / ctx，可在沙盒中独立测试（node test/test-core.js）
 *  - 网络探测用 Node 原生 fetch（Node >= 18），不走系统代理环境变量
 *    （本机 HTTP_PROXY=127.0.0.1:7897 已失效，走它会 ECONNREFUSED）
 *  - 判定规则：返回 JSON（以 { 或 [ 开头）→ 该路径是 API；
 *    返回 HTML → 不是 API；两者都不可用 → 建议原样（不猜测）
 */

'use strict';

/**
 * 归一化 baseURL：去尾部斜杠
 * @param {string} base
 * @returns {string}
 */
function normalizeBase(base) {
  return String(base || '').trim().replace(/\/+$/, '');
}

/**
 * 判断一个 baseURL 是否已带 OpenAI 兼容的版本路径段（/v1 等）
 * 已带的视为无需探测修正
 * @param {string} base
 * @returns {boolean}
 */
function alreadyVersioned(base) {
  const b = normalizeBase(base);
  return /\/v\d+(\/|$)/i.test(b);
}

/**
 * 判定策略（实测 mze 得出的可靠方法）：
 *  - GET {base}/models 在 mze 上裸路径也返回 JSON 200，不可作为判定依据；
 *  - GET 一个【不存在的路径】才是决定性的：
 *      · 裸路径 {base}/dsh-probe-xxx  → 返回 HTML（前端 SPA fallback）⇒ 裸路径不是 API
 *      · /v1 路径 {base}/v1/dsh-probe-xxx → 返回 API 层 404（非 HTML）⇒ /v1 是 API
 *  - 零成本：GET 未知路径不消耗 token、不需要 API key。
 *  - 兼容性：DeepSeek 官方 api.deepseek.com 裸路径是纯 API（未知路径返回 404 JSON 而非 HTML）
 *    ⇒ 裸路径判定为 API，不误修。这正是想要的行为。
 */

/** 探测用的不存在的路径（避免撞上真实端点） */
const PROBE_PATH = '__dsh_probe_nonexistent_xyz__';

/**
 * 探测单个 URL，返回 { kind: 'json' | 'html' | 'error' | 'other', status, body }
 * - json : 响应体以 { 或 [ 开头（真正的 API 返回）
 * - html : 响应体以 <!doctype 或 <html 开头（前端页面，不是 API）
 * - other: 其他文本（如 404 page not found——API 层，非前端）
 * - error: 网络错误/超时/空响应
 * @param {string} url
 * @param {string} [apiKey]
 * @param {object} [opts] { timeoutMs, headers }
 * @returns {Promise<{kind:string,status:number,body:string}>}
 */
async function probeUrl(url, apiKey, opts = {}) {
  const timeoutMs = opts.timeoutMs || 12000;
  const headers = { ...(opts.headers || {}) };
  if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      redirect: 'follow',
    });
    const text = await res.text();
    const body = text.slice(0, 4096);
    let kind;
    if (/^[\s\uFEFF]*[{[]/.test(body)) kind = 'json';
    else if (/^\s*<!doctype|^\s*<html/i.test(body)) kind = 'html';
    else if (body.trim().length === 0) kind = 'error';
    else kind = 'other';
    return { kind, status: res.status, body };
  } catch (err) {
    return { kind: 'error', status: 0, body: String(err && err.message ? err.message : err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 对一个 provider 配置做探测，返回修正建议
 * @param {object} profile - llm-pi-ai providers 中的一项 { baseURL, apiKeyEnv, ... }
 * @param {object} deps - { resolveApiKey(envName): Promise<string|undefined> }
 * @param {object} [opts] - { timeoutMs }
 * @returns {Promise<{provider:string, baseURL:string, status:'ok'|'fix'|'fail'|'skip', probeBare?:string, probeV1?:string, fixedBaseURL?:string, reason?:string}>}
 */
async function probeProvider(name, profile, deps = {}, opts = {}) {
  const base = normalizeBase(profile && profile.baseURL);
  const result = {
    provider: name,
    baseURL: base || '(空)',
    status: 'skip',
    reason: 'baseURL 为空',
  };
  if (!base) return result;

  if (alreadyVersioned(base)) {
    result.status = 'skip';
    result.reason = '已带版本路径(/vN)，无需修正';
    return result;
  }

  let apiKey;
  if (profile.apiKeyEnv && deps.resolveApiKey) {
    try {
      apiKey = await deps.resolveApiKey(profile.apiKeyEnv);
    } catch {
      apiKey = undefined;
    }
  }

  // 用【不存在路径】判定裸路径与 /v1 路径是否都是 API 层（零成本、无需 key）
  const bare = await probeUrl(base + '/' + PROBE_PATH, undefined, opts);
  const v1 = await probeUrl(base + '/v1/' + PROBE_PATH, undefined, opts);
  result.probeBare = bare.kind + '@' + bare.status;
  result.probeV1 = v1.kind + '@' + v1.status;

  const bareIsApi = bare.kind !== 'html' && bare.kind !== 'error';
  const v1IsApi = v1.kind !== 'html' && v1.kind !== 'error';

  if (bareIsApi) {
    result.status = 'ok';
    result.reason = '裸路径本身是 API（未知路径非 HTML），无需修改';
    return result;
  }
  if (v1IsApi) {
    result.status = 'fix';
    result.fixedBaseURL = base + '/v1';
    result.reason = '裸路径返回前端页面但 /v1 是 API，建议 baseURL 补 /v1';
    return result;
  }
  result.status = 'fail';
  result.reason = `裸路径与 /v1 路径均探测失败（裸=${bare.kind}, /v1=${v1.kind}），不做猜测修改`;
  return result;
}

/**
 * 对整个 providers 配置跑一遍，返回每项的探测结果
 * @param {object} config - settings 里的 llm-pi-ai 段 { providers: { name: profile } }
 * @param {object} deps - { resolveApiKey }
 * @returns {Promise<Array>}
 */
async function probeAll(config, deps = {}, opts = {}) {
  const providers = config && config.providers && typeof config.providers === 'object'
    ? config.providers
    : {};
  const out = [];
  for (const name of Object.keys(providers)) {
    out.push(await probeProvider(name, providers[name], deps, opts));
  }
  return out;
}

export {
  normalizeBase,
  alreadyVersioned,
  probeUrl,
  probeProvider,
  probeAll,
};
