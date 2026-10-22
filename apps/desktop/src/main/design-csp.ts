/**
 * [INPUT]: 依赖共享的 CSP 组装。
 * [OUTPUT]: 保存渲染进程上报的设计资源 origin，并在 HTML 响应时生成响应头 CSP。
 * [POS]: web 内容的唯一 CSP 来源；meta CSP 已删除。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { designMediaCsp } from '@monkeyai/host-bridge'

const designOrigins = new Set<string>()

export function setDesignMediaOrigins(values: readonly string[]): void {
  designOrigins.clear()
  for (const value of values) {
    try {
      const url = new URL(value)
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) designOrigins.add(url.origin)
    } catch {
      // 非法 origin 忽略
    }
  }
}

export function getDesignMediaOrigins(): string[] {
  return [...designOrigins]
}

export function webContentCsp(): string {
  return designMediaCsp(getDesignMediaOrigins())
}
