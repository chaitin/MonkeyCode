const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const ota = require('./ota-source.cjs')

/** 前端/主进程消费的规范化值；桌面与手机共用同一份形状。 */
function brandConstants(data) {
  return {
    id: data.id,
    names: { 'zh-CN': data.names.zh, 'en-US': data.names.en },
    // Linux .desktop 的 Comment 是应用菜单副标题；现网文案与 tagline 不一致，单独保留。
    comment: { zh: data.comment?.zh ?? '', en: data.comment?.en ?? '' },
    team: { zh: data.team?.zh ?? '', en: data.team?.en ?? '' },
    accent: data.theme.accent ?? null,
    hasBrandLogo: !!data.theme.brandLogo,
    ...(data.theme.forceColorTheme ? { forceColorTheme: data.theme.forceColorTheme } : {}),
    allowUserAccent: data.theme.allowUserAccent !== false,
    allowUserBackground: data.theme.allowUserBackground !== false,
    acceptBrandOverride: data.server?.acceptBrandOverride === true,
    allowCustomUrl: data.server?.allowCustomUrl === true,
    serverUrl: data.server?.url ?? null,
    updateUrl: ota.normalizeProfileUrl(data.update?.url),
    background: data.theme.background ? { opacity: data.theme.background.opacity ?? 25, blur: data.theme.background.blur ?? 3, hasImage: true } : null,
  }
}

function readProfile(id, root = resolve(__dirname, '..')) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error('OEM profile 标识无效')
  return JSON.parse(readFileSync(resolve(root, 'oem', id, 'brand.json'), 'utf8'))
}

function profileConstants(id, root) { return brandConstants(readProfile(id, root)) }

module.exports = { profileConstants, brandConstants, readProfile }
