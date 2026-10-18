/**
 * [INPUT]: 依赖 React 错误生命周期、fallback 和 resetKeys。
 * [OUTPUT]: 提供可按依赖变化重置的 ErrorBoundary。
 * [POS]: 界面的局部渲染隔离层，避免单块内容异常破坏整页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'

// 渲染异常的隔离层。React 只提供 class 组件形式的错误边界，这里封装成带 fallback 渲染函数
// 和 resetKeys 的通用组件：fallback 拿到错误与 reset，可以退化显示并提供重试；
// resetKeys 任一项变化时自动清除错误，比如流式内容结束、切换到另一条消息。

export interface ErrorBoundaryProps {
  children: ReactNode
  fallback: (error: Error, reset: () => void) => ReactNode
  resetKeys?: readonly unknown[]
  onError?: (error: Error, info: ErrorInfo) => void
}

interface ErrorBoundaryState {
  error: Error | null
}

function sameKeys(previous: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (previous === next) return true
  if (!previous || !next || previous.length !== next.length) return false
  return previous.every((value, index) => Object.is(value, next[index]))
}

export function toError(value: unknown): Error {
  if (value instanceof Error) return value
  return new Error(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value))
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: toError(error) }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info)
  }

  componentDidUpdate(previous: ErrorBoundaryProps): void {
    if (this.state.error && !sameKeys(previous.resetKeys, this.props.resetKeys)) this.setState({ error: null })
  }

  reset = (): void => {
    this.setState({ error: null })
  }

  render(): ReactNode {
    return this.state.error ? this.props.fallback(this.state.error, this.reset) : this.props.children
  }
}
