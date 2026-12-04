import { flushSync } from "react-dom"
import { useTheme } from "@/components/theme-provider"
import { themes, type Theme } from "@/lib/themes"
import { Button } from "@/components/ui/button"
import { AccentControl } from "./workspace-accent"
import { InterfaceSizeControl } from "./workspace-interface-size"

const labels: Record<Theme, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
  "century-blue": "冰川蓝",
  "textured-gray": "磨砂灰",
}

function revealTheme(event: React.MouseEvent<HTMLElement>, apply: () => void) {
  const root = document.documentElement
  if (
    !document.startViewTransition ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    root.hasAttribute("data-theme-reveal")
  ) {
    apply()
    return
  }
  const rect = event.currentTarget.getBoundingClientRect()
  const x = event.detail ? event.clientX : rect.left + rect.width / 2
  const y = event.detail ? event.clientY : rect.top + rect.height / 2
  root.style.setProperty("--theme-origin", x + "px " + y + "px")
  root.setAttribute("data-theme-reveal", "")
  const clear = () => {
    root.removeAttribute("data-theme-reveal")
    root.style.removeProperty("--theme-origin")
  }
  try {
    const transition = document.startViewTransition(() => flushSync(apply))
    void transition.finished.then(clear, clear)
  } catch {
    clear()
    apply()
  }
}

export function AppearancePanel() {
  const { theme, setTheme } = useTheme()

  return (
    <section className="flex min-w-0 flex-col gap-6">
      <h2 className="text-xl font-semibold sm:text-2xl">外观</h2>
      <div className="flex flex-col gap-3">
        <section className="workspace-theme-group flex flex-col gap-3 rounded-xl p-4 sm:p-5">
          <h3 className="text-sm font-medium">主题</h3>
          <div role="group" aria-label="主题" className="flex flex-wrap gap-2">
            {themes.map((value) => (
              <Button
                key={value}
                size="sm"
                variant={theme === value ? "default" : "secondary"}
                aria-pressed={theme === value}
                onClick={(event) => {
                  if (theme !== value) revealTheme(event, () => setTheme(value))
                }}
              >
                {labels[value]}
              </Button>
            ))}
          </div>
        </section>
        <AccentControl />
        <InterfaceSizeControl />
      </div>
    </section>
  )
}
