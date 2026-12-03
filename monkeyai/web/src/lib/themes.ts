export const themes = ["system", "light", "dark", "century-blue", "textured-gray"] as const
export type Theme = (typeof themes)[number]

export function isTheme(value: string | null): value is Theme {
  return themes.some((theme) => theme === value)
}

export function resolveTheme(theme: Theme, systemDark: boolean) {
  const dark = theme === "dark" || theme === "textured-gray" || (theme === "system" && systemDark)
  const named = theme === "century-blue" || theme === "textured-gray" ? theme : null
  return { mode: dark ? "dark" : "light", named } as const
}
