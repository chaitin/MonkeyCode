/**
 * [INPUT]: 依赖工作区根路径、相对路径与 file URI 字符串。
 * [OUTPUT]: 提供跨平台路径换算、文档图片定位、目录名称与面包屑。临时文件保留来源根。
 * [POS]: 界面路径展示的纯函数；实际文件访问仍由目标 runtime 校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const normalize = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '')
const absolute = (path: string) => path.startsWith('/') || /^[a-z]:\//i.test(path)

/** Return a workspace-relative path; external files never become navigable ancestors. */
/** 消息里附件的引用是 file: URI；先拆成路径再按常规解析，否则面包屑会显示编码串 */
function fromFileUri(path: string): string {
  if (path.startsWith('@temporary/')) {
    const parts = path.slice('@temporary/'.length).split('/')
    try {
      const root = decodeURIComponent(parts.shift() ?? '').replaceAll('\\', '/')
      if (absolute(root) && parts.length && parts.every(part => part && part !== '.' && part !== '..')) return root.replace(/\/$/, '') + '/' + parts.join('/')
    } catch { /* 无效引用保留原文，由执行设备拒绝。 */ }
    return path
  }
  if (!path.startsWith('file:')) return path
  try {
    const url = new URL(path)
    let decoded = decodeURIComponent(url.pathname)
    if (/^\/[a-z]:/i.test(decoded)) decoded = decoded.slice(1)
    return url.hostname ? `//${url.hostname}${decoded}` : decoded
  } catch {
    return path
  }
}

export function workspaceRelativePath(path: string, cwd: string): string | null {
  if (path.includes('\0')) return null
  const resolved = fromFileUri(path)
  let value = normalize(resolved)
  if (absolute(resolved.replaceAll('\\', '/'))) {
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

/** 图片相对于文档目录。仅执行设备能判定绝对路径是否可读。 */
export function workspaceDocumentImagePath(documentPath: string, reference: string): string | null {
  const location = reference.split(/[?#]/, 1)[0]
  if (location.startsWith('file:')) return location
  let path: string
  try { path = decodeURIComponent(location).replaceAll('\\', '/') } catch { return null }
  if (!path || path.startsWith('//')) return null
  if (absolute(path)) return path
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) return null

  const file = normalize(documentPath.startsWith('file:') ? fromFileUri(documentPath) : documentPath)
  const directory = file.slice(0, file.lastIndexOf('/') + 1)
  if (absolute(file)) return directory + path
  // 远程临时文件引用的前两段标识受限根，不能参与相对目录回退。
  const root = directory.match(/^@temporary\/[^/]+\//)?.[0] ?? ''
  const relative = workspaceRelativePath(directory.slice(root.length) + path, '')
  return relative ? root + relative : null
}

export const workspaceName = (cwd: string) => normalize(cwd).split('/').at(-1) || cwd
export function workspaceAbsolutePath(path: string, cwd: string): string {
  const resolved = fromFileUri(path)
  return absolute(resolved.replaceAll('\\', '/')) || !cwd ? resolved : `${normalize(cwd)}/${resolved}`
}

export function workspaceBreadcrumbs(path: string, cwd: string) {
  const relative = workspaceRelativePath(path, cwd)
  if (relative === null) return null
  const parts = relative.split('/').filter(Boolean)
  return [{ label: workspaceName(cwd), path: '' }, ...parts.map((label, index) => ({ label, path: parts.slice(0, index + 1).join('/') }))]
}
