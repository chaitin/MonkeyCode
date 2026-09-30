import type { EngineResourceConfig } from '../types.ts'

/** Preload explicit tool choices and host entry points within the final session policy. */
export const SLIDE_RESEARCH_TOOL = 'mcp__monkeyai_browser__browser_research'

/** Slide decks keep canvas/media tools and also preload hidden web research when the host allows it. */
export function withSlideResearchPreload(base: readonly string[], config: EngineResourceConfig): string[] {
  const research = selectedPreloadTools(config, [SLIDE_RESEARCH_TOOL]).filter(name => name === SLIDE_RESEARCH_TOOL)
  return research.length ? [...new Set([...base, ...research])] : [...base]
}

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
