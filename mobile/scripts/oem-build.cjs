// 所有手机打包入口（包括直接启动 Metro 的鸿蒙）都从同一份 profile 固定登录策略。
const { profileConstants, readProfile } = require('../../scripts/oem-profile.cjs');
const { resolve } = require('node:path');
const { createHash } = require('node:crypto');

function mobileBrandJson(env = process.env) {
  const json = env.APP_OEM_JSON?.trim() || '';
  const id = env.MONKEYAI_OEM_PROFILE?.trim();
  if (!id) return json;
  return JSON.stringify(profileConstants(id));
}

const fingerprint = value => createHash('sha256').update(value).digest('hex');
// Metro 需要在打包期解析静态资源名，不能把运行期的文件名传给 require。
function mobileMedia(env = process.env, root = resolve(__dirname, '../..')) {
  const id = env.MONKEYAI_OEM_PROFILE?.trim();
  if (!id) return {};
  const { theme } = readProfile(id, root);
  const directory = resolve(root, 'oem', id);
  const asset = file => {
    if (!file) return undefined;
    if (!/^[^/\\:]+\.(png|webp)$/.test(file)) throw new Error('OEM 图片必须是 profile 目录中的 PNG 或 WebP');
    return resolve(directory, file);
  };
  return { directory, logo: asset(theme.brandLogo?.file), background: asset(theme.background?.mobile ?? theme.background?.desktop) };
}

module.exports = { mobileBrandJson, mobileMedia, fingerprint };
