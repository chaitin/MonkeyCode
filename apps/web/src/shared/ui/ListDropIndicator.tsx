import './list-reorder.css'

export function ListDropIndicator({ placement }: { placement: 'before' | 'after' | undefined }) {
  return placement ? <span className="list-drop-indicator" data-placement={placement} aria-hidden="true" /> : null
}
