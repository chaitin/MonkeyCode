import type { EngineResourceConfig } from '../types.ts'

/** Preload explicit tool choices and host entry points within the final session policy. */
export function selectedPreloadTools(config: EngineResourceConfig, entryPoints: readonly string[] = []): string[] {
  const selected = new Set<string>()
  for (const server of config.mcp_config.servers) {
    if (server.enabled === false) continue
    const prefix = 'mcp__' + server.name + '__'
    const names = new Set([
      ...Object.entries(server.tool_states ?? {}).filter(([, enabled]) => enabled).map(([name]) => name),
      ...entryPoints.filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length)),
    ])
    for (const name of names) {
      if (!name || server.tool_states?.[name] === false || server.tool_filter?.blacklist?.includes(name)) continue
      if (server.tool_filter?.whitelist?.length && !server.tool_filter.whitelist.includes(name)) continue
      selected.add(prefix + name)
    }
  }
  return [...selected].sort()
}
