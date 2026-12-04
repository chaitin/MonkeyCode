export const themes = ["light", "dark", "system"] as const
export type Theme = (typeof themes)[number]

export function isTheme(value: string | null): value is Theme {
  return themes.some((theme) => theme === value)
}

export function resolveTheme(theme: Theme, systemDark: boolean) {
  if (theme === "system") return systemDark ? "dark" : "light"
  return theme
}
