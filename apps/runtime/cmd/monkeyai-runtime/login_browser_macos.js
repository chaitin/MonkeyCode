/**
 * [INPUT]: 从 stdin 读取本次授权链接与可选应用标识，依赖 NSWorkspace 的协议处理应用。
 * [OUTPUT]: list 返回应用标识、显示名和默认状态；open 重新查询后用匹配的应用打开链接。
 * [POS]: macOS 登录浏览器的系统接口。菜单、文案与焦点由登录页面提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
ObjC.import('AppKit')

function candidatesForURL(url) {
  const workspace = $.NSWorkspace.sharedWorkspace
  const preferred = workspace.URLForApplicationToOpenURL(url)
  const apps = workspace.URLsForApplicationsToOpenURL(url)
  const candidates = []
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i)
    const id = app.path.js
    candidates.push({ id, name: $.NSFileManager.defaultManager.displayNameAtPath(id).js, isDefault: app.isEqual(preferred) })
  }
  return candidates.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
}

function openInApplication(url, app) {
  const urls = $.NSArray.arrayWithObject(url)
  let finished = false
  let failed = false
  $.NSWorkspace.sharedWorkspace.openURLsWithApplicationAtURLConfigurationCompletionHandler(
    urls, app, $.NSWorkspaceOpenConfiguration.configuration, (_application, error) => {
      failed = Boolean(ObjC.unwrap(error))
      finished = true
    })
  while (!finished) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05))
  if (failed) throw new Error('login_browser_open_failed')
}

function run([operation]) {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const request = JSON.parse($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding).js)
  if (typeof request.url !== 'string' || request.url.length > 65536) throw new Error('invalid_login_url')
  const url = $.NSURL.URLWithString(request.url)
  if (!['https', 'http'].includes(url.scheme.js) || !url.host.js) throw new Error('invalid_login_url')
  const candidates = candidatesForURL(url)
  if (operation === 'list') {
    // 同名安装显示各自路径，名称不用于识别应用。
    return JSON.stringify(candidates.map(item => candidates.some(other => other.id !== item.id && other.name === item.name)
      ? { ...item, name: item.name + ' — ' + item.id } : item))
  }
  const selected = candidates.find(item => item.id === request.id)
  if (operation !== 'open' || !selected) throw new Error('invalid_login_browser')
  openInApplication(url, $.NSURL.fileURLWithPath(selected.id))
}
