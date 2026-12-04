import { useLayoutEffect, useState } from "react"
import { customAccentVars } from "./custom-accent"

export const accents = {
  ink: "墨色",
  clay: "陶土",
  green: "绿色",
  teal: "青色",
  blue: "蓝色",
  indigo: "靛蓝",
  purple: "紫色",
  pink: "粉色",
} as const
export type Accent = keyof typeof accents | "custom"
const key = "monkeyai.client.accent"
const defaults = { accent: "ink" as Accent, color: "#7C3AED" }
function read() {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null")
    if (
      v &&
      (Object.hasOwn(accents, v.accent) || v.accent === "custom") &&
      /^#[0-9a-f]{6}$/i.test(v.color)
    )
      return { accent: v.accent as Accent, color: String(v.color) }
  } catch {
    /* 保留默认配色。 */
  }
  return defaults
}
export function useAccentPreference() {
  const [pref, setPref] = useState(read)
  useLayoutEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === key || e.key === null) setPref(read())
    }
    window.addEventListener("storage", sync)
    return () => window.removeEventListener("storage", sync)
  }, [])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.accent = pref.accent
    if (pref.accent !== "custom") return
    for (const dark of [false, true]) {
      for (const [name, hex] of Object.entries(
        customAccentVars(pref.color, dark)
      )) {
        root.style.setProperty(
          name + (dark ? "-dark" : "-light") + "-custom",
          [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(" ")
        )
      }
    }
  }, [pref])
  return {
    ...pref,
    setAccent(accent: Accent, color = pref.color) {
      const next = { accent, color }
      setPref(next)
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        /* 本次会话仍然生效。 */
      }
    },
  }
}
