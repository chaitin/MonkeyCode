/**
 * [INPUT]: 依赖配置视图类型与 shared/i18n 的挑选规则。
 * [OUTPUT]: 导出 localizeResource、localizeExpert、localizeExpertDetails、localizeConfig，原文工具 resourceBaseName、inheritLocalization，搜索用的 resourceNameVariants、resourceSearchText，以及补出原始标识的 skillSlug、localizedNameWithSlug。
 * [POS]: 服务端资源多语言的展示投影（纯函数，hooks 在 useLocalized.ts）；编辑表单、保存、去重和命令名仍用原文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ExpertDetailsView, ExpertSummary, LocalizedText } from '@monkeyai/protocol'
import { localizedVariants, pickLocalized } from '@/shared/i18n/localized'
import type { ConfigView } from './store'

type Translatable = { name: string; description?: string } & LocalizedText

/** 投影对象 → 原始资源；投影不加字段，避免多出来的属性跟着保存请求发回去 */
const originals = new WeakMap<object, Translatable>()

/** 投影或由投影派生的对象的原始名称；需要服务端原文（如命令名）的逻辑用它，不用已翻译的 name */
export function resourceBaseName(resource: { name: string }): string {
  return originals.get(resource)?.name ?? resource.name
}

/** 由投影派生的新对象（如合并后的技能条目）沿用来源的原文，原始名称和多语言搜索都不丢 */
export function inheritLocalization<T extends object>(target: T, source: object): T {
  const original = originals.get(source)
  if (original) originals.set(target, original)
  return target
}

/** 名称的所有语言版本（基础名称加全部翻译），搜索名称时用：切换语言前后都能按任一语言搜到 */
export function resourceNameVariants(resource: { name: string }): string {
  const original = originals.get(resource)
  return original ? localizedVariants(original.name_i18n, original.name) : resource.name
}

/** 搜索用的文本：所有语言的名称和描述；不是本地化投影的对象（比如由投影再派生的）用它自己带的名称、描述和翻译 */
export function resourceSearchText(resource: Translatable): string {
  const source = originals.get(resource) ?? resource
  return localizedVariants(source.name_i18n, source.name) + ' ' + localizedVariants(source.description_i18n, source.description ?? '')
}

/** 技能的命令名；服务端技能的名称本身就是命令名，command_name 缺省时退回未翻译的名称 */
export function skillSlug(skill: { name: string; command_name?: string | null }): string {
  return skill.command_name || resourceBaseName(skill)
}

/** 显示名是翻译时补出原始标识（技能的命令名、连接器的 slug）；未翻译或没有标识就只显示名称 */
export function localizedNameWithSlug(resource: { name: string }, slug?: string | null): string {
  if (!slug || slug === resource.name || resource.name === resourceBaseName(resource)) return resource.name
  return resource.name + ' (' + slug + ')'
}

/** 按界面语言替换名称与描述；没有翻译的原样保留，规则这类没有基础描述的只在有翻译时补上 */
export function localizeResource<T extends Translatable>(resource: T, language: string): T {
  if (!resource.name_i18n && !resource.description_i18n) return resource
  const description = resource.description === undefined && !resource.description_i18n ? {} : { description: pickLocalized(resource.description_i18n, language, resource.description ?? '') }
  const localized = { ...resource, name: pickLocalized(resource.name_i18n, language, resource.name), ...description }
  originals.set(localized, resource)
  return localized
}

/** 专家连同自带技能一起本地化：技能名是命令名、不翻译，显示名放在 title（与命令名相同时不带） */
export function localizeExpert<T extends ExpertSummary>(expert: T, language: string): T {
  const skills = expert.skills.some(skill => skill.description_i18n || skill.name_i18n || skill.title)
    ? expert.skills.map(({ title: _title, ...skill }) => {
      const title = pickLocalized(skill.name_i18n, language, _title ?? skill.name)
      return { ...skill, ...(title !== skill.name ? { title } : {}), description: pickLocalized(skill.description_i18n, language, skill.description) }
    })
    : expert.skills
  const localized = localizeResource(expert, language)
  if (skills === expert.skills) return localized
  const withSkills = { ...localized, skills }
  originals.set(withSkills, expert)
  return withSkills
}

/** 专家详情（按需读取的清单投影）连同关联的规则、技能、连接器一起本地化 */
export function localizeExpertDetails(details: ExpertDetailsView, language: string): ExpertDetailsView {
  const local = <T extends Translatable>(resource: T) => localizeResource(resource, language)
  return { ...details, name: details.name && pickLocalized(details.name_i18n, language, details.name),
    rules: details.rules.map(local), skills: details.skills.map(local), connectors: details.connectors.map(local) }
}

const localizedConfigs = new WeakMap<ConfigView, Map<string, ConfigView>>()

/** 整份配置的展示投影；按配置对象和语言缓存，组件拿到的引用稳定，不会每次渲染都重算 */
export function localizeConfig(config: ConfigView, language: string): ConfigView {
  const cached = localizedConfigs.get(config)?.get(language)
  if (cached) return cached
  const local = <T extends Translatable>(resource: T) => localizeResource(resource, language)
  // 旧版 runtime 或测试给的配置可能缺某些列表：缺就保持缺，不在投影里补出来
  const each = <T,>(list: T[] | undefined, map: (item: T) => T) => (list ? list.map(map) : list) as T[]
  const localized: ConfigView = {
    ...config,
    resourceSkills: each(config.resourceSkills, local),
    resourceRules: each(config.resourceRules, local),
    expertSummaries: each(config.expertSummaries, expert => localizeExpert(expert, language)),
    experts: each(config.experts, local),
    server: config.server && {
      ...config.server,
      rules: each(config.server.rules, local),
      skills: each(config.server.skills, local),
      experts: each(config.server.experts, local),
      connectors: each(config.server.connectors, local),
    },
  }
  const byLanguage = localizedConfigs.get(config) ?? new Map<string, ConfigView>()
  byLanguage.set(language, localized)
  localizedConfigs.set(config, byLanguage)
  return localized
}
