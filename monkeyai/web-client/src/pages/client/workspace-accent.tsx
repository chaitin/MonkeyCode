import { useId } from "react"
import { useTheme } from "@/components/theme-provider"
import {
  ColorSelector,
  ColorSelectorItem,
  ColorSelectorLabel,
  ColorSelectorList,
} from "@/components/ui/color-selector"
import { accents, type Accent } from "@/lib/accent"

export function AccentControl() {
  const {
    accentPreference: { accent, color, setAccent },
  } = useTheme()
  const id = useId()
  return (
    <section className="workspace-theme-group flex min-w-0 flex-col gap-3 rounded-xl p-4 sm:p-5">
      <ColorSelector
        value={accent}
        onValueChange={(v) => setAccent(v as Accent)}
        className="flex min-w-0 flex-wrap items-center gap-5"
      >
        <ColorSelectorLabel className="mb-0">主题色</ColorSelectorLabel>
        <ColorSelectorList>
          {Object.entries(accents).map(([v, label]) => (
            <span key={v} data-accent={v} className="inline-flex">
              <ColorSelectorItem
                value={v}
                label={label}
                color="rgb(var(--primary-rgb))"
              />
            </span>
          ))}
          <div className="ml-1 flex items-center gap-2 border-l border-border pl-3">
            <ColorSelectorItem
              id={id}
              value="custom"
              label="自定义"
              color={color}
            />
            <label
              htmlFor={id}
              className="cursor-pointer text-xs text-muted-foreground"
            >
              自定义
            </label>
          </div>
        </ColorSelectorList>
      </ColorSelector>
      {accent === "custom" && (
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="color"
            aria-label="选择自定义主题色"
            value={color}
            onChange={(e) => setAccent("custom", e.target.value)}
          />
          <span className="text-xs text-muted-foreground">
            点击色块取色，明暗主题自动适配。
          </span>
        </div>
      )}
    </section>
  )
}
