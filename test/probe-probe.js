// probe-probe.js — 实测各端点行为，确定可靠判定策略（沙盒运行，不触碰 harness）
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const credFile = path.join(os.homedir(), '.dsh', '.credentials.yaml');
const credText = fs.readFileSync(credFile, 'utf8');
function apiKeyOf(env) {
  const m = credText.match(new RegExp('^' + env + '\\s*:\\s*(.+)$', 'm'));
  return m ? m[1].trim() : undefined;
}
const MZE_KEY = apiKeyOf('MZE_API_KEY');

async function probe(method, url, key, body) {
  const headers = {};
  if (key) headers['Authorization'] = 'Bearer ' + key;
  if (body) headers['Content-Type'] = 'application/json';
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal, redirect: 'follow' });
    const text = await res.text();
    const head = text.slice(0, 120).replace(/\s+/g, ' ').trim();
    let kind = 'other';
    if (/^[\s\uFEFF]*[{[]/.test(text)) kind = 'json';
    else if (/^\s*<!doctype|^\s*<html/i.test(text)) kind = 'html';
    else if (!text.trim()) kind = 'empty';
    console.log(`${method} ${url.replace('https://mzeapi.top', 'MZE')}  → ${res.status} [${kind}] ${head}`);
  } catch (e) {
    console.log(`${method} ${url.replace('https://mzeapi.top', 'MZE')}  → ERR ${e.message.slice(0, 60)}`);
  } finally { clearTimeout(t); }
}

(async () => {
  const B = 'https://mzeapi.top';
  console.log('== GET 端点 ==');
  await probe('GET', B + '/models', MZE_KEY);
  await probe('GET', B + '/v1/models', MZE_KEY);
  await probe('GET', B + '/v1/models', undefined);
  await probe('GET', B + '/v1/nonexistent-xyz', MZE_KEY);
  await probe('GET', B + '/nonexistent-xyz', MZE_KEY);
  console.log('\n== POST chat/completions ==');
  const chat = { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false };
  await probe('POST', B + '/chat/completions', MZE_KEY, chat);
  await probe('POST', B + '/v1/chat/completions', MZE_KEY, chat);
  console.log('\n== POST 到其他常见路径 ==');
  await probe('POST', B + '/v1/responses', MZE_KEY, { model: 'deepseek-v4-flash', input: 'hi' });
})();
