// 所有手机打包入口（包括直接启动 Metro 的鸿蒙）都从同一份 profile 固定登录策略。
const { profileConstants } = require('../../scripts/oem-profile.cjs');
const { createHash } = require('node:crypto');

function mobileBrandJson(env = process.env) {
  const json = env.APP_OEM_JSON?.trim() || '';
  const id = env.MONKEYAI_OEM_PROFILE?.trim();
  if (!id) return json;
  return JSON.stringify(profileConstants(id));
}

const fingerprint = value => createHash('sha256').update(value).digest('hex');
module.exports = { mobileBrandJson, fingerprint };
