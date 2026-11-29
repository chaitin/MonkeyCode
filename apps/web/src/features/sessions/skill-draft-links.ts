// 会话只是跳转位置；同一账号、工作区和包路径才标识一份本机草稿。
export interface DraftLink { session: string; name: string; dir: string; workspace?: string }
const key = (scope: string, version: number) => 'skill-draft-links.v' + version + '.' + scope
const packageDir = /^skill-drafts\/[a-zA-Z0-9][\w-]{0,63}$/
export function readDraftLinks(scope: string): DraftLink[] {
  try {
    const rows: unknown = JSON.parse(window.localStorage.getItem(key(scope, 2)) ?? window.localStorage.getItem(key(scope, 1)) ?? '[]')
    return Array.isArray(rows) ? rows.filter(x => x && typeof x.session === 'string' && typeof x.name === 'string' && typeof x.dir === 'string' && packageDir.test(x.dir) && (x.workspace === undefined || typeof x.workspace === 'string')).slice(-40) : []
  } catch { return [] }
}
function workspaceKey(cwd: string) {
  const path = cwd.replaceAll('\\', '/').replace(/\/+$/, '') || '/'
  return /^[a-z]:/i.test(path) || path.startsWith('//') ? path.toLowerCase() : path
}
type Probe = (session: string, path: string, refresh: boolean) => Promise<{ status: string; kind?: string }>
const pending = new Map<string, symbol>()

// 历史文件记录是检查线索，不是文件存在的证明。断线、无权或迟到的响应均不改动缓存。
export async function reconcileDraft(scope: string, cwd: string, session: string, dir: string, canLink: boolean, probe: Probe, signal: AbortSignal) {
  if (!scope || !packageDir.test(dir) || signal.aborted) return
  const workspace = cwd ? workspaceKey(cwd) : ''
  const identity = JSON.stringify([scope, workspace, workspace ? '' : session, dir])
  const ticket = Symbol()
  pending.set(identity, ticket)
  try {
    const result = await probe(session, dir + '/SKILL.md', true)
    if (signal.aborted || pending.get(identity) !== ticket) return
    const present = result.status === 'resolved' && result.kind === 'file'
    if (!present && result.status !== 'missing') return
    if (present && (!canLink || !workspace)) return true
    const old = readDraftLinks(scope)
    // v1 缺少工作区。只能依据其原会话认领，不能按同名目录猜测。
    const matches = (link: DraftLink) => link.dir === dir && (link.workspace ? link.workspace === workspace : link.session === session)
    const next = old.filter(link => !matches(link))
    if (present) {
      const previous = old.find(link => matches(link) && link.workspace)
      if (previous && next.length === old.length - 1) return true
      next.push(previous ?? { workspace, session, dir, name: dir.slice('skill-drafts/'.length) })
    }
    if (present || next.length !== old.length) {
      window.localStorage.setItem(key(scope, 2), JSON.stringify(next.slice(-40)))
      window.dispatchEvent(new window.Event('skill-draft-links'))
    }
    return present
  } catch { return undefined }
  finally { if (pending.get(identity) === ticket) pending.delete(identity) }
}
