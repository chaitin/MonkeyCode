/**
 * [INPUT]: Base UI 的折叠容器、触发器与内容面板。
 * [OUTPUT]: 导出 Collapsible、CollapsibleTrigger 与 CollapsibleContent，统一附加 data-slot。
 * [POS]: 共享 UI 的折叠基础组件；展开状态、键盘操作与无障碍属性交给 Base UI。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"

function Collapsible({ ...props }: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />
}

function CollapsibleTrigger({ ...props }: CollapsiblePrimitive.Trigger.Props) {
  return (
    <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />
  )
}

function CollapsibleContent({ ...props }: CollapsiblePrimitive.Panel.Props) {
  return (
    <CollapsiblePrimitive.Panel data-slot="collapsible-content" {...props} />
  )
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
