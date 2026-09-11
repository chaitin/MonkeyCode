const normalize = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '')
const absolute = (path: string) => path.startsWith('/') || /^[a-z]:\//i.test(path)

/** Return a workspace-relative path; external files never become navigable ancestors. */
export function workspaceRelativePath(path: string, cwd: string): string | null {
  if (path.includes('\0')) return null
  let value = normalize(path)
  if (absolute(path.replaceAll('\\', '/'))) {
    const root = normalize(cwd)
    const windows = /^[a-z]:/i.test(root) || root.startsWith('//')
    const target = windows ? value.toLowerCase() : value
    const base = windows ? root.toLowerCase() : root
    if (target === base) return ''
    if (!target.startsWith(base + '/') || (!root && cwd !== '/')) return null
    value = value.slice(root.length + 1)
  }
  const parts: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

export const parentDirectory = (path: string) => path.split('/').slice(0, -1).join('/')
export const workspaceName = (cwd: string) => normalize(cwd).split('/').at(-1) || cwd
export const workspaceAbsolutePath = (path: string, cwd: string) => absolute(path.replaceAll('\\', '/')) ? path : `${normalize(cwd)}/${path}`

export function workspaceBreadcrumbs(path: string, cwd: string) {
  const relative = workspaceRelativePath(path, cwd)
  if (relative === null) return null
  const parts = relative.split('/').filter(Boolean)
  return [{ label: workspaceName(cwd), path: '' }, ...parts.map((label, index) => ({ label, path: parts.slice(0, index + 1).join('/') }))]
}
