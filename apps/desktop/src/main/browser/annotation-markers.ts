/**
 * [INPUT]: 接收已保存批注及当前文档捕获线索；只将编号和几何交给隔离世界。
 * [OUTPUT]: 按文档身份恢复标记，保留多次动态画面的编号；滚动和布局变化重定位。
 * [POS]: 不以截图全像素相等判定标记有效性；不把批注正文放进第三方页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WebContents } from 'electron'
import type { BrowserAnnotation } from '@monkeyai/protocol'
import { annotationCaptureAnchor } from './annotations'
import { annotationRuntime, type AnnotationRuntime, type AnnotationGeometry } from './annotation-runtime'
type Markers = { runtime: AnnotationRuntime; groups: Map<string, AnnotationGeometry[]>; callbacks: Map<string, (id: string) => void> }
const markers = new WeakMap<WebContents, Markers>()
export async function markBrowserAnnotations(contents: WebContents, annotation: BrowserAnnotation, notify: (itemId: string) => void): Promise<boolean> {
  const anchored = annotation.items.map(item => ({ item, anchor: annotationCaptureAnchor(contents, annotation.id, item.point) }))
  if (anchored.some(value => !value.anchor)) return false
  const runtime = await annotationRuntime(contents)
  let state = markers.get(contents)
  if (state?.runtime !== runtime) {
    state = { runtime, groups: new Map(), callbacks: new Map() }
    markers.set(contents,state)
    const current = state
    runtime.onMarker = key => {
      const separator = key.indexOf(':')
      current.callbacks.get(key.slice(0,separator))?.(key.slice(separator+1))
    }
  }
  state!.groups.set(annotation.id, anchored.map(({ item, anchor }) => ({ key: annotation.id + ':' + item.id, anchor: anchor!, number: item.number, rect: item.rect, point: item.point })))
  state!.callbacks.set(annotation.id,notify)
  await runtime.marks([...state!.groups.values()].flat())
  return true
}
export async function removeBrowserAnnotationMarkers(contents: WebContents, ids: string[]) {
  const state = markers.get(contents)
  if (!state) return
  for (const id of ids) { state.groups.delete(id); state.callbacks.delete(id) }
  await state.runtime.marks([...state.groups.values()].flat())
}
