/**
 * [INPUT]: 依赖有序 ID、移动约束、保存回调与 React 拖放事件。
 * [OUTPUT]: 提供 useListReorder，统一拖放、键盘排序与插入标记属性。
 * [POS]: 共享列表交互；仅向调用方报告移动意图，不持久化顺序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react'

interface Options {
  ids: readonly string[]
  disabled?: boolean
  canMove?(id: string): boolean
  onMove(id: string, beforeId: string | null): void
}

/** 原生列表排序：业务提供顺序和移动约束，保存与错误处理由 onMove 负责。 */
export function useListReorder({ ids, disabled = false, canMove = () => true, onMove }: Options) {
  const [dragging, setDragging] = useState<string | null>(null)
  const active = useRef<string | null>(null)
  // undefined 没有落点；null 插到末尾；字符串插到对应项之前。
  const [before, setBefore] = useState<string | null | undefined>(undefined)
  const handles = useRef(new Map<string, HTMLElement>())
  const reset = () => { active.current = null; setDragging(null); setBefore(undefined) }
  const movable = (id: string) => !disabled && ids.includes(id) && canMove(id)
  const changesOrder = (id: string, beforeId: string | null) => {
    const index = ids.indexOf(id)
    return movable(id) && (beforeId === null || ids.includes(beforeId)) && beforeId !== id && beforeId !== (ids[index + 1] ?? null)
  }
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !active.current) return false
    event.preventDefault()
    event.stopPropagation()
    reset()
    return true
  }
  const dragOver = (event: DragEvent, beforeId: string | null) => {
    const id = active.current
    if (!id || disabled) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setBefore(changesOrder(id, beforeId) ? beforeId : undefined)
  }
  const drop = (event: DragEvent, beforeId: string | null) => {
    const id = active.current
    if (!id) return
    event.preventDefault()
    event.stopPropagation()
    const changed = changesOrder(id, beforeId)
    reset()
    if (changed) onMove(id, beforeId)
  }
  const itemDestination = (event: DragEvent<HTMLElement>, id: string) => {
    // 侧栏的拖动手柄是项目标题，落点容器还包含展开的子会话。
    const bounds = (handles.current.get(id) ?? event.currentTarget).getBoundingClientRect()
    return (event.clientY ?? bounds.top) <= bounds.top + bounds.height / 2 ? id : ids[ids.indexOf(id) + 1] ?? null
  }
  const listDestination = (event: DragEvent) => ids.find(id => {
    const handle = handles.current.get(id)
    return handle && event.clientY < handle.getBoundingClientRect().top
  }) ?? null

  return {
    reset,
    placement(id: string): 'before' | 'after' | undefined {
      if (!dragging || before === undefined || !changesOrder(dragging, before)) return undefined
      return before === id ? 'before' : before === null && id === ids.at(-1) ? 'after' : undefined
    },
    listProps: {
      onDragOver: (event: DragEvent) => dragOver(event, listDestination(event)),
      onDrop: (event: DragEvent) => drop(event, listDestination(event)),
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setBefore(undefined)
      },
      onKeyDown: (event: KeyboardEvent) => { escape(event) },
    },
    itemProps: (id: string) => ({
      'data-reorder-item': id,
      'data-dragging': dragging === id || undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => dragOver(event, itemDestination(event, id)),
      onDrop: (event: DragEvent<HTMLElement>) => drop(event, itemDestination(event, id)),
    }),
    handleProps: (id: string) => ({
      ref: (element: HTMLElement | null) => { if (element) handles.current.set(id, element); else handles.current.delete(id) },
      draggable: movable(id),
      'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
      onDragStart: (event: DragEvent) => {
        if (!movable(id)) { event.preventDefault(); return }
        active.current = id
        setDragging(id)
        setBefore(undefined)
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', id)
      },
      onDragEnd: reset,
      onKeyDown: (event: KeyboardEvent) => {
        if (escape(event) || !event.altKey || !movable(id)) return
        const index = ids.indexOf(id)
        if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); onMove(id, ids[index - 1]) }
        if (event.key === 'ArrowDown' && index < ids.length - 1) { event.preventDefault(); onMove(id, ids[index + 2] ?? null) }
      },
    }),
  }
}
