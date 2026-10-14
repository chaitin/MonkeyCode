/**
 * [INPUT]: 依赖技能的命令名（服务端原始 name）与已按界面语言挑好的显示名。
 * [OUTPUT]: 导出 SkillName，把技能显示成「/命令名 显示名」。
 * [POS]: 斜杠菜单、composer 技能菜单与设置技能列表共用的技能名称展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/**
 * 有命令名时先显示 /命令名，显示名与命令名不同时跟在后面（次要色）；不知道命令名（还没下载、目录也没给）时只显示名称。
 * 外层的截断、字号由调用方的容器决定。
 */
export function SkillName({ command, name }: { command?: string; name: string }) {
  if (!command) return <span className="skill-name-title">{name}</span>
  return <>
    <span className="skill-name-command">/{command}</span>
    {name && name !== command && <span className="skill-name-title text-muted-foreground"> {name}</span>}
  </>
}
