/**
 * [INPUT]: 可滚动 DOM 元素及其 scroll 事件。
 * [OUTPUT]: 滚动期间设置 data-scrolling，停止 600ms 后清除；返回监听与定时器清理函数。
 * [POS]: 文件树与对话正文共用的滚动条显隐行为；不改变滚动位置或布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function observeScrollActivity(element: HTMLElement): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const scroll = () => {
    element.dataset.scrolling = 'true'
    clearTimeout(timer)
    timer = setTimeout(() => { delete element.dataset.scrolling }, 600)
  }
  element.addEventListener('scroll', scroll, { passive: true })
  return () => { element.removeEventListener('scroll', scroll); clearTimeout(timer); delete element.dataset.scrolling }
}
