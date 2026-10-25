// beui.dev/components/motion/color-picker — gesture helpers used by the picker.
export const TOUCH_GESTURE_CLASS = 'select-none [-webkit-touch-callout:none]'

export function capturePointer(element: Element, pointerId: number) {
  try { element.setPointerCapture(pointerId) } catch {
    // A touch may already have been claimed by the platform.
  }
}

export function releasePointer(element: Element, pointerId: number) {
  try {
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
  } catch {
    // The browser may already have released a stale pointer.
  }
}
