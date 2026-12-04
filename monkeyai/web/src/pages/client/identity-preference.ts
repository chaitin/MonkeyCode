import { useSyncExternalStore } from "react"

const key = "monkeyai.web.hide-identity"
export function maskName(name: string) {
  return (Array.from(name.trim())[0] ?? "") + "***"
}
export function maskEmail(email: string) {
  const at = email.indexOf("@")
  return at > 0
    ? maskName(email.slice(0, at)) + email.slice(at)
    : maskName(email)
}

let fallback = false
let memoryOnly = false
function snapshot() {
  if (memoryOnly) return fallback
  try {
    return localStorage.getItem(key) === "1"
  } catch {
    return fallback
  }
}
function subscribe(onChange: () => void) {
  window.addEventListener(key, onChange)
  window.addEventListener("storage", onChange)
  return () => {
    window.removeEventListener(key, onChange)
    window.removeEventListener("storage", onChange)
  }
}
function update(value: boolean) {
  fallback = value
  try {
    localStorage.setItem(key, value ? "1" : "0")
    memoryOnly = false
  } catch {
    memoryOnly = true
  }
  window.dispatchEvent(new Event(key))
}
export function useIdentityPreference() {
  return [useSyncExternalStore(subscribe, snapshot), update] as const
}
