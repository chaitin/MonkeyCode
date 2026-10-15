/**
 * [INPUT]: 依赖技能的命令名（服务端原始 name）与已按界面语言挑好的显示名。
 * [OUTPUT]: 导出 SkillName 与 skillLabel：浏览场景显示成「显示名 /命令名」（命令名做标签），输入场景显示成「/命令名 显示名」。
 * [POS]: 斜杠菜单、composer 技能菜单、设置技能列表与详情弹窗共用的技能名称展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/**
 * primary='name'（设置列表、composer 技能面板，用户按名字找）：显示名做标题，命令名不同时紧跟其后显示 /命令名 标签。
 * 放不下时两者都截断：标签最多占四成宽度，保证名字始终是主体；完整命令名由调用方放进 title（skillLabel）。
 * primary='command'（斜杠菜单，用户按命令名输入）：先显示 /命令名，显示名不同时跟在后面（次要色）。
 * 显示名与命令名相同时只显示 /命令名；不知道命令名（还没下载、目录也没给）时只显示名称。
 * 外层的字号由调用方的容器决定。
 */
export function SkillName({ command, name, primary = 'command' }: { command?: string; name: string; primary?: 'command' | 'name' }) {
  if (!command) return <span className="skill-name-title">{name}</span>
  const titled = Boolean(name) && name !== command
  if (primary === 'name' && titled) return <span className="skill-name flex min-w-0 max-w-full items-baseline gap-1.5">
    <span className="skill-name-title min-w-0 truncate">{name}</span>
    {' '}
    <span className="skill-name-command min-w-0 max-w-[40%] truncate rounded bg-muted px-1 font-mono text-[0.8em] leading-4 font-normal text-muted-foreground">/{command}</span>
  </span>
  return <>
    <span className="skill-name-command">/{command}</span>
    {titled && <span className="skill-name-title text-muted-foreground"> {name}</span>}
  </>
}

/** 悬停提示、无障碍标签用的纯文本：显示名后带上 (/命令名)，与命令名相同时只有 /命令名 */
export function skillLabel(command: string | undefined, name: string): string {
  if (!command) return name
  return name && name !== command ? `${name} (/${command})` : '/' + command
}
