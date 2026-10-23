/**
 * [INPUT]: 依赖 Electron 网站权限回调、原生对话框、设备偏好与语言选择。
 * [OUTPUT]: 提供 installBrowserPermissions 与 forgetBrowserPermissions，按账号保存或重置网站权限；重置使在途询问失效。
 * [POS]: 内置浏览器的网站权限边界；页面申请时询问，撤销页面归属后不应用迟到选择。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, dialog, type Session, type WebContents } from 'electron'
import { browserOrigin } from '@monkeyai/protocol/browser'
import { readPrefs, writePrefsPatch } from '../prefs'
import { resolveLocale } from '../locale'

const automatic = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write'])
const revisions = new Map<string, number>()
const names: Record<string, string> = { 'media:audio': '麦克风', 'media:video': '摄像头', 'media:unknown': '摄像头或麦克风', geolocation: '位置信息', notifications: '通知', 'clipboard-read': '剪贴板读取', 'display-capture': '屏幕共享', midi: 'MIDI 设备', midiSysex: 'MIDI 设备控制', 'local-fonts': '本机字体', 'openExternal': '打开外部应用' }
function choices(): Record<string, boolean> {
  const value = readPrefs().browserSitePermissions
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, boolean> : {}
}
const keyFor = (accountId: string, origin: string, permission: string) => JSON.stringify([accountId, origin, permission])

export function forgetBrowserPermissions(accountId: string): void {
  revisions.set(accountId, (revisions.get(accountId) ?? 0) + 1)
  const next = choices()
  for (const key of Object.keys(next)) {
    try { if (JSON.parse(key)[0] === accountId) delete next[key] } catch { delete next[key] }
  }
  writePrefsPatch({ browserSitePermissions: next })
}

export function installBrowserPermissions(session: Session, accountId: string, owns: (contents: WebContents) => boolean): void {
  const pending = new Map<string, Promise<boolean>>()
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (!contents || !owns(contents)) return false
    let origin: string
    try { origin = browserOrigin(requestingOrigin) } catch { return false }
    if (automatic.has(permission)) return true
    const kind = permission === 'media' ? 'media:' + (details.mediaType ?? 'unknown') : permission
    return choices()[keyFor(accountId, origin, kind)] === true
  })
  session.setPermissionRequestHandler((contents, permission, respond, details) => {
    if (!owns(contents)) { respond(false); return }
    let origin: string
    try { origin = browserOrigin(details.requestingUrl || contents.getURL()) } catch { respond(false); return }
    if (automatic.has(permission)) { respond(true); return }
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes ?? [] : []
    const kinds = permission === 'media' ? (mediaTypes.length ? mediaTypes : ['unknown']).map(type => 'media:' + type) : [permission]
    const keys = kinds.map(kind => keyFor(accountId, origin, kind)), stored = choices()
    if (keys.some(key => stored[key] === false)) { respond(false); return }
    if (keys.every(key => stored[key] === true)) { respond(true); return }
    const revision = revisions.get(accountId) ?? 0
    const identity = JSON.stringify([revision, keys.slice().sort()]), url = contents.getURL()
    const current = () => (revisions.get(accountId) ?? 0) === revision && owns(contents) && !contents.isDestroyed() && contents.getURL() === url
    let decision = pending.get(identity)
    if (!decision) {
      const chinese = resolveLocale(readPrefs().locale, app.getLocale()) === 'zh-CN'
      decision = dialog.showMessageBox({ type: 'question', buttons: chinese ? ['允许', '不允许'] : ['Allow', 'Deny'], defaultId: 1, cancelId: 1, noLink: true,
        message: chinese ? origin + ' 申请网站权限' : origin + ' requests website permissions',
        detail: (chinese ? kinds.map(kind => names[kind] ?? kind).join('、') + '\n此选择将按当前账号和网站保存。' : kinds.join(', ') + '\nRemembered for this account and website.'),
      }).then(result => {
        if (!current()) return false
        const allowed = result.response === 0, next = choices()
        for (const key of keys) next[key] = allowed
        writePrefsPatch({ browserSitePermissions: next })
        return allowed
      }).catch(() => false).finally(() => { pending.delete(identity) })
      pending.set(identity, decision)
    }
    void decision.then(allowed => respond(allowed && current()))
  })
}
