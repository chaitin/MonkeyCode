/** 文件预览子 frame 只保留 srcdoc，不允许导航到网络或宿主页面。 */
export function preventPreviewNavigation(event: { isMainFrame: boolean; url: string; preventDefault(): void }): void {
  if (!event.isMainFrame && !/^about:(?:blank|srcdoc)(?:[#?]|$)/.test(event.url)) event.preventDefault()
}
