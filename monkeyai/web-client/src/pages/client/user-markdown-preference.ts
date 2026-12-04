import { useSyncExternalStore } from "react"

const key = "monkeyai.web.renderUserMarkdown"
const changed = "monkeyai:user-markdown-change"
let fallback = true

function current() {
  try {
    return localStorage.getItem(key) !== "false"
  } catch {
    return fallback
  }
}
function subscribe(notify: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key === key || e.key === null) notify()
  }
  window.addEventListener("storage", onStorage)
  window.addEventListener(changed, notify)
  return () => {
    window.removeEventListener("storage", onStorage)
    window.removeEventListener(changed, notify)
  }
}
export function useUserMarkdown() {
  return useSyncExternalStore(subscribe, current)
}
export function setUserMarkdown(enabled: boolean) {
  fallback = enabled
  try {
    localStorage.setItem(key, String(enabled))
  } catch {
    /* 无持久存储时，本页仍可切换。 */
  }
  window.dispatchEvent(new Event(changed))
}
