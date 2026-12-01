import {
  MoonSlowWindIcon,
  Sun03Icon,
  SunMoonIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { ComponentProps } from "react"
import { useTranslation } from "react-i18next"

import { useTheme } from "@/components/theme-provider"
import { themes, type Theme } from "@/lib/themes"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

const themeIcons = {
  system: SunMoonIcon,
  light: Sun03Icon,
  dark: MoonSlowWindIcon,
  "century-blue": Sun03Icon,
  "textured-gray": MoonSlowWindIcon,
} satisfies Record<Theme, typeof Sun03Icon>

type ThemeToggleProps = Pick<ComponentProps<typeof Button>, "variant" | "size">

export function ThemeToggle({
  variant = "secondary",
  size = "icon",
}: ThemeToggleProps = {}) {
  const { t } = useTranslation()
  const { theme, setTheme } = useTheme()

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant={variant}
            size={size}
            aria-label={t("theme.change", {
              theme: t(`theme.${theme}`),
            })}
          />
        }
      >
        <HugeiconsIcon icon={themeIcons[theme]} strokeWidth={2} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value: Theme) => setTheme(value)}
        >
          <DropdownMenuLabel>{t("theme.label")}</DropdownMenuLabel>
          {themes.map((value) => (
            <DropdownMenuRadioItem
              key={value}
              value={value}
              closeOnClick
            >
              <HugeiconsIcon icon={themeIcons[value]} strokeWidth={2} />
              {t(`theme.${value}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
