// 设置是覆盖层；创作仍属于当前项目、首页选中的目录或原会话。
export function skillChatDestination(location: {pathname: string; search: string; hash?: string; state?: Record<string, unknown> | null}, skillScope?: string) {
  const keep = location.pathname === '/' || /^\/(projects|sessions)\/[^/]+\/?$/.test(location.pathname)
  const params = new URLSearchParams(keep ? location.search : '')
  params.delete('settings')
  params.set('compose', 'skill')
  const state = { ...(keep ? location.state : {}), skillScope }
  Reflect.deleteProperty(state, 'settingsOverlay')
  return { to: { pathname: keep ? location.pathname : '/', search: params.toString(), hash: keep ? location.hash : '' }, options: { replace: true, state } }
}
