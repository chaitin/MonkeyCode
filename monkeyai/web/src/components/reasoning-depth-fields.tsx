import { useTranslation } from "react-i18next"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldLabel } from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { reasoningLevels, type Level, type ReasoningDepth } from "@/lib/reasoning-depth"

export function ReasoningDepthFields({
  value,
  onChange,
  disabled,
}: {
  value: ReasoningDepth
  onChange: (next: ReasoningDepth) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const label = (level: Level) => t("pages.models.reasoningDepth." + level)
  function toggle(level: Level, checked: boolean) {
    const supported = reasoningLevels.filter((item) =>
      item === "none" || (item === level ? checked : value.supported.includes(item))
    )
    const defaultLevel = supported.includes(value.defaultLevel)
      ? value.defaultLevel
      : (supported.find((item) => item !== "none") ?? "none")
    onChange({ supported, defaultLevel })
  }
  const items = value.supported.map((level) => ({
    value: level,
    label: label(level),
  }))
  return (
    <>
      <fieldset disabled={disabled} className="group/depth min-w-0 space-y-2 disabled:text-muted-foreground sm:col-span-2">
        <legend className="text-sm font-medium">
          {t("pages.models.reasoningDepth.supported")}
        </legend>
        <div className="flex min-w-0 gap-1 overflow-x-auto rounded-md border border-input p-1">
          {reasoningLevels.filter((level) => level !== "none").map((level) => {
            const selected = value.supported.includes(level)
            return (
              <label
                key={level}
                className="flex min-h-8 flex-auto shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-sm px-1.5 py-1 text-sm hover:bg-muted/50 group-disabled/depth:cursor-not-allowed group-disabled/depth:hover:bg-transparent"
              >
                <Checkbox
                    disabled={disabled}
                  checked={selected}
                  onCheckedChange={(checked) => toggle(level, checked)}
                />
                <span className="min-w-0 break-words">{label(level)}</span>
              </label>
            )
          })}
        </div>
      </fieldset>
      <Field data-disabled={disabled}>
        <FieldLabel htmlFor="model-default-reasoning-depth">
          {t("pages.models.reasoningDepth.defaultLabel")}
        </FieldLabel>
        <Select<Level>
          disabled={disabled}
          items={items}
          value={value.defaultLevel}
          onValueChange={(level) => {
            if (level && value.supported.includes(level))
              onChange({ ...value, defaultLevel: level })
          }}
        >
          <SelectTrigger
            id="model-default-reasoning-depth"
            className="w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </>
  )
}
