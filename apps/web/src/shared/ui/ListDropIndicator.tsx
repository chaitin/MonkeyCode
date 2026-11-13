/**
 * [INPUT]: 依赖排序落点与 list-reorder.css。
 * [OUTPUT]: 提供列表项前后插入位置的装饰标记。
 * [POS]: 配合 useListReorder 展示落点，不执行移动或保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import './list-reorder.css'

export function ListDropIndicator({ placement }: { placement: 'before' | 'after' | undefined }) {
  return placement ? <span className="list-drop-indicator" data-placement={placement} aria-hidden="true" /> : null
}
