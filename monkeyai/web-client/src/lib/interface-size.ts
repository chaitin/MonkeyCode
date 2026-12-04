const key = "monkeyai.client.interface-size"
export const sizes = [85, 90, 95, 100, 110, 120] as const
export type InterfaceSize = (typeof sizes)[number]

export function readInterfaceSize(): InterfaceSize {
  try {
    const stored = Number(localStorage.getItem(key))
    return sizes.find((size) => size === stored) ?? 100
  } catch {
    return 100
  }
}

function apply(size: InterfaceSize) {
  const style = document.documentElement.style
  style.setProperty("--workspace-scale", String(size / 100))
}

export function saveInterfaceSize(size: InterfaceSize) {
  apply(size)
  try {
    localStorage.setItem(key, String(size))
  } catch {
    /* 本次使用仍生效。 */
  }
}

export function observeInterfaceSize(onChange: (size: InterfaceSize) => void) {
  const sync = (e: StorageEvent) => {
    if (e.storageArea === localStorage && (e.key === key || e.key === null))
      onChange(readInterfaceSize())
  }
  window.addEventListener("storage", sync)
  return () => window.removeEventListener("storage", sync)
}

export function initInterfaceSize() {
  apply(readInterfaceSize())
  return observeInterfaceSize(apply)
}
