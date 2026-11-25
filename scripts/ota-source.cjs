// Babel、Metro 和桌面打包共享同一更新源契约。undefined 表示未选 profile；null 表示禁止 OTA。
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

function normalizeProfileUrl(value) {
  if (typeof value !== 'string') return null
  const source = value.trim()
  if (!/^https:\/\/[^/]/i.test(source) || /[?#\\\s]/.test(source)) return null
  try {
    const url = new URL(source)
    if (url.username || url.password || /\.(?:json|ya?ml)\/?$/i.test(url.pathname)) return null
    return url.href.endsWith('/') ? url.href : url.href + '/'
  } catch { return null }
}

function profileSource(env = process.env, root = resolve(__dirname, '..')) {
  const id = env.MONKEYAI_OEM_PROFILE?.trim()
  if (!id) return undefined
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error('OEM profile 标识无效')
  const data = JSON.parse(readFileSync(resolve(root, 'oem', id, 'brand.json'), 'utf8'))
  return normalizeProfileUrl(data.update?.url)
}

module.exports = { normalizeProfileUrl, profileSource }
