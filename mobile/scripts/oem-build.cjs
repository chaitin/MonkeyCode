// 所有手机打包入口（包括直接启动 Metro 的鸿蒙）都从同一份 profile 固定登录策略。
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createHash } = require('node:crypto');

function mobileBrandJson(env = process.env) {
  const json = env.APP_OEM_JSON?.trim() || '';
  const id = env.MONKEYAI_OEM_PROFILE?.trim();
  if (!id) return json;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error('OEM profile 标识无效');
  const profile = JSON.parse(readFileSync(resolve(__dirname, '../../oem', id, 'brand.json'), 'utf8'));
  return JSON.stringify({ ...JSON.parse(json || '{}'), id, names: { 'zh-CN': profile.names.zh, 'en-US': profile.names.en },
    serverUrl: profile.server?.url ?? null, allowCustomUrl: profile.server?.allowCustomUrl === true });
}

const fingerprint = value => createHash('sha256').update(value).digest('hex');
module.exports = { mobileBrandJson, fingerprint };
