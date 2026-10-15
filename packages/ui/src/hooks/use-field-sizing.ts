/**
 * [INPUT]: 依赖 React ref 生命周期、textarea 尺寸、输入和字体事件。
 * [OUTPUT]: 提供 useFieldSizing；旧浏览器按内容调整高度并恢复滚动位置。
 * [POS]: 共享 textarea 的兼容补充；现代浏览器继续使用原生 CSS。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useLayoutEffect, useRef, type Ref } from 'react'

/** 仅在原生 field-sizing 缺失时按内容增高。 */
export function useFieldSizing(ref: Ref<HTMLTextAreaElement> | undefined, value: unknown, defaultValue: unknown, className: string | undefined) {
  const local = useRef<HTMLTextAreaElement | null>(null)
  const attach = useCallback((node: HTMLTextAreaElement | null) => {
    local.current = node
    const cleanup = typeof ref === 'function' ? ref(node) : undefined
    if (ref && typeof ref !== 'function') ref.current = node
    return () => {
      local.current = null
      if (typeof cleanup === 'function') cleanup()
      else if (typeof ref === 'function') ref(null)
      else if (ref) ref.current = null
    }
  }, [ref])

  useLayoutEffect(() => {
    if (globalThis.CSS?.supports?.('field-sizing', 'content')) return
    const node = local.current
    if (!node || !node.classList.contains('field-sizing-content')) return
    const previous = node.style.getPropertyValue('--legacy-field-height')
    let width = -1, frame = 0, disposed = false
    const fit = () => {
      if (disposed || !node.isConnected || !node.clientWidth) return
      const scrolls: Array<[Element, number, number]> = []
      for (let parent: Element | null = node; parent; parent = parent.parentElement) scrolls.push([parent, parent.scrollTop, parent.scrollLeft])
      const style = getComputedStyle(node)
      node.style.setProperty('--legacy-field-height', '0px')
      const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
      const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      node.style.setProperty('--legacy-field-height', `${node.scrollHeight + (style.boxSizing === 'border-box' ? border : -padding)}px`)
      for (const [parent, top, left] of scrolls) { parent.scrollTop = top; parent.scrollLeft = left }
    }
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      if (node.clientWidth === width) return
      width = node.clientWidth
      reset()
    }) : null
    const reset = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit) }
    resize?.observe(node)
    node.addEventListener('input', fit)
    const form = node.form
    form?.addEventListener('reset', reset)
    document.fonts?.addEventListener('loadingdone', fit)
    fit()
    return () => {
      disposed = true
      resize?.disconnect()
      cancelAnimationFrame(frame)
      node.removeEventListener('input', fit)
      form?.removeEventListener('reset', reset)
      document.fonts?.removeEventListener('loadingdone', fit)
      if (previous) node.style.setProperty('--legacy-field-height', previous)
      else node.style.removeProperty('--legacy-field-height')
    }
  }, [value, defaultValue, className])
  return attach
}
