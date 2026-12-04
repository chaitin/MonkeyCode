import { LanguagesIcon, MoonSlowWindIcon, Sun03Icon, SunMoonIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { changeLanguage, DEFAULT_LANGUAGE, LANGUAGE_OPTIONS, matchSupportedLanguage, type SupportedLanguage } from "@/i18n"
import { themes, type Theme } from "@/lib/themes"

const themeIcons = {
  system: SunMoonIcon,
  light: Sun03Icon,
  dark: MoonSlowWindIcon,
  "century-blue": Sun03Icon,
  "textured-gray": MoonSlowWindIcon,
} satisfies Record<Theme, typeof Sun03Icon>

export function WorkspacePreferenceMenus() {
  const { t, i18n } = useTranslation()
  const { theme, setTheme } = useTheme()
  const language = matchSupportedLanguage(i18n.resolvedLanguage ?? i18n.language) ?? DEFAULT_LANGUAGE

  return (
    <div className="flex items-center justify-end gap-1 self-end pb-2 [&>button:hover]:!bg-foreground/5 [&>button[aria-expanded=true]]:!bg-foreground/5">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={t("language.change")} />}>
          <HugeiconsIcon icon={LanguagesIcon} strokeWidth={2} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuRadioGroup value={language} onValueChange={(value: SupportedLanguage) => void changeLanguage(value)}>
            <DropdownMenuLabel>{t("language.label")}</DropdownMenuLabel>
            {LANGUAGE_OPTIONS.map(({ value, label }) => (
              <DropdownMenuRadioItem key={value} value={value} closeOnClick>{label}</DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={t("theme.change", { theme: t(`theme.${theme}`) })} />}>
          <HugeiconsIcon icon={themeIcons[theme]} strokeWidth={2} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuRadioGroup value={theme} onValueChange={(value: Theme) => setTheme(value)}>
            <DropdownMenuLabel>{t("theme.label")}</DropdownMenuLabel>
            {themes.map((value) => (
              <DropdownMenuRadioItem key={value} value={value} closeOnClick>
                <HugeiconsIcon icon={themeIcons[value]} strokeWidth={2} />
                {t(`theme.${value}`)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
