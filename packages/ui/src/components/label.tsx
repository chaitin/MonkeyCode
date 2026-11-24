/**
 * [INPUT]: 接收原生 label 属性，依赖 cn 合并调用方样式。
 * [OUTPUT]: 导出 Label，通过 htmlFor 将文字关联到表单控件。
 * [POS]: 共享表单标签。FieldLabel 复用它，独立控件也可直接配对使用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
"use client"

import * as React from "react"
import { cn } from "cn"

function Label({ className, ...props }: React.ComponentProps<"label">) {
  return (
    <label
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

export { Label }
