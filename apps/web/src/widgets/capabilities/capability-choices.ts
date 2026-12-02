/**
 * [INPUT]: 依赖设置目录、资源偏好、会话快照、专家工具范围与连接器凭证解析规则。
 * [OUTPUT]: 导出能力选择投影、继承默认知识库的草稿偏好与技能命令推导函数；单次选库覆盖默认值，普通规则保留显式选择与专家引用；改选凭证时移除该连接器此前的草稿工具开关。
 * [POS]: composer 的纯数据层；新建会话不预列内置连接器；服务端连接器默认关闭，知识库从连接器投影移除，专家必需依赖强制开启；凭证只决定工具目录，失效绑定保持未解决；连接以服务键为身份，快照按引擎服务名对齐。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { availableCredentials, selectedCredential } from '@/features/settings/connector-context'
import type { ConversationRule, ExpertSummary, MCPTool, ResourceOwnership, ResourcePreferenceChange, ResourcePreferences, RuntimeResourceItem, SessionResourceState, SkillCommand } from '@monkeyai/protocol'
import { connectorServerKey, DESIGN_CANVAS_MCP_NAME, DESIGN_MEDIA_MCP_NAME, KNOWLEDGE_BASE_CONNECTOR_ID, isInfrastructureTool } from '@monkeyai/protocol'
import type { ConfigView } from '@/features/settings/store'
import { inheritLocalization, resourceBaseName, resourceSearchText } from '@/features/settings/localized'
import { validSkillCommand } from '@/features/sessions/skill-commands'

export interface CapabilityChoice extends ResourceOwnership {
  id: string
  name: string
  description: string
  selected: boolean
  locked?: boolean
  /** 面板内的分组：规则按团队/个人分段，与「能不能关」无关 */
  group?: 'team' | 'personal'
  issue?: string
  change?: Exclude<ResourcePreferenceChange, { kind: 'connector_credential' | 'skill_selection' | 'knowledge_selection' }>
  /** 搜索文本：服务端资源带上所有语言的名称和描述，缺省用名称加描述 */
  search?: string
  /** 技能的命令名：服务端解析 SKILL.md 得到的原始 name，不翻译；技能面板显示成「显示名 /命令名」，`/` 菜单显示成「/命令名 显示名」 */
  command?: string
}

export interface ToolConnection extends CapabilityChoice {
  tools: CapabilityChoice[]
  /** 目录只有元数据时，由菜单按需读取。同一份工具响应按最新偏好与专家范围投影。 */
  lookup?: { key: string; connectorId: string; credentialId?: string; project(tools: MCPTool[]): CapabilityChoice[] }
  /** 宿主能力或会话快照中的设备定时服务，仅用于菜单展示。 */
  builtin?: 'browser' | 'canvas' | 'media' | 'schedules' | 'skills'
  /** 服务端连接器有图标时：目录 id 与图标路径 */
  icon?: { id: string; path: string }
  credential?: { connectorId: string; selectedId: string; name?: string; choices: { id: string; name: string }[] }
}

const sourceOf = (resource?: ResourceOwnership): ResourceOwnership => ({ scope: resource?.scope, origin: resource?.origin, user: resource?.user, ownership_type: resource?.ownership_type })

/** 技能库条目；unresolved：服务端技能还没下载，目录也没给命令名，要等包里的 SKILL.md 才知道。 */
export type CatalogSkill = ConfigView['resourceSkills'][number] & { unresolved?: true }

/** Undownloaded skills remain selectable without inventing an engine path. */
export function catalogSkills(config: ConfigView): CatalogSkill[] {
  const compiled = new Map<string, CatalogSkill>(config.resourceSkills.map(s => [s.id, s]))
  for (const skill of config.server.skills ?? []) if (!compiled.has(skill.resourceId)) compiled.set(skill.resourceId, inheritLocalization({
    ...sourceOf(skill), id: skill.resourceId, name: skill.name, description: skill.description, name_i18n: skill.name_i18n, description_i18n: skill.description_i18n, version: skill.version ?? '', enabled: false,
    commandName: skill.command_name ?? undefined, invokable: skill.invokable ?? false,
    ...(!skill.command_name && skill.invokable !== false ? { unresolved: true as const } : {}),
  }, skill))
  return [...compiled.values()]
}

/** 运行时同款默认值：普通规则默认关闭，仅跟随专家引用；必选规则不看默认。 */
const ruleDefault = (rule: ConversationRule, expert?: ExpertSummary): boolean =>
  Boolean(expert?.ruleIds?.includes(rule.referenceId))

/** Draft choices remain local until session/new; explicit selection may prepare a package without changing defaults. */
export function draftPreferences(config: ConfigView, changes: ResourcePreferenceChange[], expert?: ExpertSummary): ResourcePreferences {
  let prefs = structuredClone(config.resourcePreferences)
  for (const rule of config.resourceRules ?? []) if (!rule.required) prefs.enabled[rule.id] ??= ruleDefault(rule, expert)
  for (const server of config.mcp) {
    prefs.enabled['mcp/' + server.name] ??= server.enabled !== false
    prefs.tool_states[server.name] = { ...server.tool_states, ...prefs.tool_states[server.name] }
  }
  for (const server of config.server.connectors) prefs.enabled['mcp/' + connectorServerKey(server.id)] ??= false
  for (const c of expert?.connectors ?? []) if (c.required) { const server = config.server.connectors.find(s => s.id === c.connector_id); if (server) prefs.enabled['mcp/' + connectorServerKey(server.id)] = true }
  for (const change of changes) {
    // 旧聊天计划保存空选择时会省略 ids。
    if (change.kind === 'knowledge_selection') prefs.knowledge_base_ids = [...(change.ids ?? [])]
    if (change.kind === 'skill_selection') { for (const id of Object.keys(prefs.enabled)) if (id.startsWith('skill/')) delete prefs.enabled[id]; for (const id of change.ids ?? []) prefs.enabled[id] = true }
    if (change.kind === 'connector_credential') {
      const server = config.server.connectors.find(c => c.id === change.connectorId)
      if (server) {
        if (prefs.connector_bindings[server.id] !== change.credentialId) delete prefs.tool_states[connectorServerKey(server.id)]
        prefs.connector_bindings[server.id] = change.credentialId
        prefs.enabled['mcp/' + connectorServerKey(server.id)] = true
      }
    }
    if (change.kind === 'resource') prefs.enabled[change.id] = change.enabled
    if (change.kind === 'mcp_tool') prefs.tool_states[change.server] = { ...prefs.tool_states[change.server], [change.name]: change.enabled }
    if (change.kind === 'builtin_tool') prefs = { ...prefs, builtin_tools: {
      whitelist: change.enabled && prefs.builtin_tools.whitelist?.length ? [...new Set([...prefs.builtin_tools.whitelist, change.name])] : prefs.builtin_tools.whitelist,
      blacklist: change.enabled ? (prefs.builtin_tools.blacklist ?? []).filter(n => n !== change.name) : [...new Set([...(prefs.builtin_tools.blacklist ?? []), change.name])],
    } }
  }
  return prefs
}

export function ruleChoices(config: ConfigView, prefs: ResourcePreferences, expert?: ExpertSummary, state?: SessionResourceState): CapabilityChoice[] {
  return (config.resourceRules ?? []).map(rule => ({ id: rule.id, name: rule.name, description: rule.content, search: resourceSearchText(rule) + ' ' + rule.content,
    ...sourceOf(rule), group: rule.source, selected: Boolean(rule.required) || (prefs.enabled[rule.id] ?? ruleDefault(rule, expert)),
    locked: Boolean(rule.required), issue: problem(state?.snapshot?.items.find(item => item.kind === 'rule' && item.id === rule.id)), change: { kind: 'resource', id: rule.id, enabled: true } }))
}

export function replaceDraftChange(changes: ResourcePreferenceChange[], change: ResourcePreferenceChange): ResourcePreferenceChange[] {
  const key = (c: ResourcePreferenceChange) => c.kind === 'skill_selection' || c.kind === 'knowledge_selection' ? [c.kind] : c.kind === 'connector_credential' ? ['connector_credential', c.connectorId] : c.kind === 'resource' ? ['resource', c.id] : c.kind === 'mcp_tool' ? ['mcp_tool', c.server, c.name] : ['builtin_tool', c.name]
  return [...changes.filter(c => JSON.stringify(key(c)) !== JSON.stringify(key(change)) &&
    !(change.kind === 'connector_credential' && c.kind === 'mcp_tool' && c.server === connectorServerKey(change.connectorId))), change]
}

function problem(item?: RuntimeResourceItem): string | undefined {
  if (!item) return undefined
  if (item.reason === 'session_policy' || item.reason === 'filtered') return 'restricted'
  if (item.status === 'preparing' || item.status === 'connecting') return 'connecting'
  if (item.status === 'draining') return 'finishing'
  if (item.reason === 'duplicate_skill_name') return 'duplicateSkill'
  if (item.reason === 'not_discovered') return 'notDiscovered'
  if (item.enabled && !item.available && !['resource_disabled', 'tool_disabled', 'workflow_internal'].includes(item.reason ?? '')) return 'unavailable'
  return undefined
}

export function skillChoices(config: ConfigView, prefs: ResourcePreferences, expert?: ExpertSummary, state?: SessionResourceState): CapabilityChoice[] {
  const items = state?.snapshot?.items.filter(i => i.kind === 'skill') ?? []
  const issueFor = (item?: RuntimeResourceItem) => {
    const issue = problem(item)
    return issue === 'connecting' || issue === 'finishing' ? undefined : issue
  }
  const suppliedIds = new Set([...(expert?.skills.map(s => s.id) ?? []), ...items.filter(i => i.source === 'active_expert').map(i => i.id)])
  const choices: CapabilityChoice[] = catalogSkills(config).filter(s => !suppliedIds.has(s.id)).map(skill => {
    const item = items.find(i => i.id === skill.id)
    return { ...sourceOf(skill), id: skill.id, name: skill.name, description: skill.description, search: resourceSearchText(skill), command: resourceBaseName(skill), selected: prefs.enabled[skill.id] ?? item?.enabled ?? false,
      issue: skill.error ? 'skillUnavailable' : issueFor(item), change: { kind: 'resource', id: skill.id, enabled: true } as NonNullable<CapabilityChoice['change']> }
  })
  for (const item of items) {
    if (item.source === 'active_expert' || item.reason === 'workflow_internal' || suppliedIds.has(item.id) || choices.some(c => c.id === item.id)) continue
    choices.push({ id: item.id, name: item.name, description: '', command: item.name, selected: prefs.enabled[item.id] ?? item.enabled, issue: issueFor(item),
      change: { kind: 'resource', id: item.id, enabled: true } })
  }
  return choices.filter(c => !items.some(i => i.id === c.id && i.reason === 'workflow_internal'))
}

const decodeName = (value: string) => { try { return decodeURIComponent(value) } catch { return value } }

export function toolChoices(config: ConfigView, prefs: ResourcePreferences, state?: SessionResourceState, expert = state?.expert): { builtin: CapabilityChoice[]; connections: ToolConnection[] } {
  const items = state?.snapshot?.items ?? []
  const builtin = items.filter(i => i.kind === 'tool' && i.id.startsWith('builtin-tool/') && !isInfrastructureTool(i.name)).map(item => {
    const selected = !(prefs.builtin_tools.blacklist ?? []).includes(item.name) && (!prefs.builtin_tools.whitelist?.length || prefs.builtin_tools.whitelist.includes(item.name))
    return { id: item.id, name: item.name, description: '', selected, locked: item.reason === 'session_policy', issue: problem(item),
      change: { kind: 'builtin_tool', name: item.name, enabled: true } as NonNullable<CapabilityChoice['change']> }
  }).sort((a, b) => a.name.localeCompare(b.name))
  // 连接以服务键为身份：本机 MCP 与宿主能力是名字，服务端连接器是 server/<id>；
  // 引擎快照里出现的是引擎服务名（runtimeName），先换回服务键再归并
  const keyOfRuntime = new Map<string, string>([
    ...config.mcp.map(s => [s.runtimeName ?? s.name, s.name] as const),
    ...config.server.connectors.map(c => [c.runtimeName, connectorServerKey(c.id)] as const),
    // 会话解析出的连接器也带引擎服务名：目录还没同步下来时，开关仍要写到连接器 ID 的服务键上
    ...(state?.connectors ?? []).flatMap(c => c.runtimeName ? [[c.runtimeName, connectorServerKey(c.id)] as const] : []),
  ])
  const keyOf = (runtimeName: string) => keyOfRuntime.get(runtimeName) ?? runtimeName
  const keys = new Set([...config.mcp.map(s => s.name), ...config.server.connectors.map(c => connectorServerKey(c.id))])
  // 新建会话不预列内置连接器；已有会话保留 auto 能力入口，其余按会话快照列出
  const capabilityOf = new Map(Object.entries(config.capabilities ?? {}).flatMap(([id, capability]) => capability.servers.map(server => [server, id] as const)))
  for (const capability of Object.values(config.capabilities ?? {})) if (state && capability.auto) for (const server of capability.servers) keys.add(server)
  for (const item of items) {
    if (item.kind === 'mcp_server') keys.add(keyOf(item.name))
    if (item.parent_id?.startsWith('mcp-server/')) keys.add(keyOf(decodeName(item.parent_id.slice('mcp-server/'.length))))
  }
  keys.delete(connectorServerKey(KNOWLEDGE_BASE_CONNECTOR_ID))
  const connections = [...keys].map(key => {
    const catalog = config.server.connectors.find(c => connectorServerKey(c.id) === key)
    const resolved = state?.connectors?.find(c => connectorServerKey(c.id) === key)
    const local = config.mcp.find(c => c.name === key)
    const runtimeName = catalog?.runtimeName ?? resolved?.runtimeName ?? local?.runtimeName ?? key
    const item = items.find(i => i.kind === 'mcp_server' && i.name === runtimeName)
    const selected = prefs.enabled['mcp/' + key] ?? item?.enabled ?? false
    const credential = catalog?.authorization_mode === 'independent' ? selectedCredential(catalog, prefs.connector_bindings) : undefined
    const sameCredential = !catalog || catalog.authorization_mode !== 'independent' || resolved?.credential_id === credential?.id && Boolean(credential)
    const resolvedTools = sameCredential ? resolved?.tools : undefined
    const listedTools = catalog?.authorization_mode === 'independent' ? credential?.tools : catalog?.tools
    const dependency = expert?.connectors?.find(c => c.connector_id === (catalog ?? resolved)?.id)
    const inScope = (name: string) => (!dependency?.tool_allowlist?.length || dependency.tool_allowlist.includes(name)) && !dependency?.tool_denylist?.includes(name)
    const children = (sameCredential ? items : []).filter(i => i.kind === 'tool' && i.parent_id?.startsWith('mcp-server/') && decodeName(i.parent_id.slice('mcp-server/'.length)) === runtimeName)
    // 名称字符不受支持的工具没有下发给引擎
    const unsupported = new Set(state?.connectorIssues?.filter(issue => issue.code === 'tool_name_unsupported' && catalog && issue.connector_id === catalog.id).flatMap(issue => issue.tools ?? []))
    function project(definitions: MCPTool[]): CapabilityChoice[] {
      const visible = definitions.filter(tool => tool.enabled !== false && inScope(tool.name))
      const descriptions = new Map(visible.map(tool => [tool.name, tool.description]))
      const byName = new Map(children.map(child => [child.name, child]))
      // 已解析目录决定可选范围。快照只补充开关状态，避免迟到的旧工具重新出现。
      const names = resolvedTools ? [...descriptions.keys()] : [...new Set([...descriptions.keys(), ...children.map(child => child.name).filter(inScope)])]
      return names.map(name => {
        const child = byName.get(name)
        return { id: key + '/' + name, name, description: descriptions.get(name) ?? '',
          selected: prefs.tool_states[key]?.[name] ?? child?.enabled ?? true, locked: child?.reason === 'session_policy' || child?.reason === 'filtered', issue: unsupported.has(name) ? 'toolNameUnsupported' : selected ? problem(child) : undefined,
          change: { kind: 'mcp_tool', server: key, name, enabled: true } }
      })
    }
    const authorized = catalog?.authorization_mode === 'independent' ? Boolean(credential) : catalog?.authorization_mode === 'none' || ['authorized', 'not_required'].includes(catalog?.authorization_status ?? '')
    const lookup = catalog && authorized && !resolvedTools && !listedTools?.length && !children.length ? {
      key: JSON.stringify([catalog.id, catalog.authorization_mode, credential?.id ?? catalog.credential_id, credential?.revision, credential?.config_revision, credential?.tools_version ?? catalog.tools_version]),
      connectorId: catalog.id, credentialId: credential?.id, project,
    } : undefined
    const hostCapability = capabilityOf.get(key)
    const deviceMcp = !hostCapability && (item?.source ?? children[0]?.source) === 'mcp'
    const builtin: ToolConnection['builtin'] = catalog || resolved || local ? undefined
      : deviceMcp && key === 'desktop_schedules' ? 'schedules'
      : deviceMcp && key === 'desktop_skills' ? 'skills'
      : hostCapability === 'browser' ? 'browser'
      : hostCapability === 'design' && key === DESIGN_CANVAS_MCP_NAME ? 'canvas'
      : hostCapability === 'design' && key === DESIGN_MEDIA_MCP_NAME ? 'media' : undefined
    return { ...sourceOf(builtin === 'browser' ? { origin: 'local', scope: 'mine' } : catalog ?? local), id: key, name: catalog?.name ?? resolved?.name ?? key, description: local ? 'localConnection' : '', search: catalog ? resourceSearchText(catalog) : undefined, selected, builtin, lookup,
      ...(catalog?.icon_path ? { icon: { id: catalog.id, path: catalog.icon_path } } : {}),
      locked: Boolean(dependency?.required),
      ...(catalog?.authorization_mode === 'independent' ? { credential: { connectorId: catalog.id, selectedId: prefs.connector_bindings[catalog.id] ?? credential?.id ?? '', name: credential?.name, choices: availableCredentials(catalog).map(c => ({ id: c.id, name: c.name })) } } : {}),
      issue: catalog && !authorized ? catalog.authorization_mode === 'independent' && availableCredentials(catalog).length ? 'credentialRequired' : 'authorizationRequired' : problem(item),
      change: { kind: 'resource', id: 'mcp/' + key, enabled: true } as NonNullable<CapabilityChoice['change']>, tools: project(resolvedTools ?? listedTools ?? []) }
  })
  return { builtin, connections }
}

/**
 * 能用 `/` 调用的技能。专家自带的固定技能优先；其余从技能库取已下载包的命令名，命令名不猜。
 * 已启用的直接列出；没启用的带上 enableId，选中时先为本次对话启用，界面上不区分。
 * 名字忽略大小写比较：与固定技能同名的可选技能不再列出，可选技能之间同名视为歧义，需要先在配置里解决；
 * 没启用的技能和已列出或已启用的同名也不列，启用后会让 runtime 按歧义拒掉。
 * 还没下载的团队技能带 resolveId 列出，名称用服务端原文（由 SKILL.md 解析，通常就是命令名，不用翻译）：
 * 选中时下载并读出真正的命令名，同名冲突交给 runtime 判断。
 */
export function skillCommands(expert: ExpertSummary | undefined, enabled: Record<string, boolean>, library: CatalogSkill[]): SkillCommand[] {
  const key = (name: string) => name.toLowerCase()
  // 显示名与命令名不同时带上，菜单显示成「/命令名 显示名」
  const titled = (command: string, title?: string) => title && title !== command ? { title } : {}
  const fixed = (expert?.skills ?? []).filter(s => s.invokable !== false && validSkillCommand(s.name)).map(({ name, description, title }) => ({ name, description, ...titled(name, title) }))
  const fixedIds = new Set(expert?.skills.map(s => s.id))
  const fixedNames = new Set(fixed.map(s => key(s.name)))
  const usable = library.filter(s => !fixedIds.has(s.id) && !s.error && s.invokable !== false && s.commandName && validSkillCommand(s.commandName))
  const unique = (skills: typeof usable) => {
    const occurrences = new Map<string, number>()
    for (const s of skills) occurrences.set(key(s.commandName!), (occurrences.get(key(s.commandName!)) ?? 0) + 1)
    return skills.filter(s => occurrences.get(key(s.commandName!)) === 1)
  }
  const optional = usable.filter(s => enabled[s.id] === true)
  const taken = new Set([...fixedNames, ...optional.map(s => key(s.commandName!))])
  const available = unique(usable.filter(s => enabled[s.id] !== true && !taken.has(key(s.commandName!))))
  const pending = library.filter(s => s.unresolved && !fixedIds.has(s.id) && !s.error)
  return [
    ...fixed,
    ...unique(optional).filter(s => !fixedNames.has(key(s.commandName!))).map(s => ({ name: s.commandName!, description: s.description, ...titled(s.commandName!, s.name) })),
    ...available.map(s => ({ name: s.commandName!, description: s.description, ...titled(s.commandName!, s.name), enableId: s.id })),
    ...pending.map(s => ({ name: resourceBaseName(s), description: s.description, ...titled(resourceBaseName(s), s.name), resolveId: s.id, ...(enabled[s.id] === true ? {} : { enableId: s.id }) })),
  ]
}

/** 新对话：草稿里的改动叠加在默认偏好上 */
export function draftSkillCommands(config: ConfigView | null, expertId: string, changes: ResourcePreferenceChange[], draftExpert?: ExpertSummary): SkillCommand[] {
  if (!config) return []
  const expert = draftExpert ?? config.expertSummaries.find(e => e.id === expertId)
  return skillCommands(expert, draftPreferences(config, changes, expert).enabled, catalogSkills(config))
}

/** 已有会话：用运行时推送的会话状态里的专家和启用偏好；状态还没到时先按默认偏好算，推送到达后自然对齐 */
export function sessionSkillCommands(config: ConfigView | null, state: SessionResourceState | undefined, expertId?: string): SkillCommand[] {
  if (!config) return []
  const expert = state?.expert ?? config.expertSummaries.find(e => e.id === expertId)
  const enabled = state?.preferences.enabled ?? draftPreferences(config, [], expert).enabled
  return skillCommands(expert, enabled, catalogSkills(config))
}
