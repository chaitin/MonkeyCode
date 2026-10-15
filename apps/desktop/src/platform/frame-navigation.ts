/**
 * [INPUT]: 依赖导航事件的 frame 身份、目标 URL 与取消接口。
 * [OUTPUT]: 提供主窗口子 frame 的默认导航保护。
 * [POS]: 平台的默认导航策略；HTML 与 Office 预览用显式 allow 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 文件预览子 frame 只保留 srcdoc，不允许导航到网络或宿主页面。 */
export function preventPreviewNavigation(event: { isMainFrame: boolean; url: string; preventDefault(): void }): void {
  if (!event.isMainFrame && !/^about:(?:blank|srcdoc)(?:[#?]|$)/.test(event.url)) event.preventDefault()
}
