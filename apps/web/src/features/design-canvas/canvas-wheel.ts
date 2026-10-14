const NATIVE_WHEEL_TARGETS = 'input, textarea, select, button, a[href], form, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="menu"], [role="listbox"], [role="toolbar"], [role="slider"]'

export function canHandleCanvasWheel(target: EventTarget | null, viewport: Element): boolean {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  // Portals bubble through the React tree even when their DOM is outside the viewport.
  if (!element || !viewport.contains(element)) return false
  if (element === viewport) return true
  // Screen-space panels are siblings of the world, not canvas gesture surfaces.
  const world = element.closest('.design-canvas-world')
  if (world?.parentElement !== viewport) return false

  const view = viewport.ownerDocument.defaultView!
  for (let current: Element | null = element; current && current !== viewport; current = current.parentElement) {
    if (current.matches(NATIVE_WHEEL_TARGETS)) return false
    const style = view.getComputedStyle(current)
    // Keep scroll ownership at both edges, including when content currently fits.
    if ([style.overflow, style.overflowX, style.overflowY].some(value => /\b(auto|scroll)\b/.test(value))) return false
  }
  return true
}
