/**
 * [INPUT]: 依赖 Electron 22 的 session 请求拦截与 WebContents 生命周期。
 * [OUTPUT]: 按 contentsId 合并 frame 规则，允许 Office 的同源 frame。
 * [POS]: 每个 session 只安装一个 onBeforeRequest；销毁页面时移除对应规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isAllowedPreviewFrame } from '../../../desktop/src/platform/frame-navigation'
import { webContents, type Session } from 'electron'

type Allow = ((url: string) => boolean) | undefined
const sessions = new WeakMap<Session, Map<number, Allow>>()

export function protectFrames(contentsId: number, allow?: (url: string) => boolean): void {
  const contents = webContents.fromId(contentsId)
  if (!contents) return
  let rules = sessions.get(contents.session)
  if (!rules) {
    rules = new Map()
    sessions.set(contents.session, rules)
    const current = rules
    contents.session.webRequest.onBeforeRequest((request, callback) => {
      if (request.resourceType !== 'subFrame') { callback({}); return }
      const id = request.webContentsId
      const candidates = typeof id === 'number' && id > 0 ? current.has(id) ? [current.get(id)] : [] : [...current.values()]
      let permitted = true
      try { permitted = candidates.every(rule => (rule ?? isAllowedPreviewFrame)(request.url)) } catch { permitted = false }
      callback({ cancel: !permitted })
    })
  }
  rules.set(contentsId, allow)
  const current = rules
  contents.once('destroyed', () => current.delete(contentsId))
}
