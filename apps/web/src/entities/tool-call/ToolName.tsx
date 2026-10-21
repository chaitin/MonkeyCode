/**
 * [INPUT]: 工具的原始名称，以及可选的完整提示。
 * [OUTPUT]: 单行工具名；长名称中间省略，保留可区分操作的尾部。
 * [POS]: 会话摘要和工具目录共用的名称展示，不翻译或重写原始标识。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import './tool-name.css'

export function ToolName({ name, title = name, className = '' }: { name: string; title?: string; className?: string }) {
  const boundary = name.lastIndexOf('__')
  const ending = boundary >= 0 ? name.slice(boundary + 2) || name : name
  const suffix = Array.from(ending).slice(-16).join('')
  const prefix = name.slice(0, name.length - suffix.length)
  return (
    <code className={'tool-name ' + className} data-long={Array.from(name).length > 32 || undefined} title={title}>
      {prefix && <span className="tool-name-prefix">{prefix}</span>}
      <span className="tool-name-suffix">{suffix}</span>
    </code>
  )
}
