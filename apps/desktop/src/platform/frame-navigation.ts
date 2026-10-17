/**
 * [INPUT]: 依赖导航事件的 frame 身份、目标 URL 与取消接口。
 * [OUTPUT]: 提供共享子 frame 地址判定与现代导航事件保护。
 * [POS]: 平台的默认导航策略；HTML 与 Office 预览用显式 allow 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function isAllowedPreviewFrame(url: string): boolean {
  return /^about:(?:blank|srcdoc)(?:[#?]|$)/.test(url)
}

/** 文件预览子 frame 只保留 srcdoc，不允许导航到网络或宿主页面。 */
export function preventPreviewNavigation(event: { isMainFrame: boolean; url: string; preventDefault(): void }): void {
  if (!event.isMainFrame && !isAllowedPreviewFrame(event.url)) event.preventDefault()
}
