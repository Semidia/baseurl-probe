/**
 * test-core.js — probe-core 独立测试（沙盒运行，不触碰 harness）
 *
 * 运行：node test/test-core.js
 *
 * 覆盖：
 *  1. 纯函数：normalizeBase / alreadyVersioned
 *  2. 真实网络探测（用凭据里的真实 key）：
 *     - mze 裸路径   → 期望 fix（补 /v1）
 *     - yunzhou 已带 /v1 → 期望 skip
 *     - 无效域名     → 期望 fail 且不改
 *  3. probeAll 汇总
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../lib/probe-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra ? JSON.stringify(extra) : ''}`); }
}

// ── 1. 纯函数 ────────────────────────────────────────────────
console.log('\n== 1. 纯函数 ==');
check('normalizeBase 去尾斜杠', core.normalizeBase('https://a.com/') === 'https://a.com');
check('alreadyVersioned /v1', core.alreadyVersioned('https://a.com/v1') === true);
check('alreadyVersioned /v1/ 尾斜杠', core.alreadyVersioned('https://a.com/v1/') === true);
check('alreadyVersioned /api/v1', core.alreadyVersioned('https://a.com/api/v1') === true);
check('alreadyVersioned 裸域名', core.alreadyVersioned('https://a.com') === false);
check('alreadyVersioned 空', core.alreadyVersioned('') === false);

// ── 2. 真实网络探测 ───────────────────────────────────────────
console.log('\n== 2. 真实网络探测 ==');

// 读凭据
const credFile = path.join(os.homedir(), '.dsh', '.credentials.yaml');
const credText = fs.readFileSync(credFile, 'utf8');
function apiKeyOf(env) {
  const m = credText.match(new RegExp('^' + env + '\\s*:\\s*(.+)$', 'm'));
  return m ? m[1].trim() : undefined;
}

(async () => {
  // mze 裸路径 → 期望 fix（裸路径返回前端 HTML，/v1 是 API）
  console.log('\n-- mze (裸路径) --');
  const mze = await core.probeProvider('mze', {
    baseURL: 'https://mzeapi.top',
    apiKeyEnv: 'MZE_API_KEY',
  }, { resolveApiKey: async (e) => apiKeyOf(e) });
  console.log('  结果:', JSON.stringify(mze, null, 2));
  check('mze 判定为 fix', mze.status === 'fix', mze);
  check('mze 建议补 /v1', mze.fixedBaseURL === 'https://mzeapi.top/v1', mze);

  // yunzhou 已带 /v1 → 期望 skip
  console.log('\n-- yunzhou (已带 /v1) --');
  const yz = await core.probeProvider('yunzhou', {
    baseURL: 'https://cli.999554.xyz/v1',
    apiKeyEnv: 'YUNZHOU_API_KEY',
  }, { resolveApiKey: async (e) => apiKeyOf(e) });
  console.log('  结果:', JSON.stringify(yz, null, 2));
  check('yunzhou 判定为 skip', yz.status === 'skip', yz);

  // DeepSeek 官方裸路径 → 期望 ok（纯 API，未知路径非 HTML，不误修）
  console.log('\n-- deepseek-official (裸路径纯 API) --');
  const ds = await core.probeProvider('deepseek', {
    baseURL: 'https://api.deepseek.com',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
  }, { resolveApiKey: async (e) => apiKeyOf(e) });
  console.log('  结果:', JSON.stringify(ds, null, 2));
  check('deepseek 裸路径判定为 ok（不误修）', ds.status === 'ok', ds);

  // 无效域名 → 期望 fail 且不给出修正
  console.log('\n-- 无效域名 --');
  const bad = await core.probeProvider('bad', {
    baseURL: 'https://no-such-host-zzz.invalid',
  }, { resolveApiKey: async () => undefined });
  console.log('  结果:', JSON.stringify(bad, null, 2));
  check('无效域名判定为 fail', bad.status === 'fail', bad);
  check('无效域名不给出修正', bad.fixedBaseURL === undefined, bad);

  // probeAll 汇总（用当前 settings.yaml 的真实配置）
  console.log('\n-- probeAll（真实 settings.yaml） --');
  const settingsFile = path.join(os.homedir(), '.dsh', 'settings.yaml');
  const yamlText = fs.readFileSync(settingsFile, 'utf8');
  // 极简 YAML 解析：仅取 llm-pi-ai 段的 providers（缩进结构假设 2/4 空格）
  const section = yamlText.split('\n').filter((l) => /^\s*(llm-pi-ai|providers|providers:|displayName|apiKeyEnv|api:|baseURL|models:|api:)/.test(l) || /^\s{6}- id:/.test(l));
  // 简化：直接构造已知结构跑 probeAll
  const config = {
    providers: {
      mze: { baseURL: 'https://mzeapi.top', apiKeyEnv: 'MZE_API_KEY' },
      yunzhou: { baseURL: 'https://cli.999554.xyz/v1', apiKeyEnv: 'YUNZHOU_API_KEY' },
    },
  };
  const all = await core.probeAll(config, { resolveApiKey: async (e) => apiKeyOf(e) });
  for (const r of all) console.log(`  ${r.provider}: ${r.status} ${r.fixedBaseURL || r.reason}`);
  check('probeAll 返回 2 项', all.length === 2);

  console.log(`\n== 结果: ${pass} 通过, ${fail} 失败 ==`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error('测试崩溃:', e); process.exit(2); });
