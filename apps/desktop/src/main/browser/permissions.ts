/**
 * [INPUT]: 依赖 Electron 网站权限回调、原生对话框、设备偏好、语言选择与网站权限词表。
 * [OUTPUT]: 提供 installBrowserPermissions 与 forgetBrowserPermissions，按账号保存或重置网站权限；重置使在途询问失效。
 * [POS]: 内置浏览器的网站权限边界；页面申请时询问，撤销页面归属后不应用迟到选择。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, dialog, type Session, type WebContents } from 'electron'
import { browserOrigin } from '@monkeyai/protocol/browser'
import { readPrefs, writePrefsPatch } from '../prefs'
import { resolveLocale } from '../locale'
import { permissionPrompt } from './permission-copy'

const automatic = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write'])
const revisions = new Map<string, number>()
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
      const locale = resolveLocale(readPrefs().locale, app.getLocale())
      decision = dialog.showMessageBox({
        type: 'question', defaultId: 1, cancelId: 1, noLink: true,
        ...permissionPrompt(locale, origin, kinds),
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
