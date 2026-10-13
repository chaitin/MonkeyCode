/**
 * [INPUT]: 依赖遮挡判断结果、宿主诊断契约与调用方注入的日志发送函数。
 * [OUTPUT]: 提供 createNativeViewportReporter，去重记录状态变化，失败后允许下一次测量重试。
 * [POS]: workspace 原生视口的诊断适配器；只提取结构和几何，不读取页面内容或地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserBounds, NativeViewportDiagnostic, NativeViewportSurface, NativeViewportVisibility } from '@monkeyai/host-bridge'
import type { NativeViewportObstruction } from './native-viewport'

const MAX_ELEMENT_PATH_DEPTH = 16

function elementPath(element: HTMLElement): string {
  const parts: string[] = []
  for (let node: HTMLElement | null = element; node && parts.length < MAX_ELEMENT_PATH_DEPTH; node = node.parentElement) {
    let index = 1
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) index++
    parts.unshift(`${node.localName}:nth-child(${index})`)
  }
  return parts.join(' > ')
}

function rect(value: BrowserBounds): BrowserBounds {
  return { x: value.x, y: value.y, width: value.width, height: value.height }
}

/** 每轮挂载独立编号；重复 DOM 变化不重复记日志，也不持有已移除的遮挡节点。 */
export function createNativeViewportReporter(surface: NativeViewportSurface, send?: (diagnostic: NativeViewportDiagnostic) => Promise<void>) {
  const viewportId = crypto.randomUUID()
  const elements = new WeakMap<HTMLElement, number>()
  let nextElementId = 0, generation = 0, previous = ''
  return (state: NativeViewportVisibility, viewport: BrowserBounds, obstruction: NativeViewportObstruction | null, snapshotReady: boolean) => {
    if (!send) return
    let elementId = 0
    if (obstruction) {
      elementId = elements.get(obstruction.element) ?? ++nextElementId
      elements.set(obstruction.element, elementId)
    }
    const key = JSON.stringify([state, elementId, obstruction?.reason, snapshotReady])
    if (key === previous) return
    previous = key
    const operation = ++generation
    let detail: NativeViewportDiagnostic['obstruction'] = null
    if (obstruction) {
      const { element, reason, bounds, overlap, style } = obstruction
      detail = {
        reason,
        element: { instance: elementId, tag: element.localName, role: element.getAttribute('role') || null, slot: element.getAttribute('data-slot') || null, path: elementPath(element) },
        bounds: rect(bounds), overlap: rect(overlap),
        style: { opacity: style.opacity || '1', visibility: style.visibility || 'visible', display: style.display || 'block', pointerEvents: style.pointerEvents || 'auto', zIndex: style.zIndex || 'auto' },
        inert: !!element.closest('[inert]'), open: element.hasAttribute('data-open'), closed: element.hasAttribute('data-closed'),
      }
    }
    // 只有当前发送失败才解除去重；旧请求失败不能覆盖新状态，包括 A → B → A。
    const failed = () => { if (operation === generation) previous = '' }
    // 日志失败不影响预览；下一次测量重试，不启动独立重试循环。
    try { void send({ viewportId, surface, state, viewport: rect(viewport), snapshotReady, obstruction: detail }).catch(failed) } catch { failed() }
  }
}
