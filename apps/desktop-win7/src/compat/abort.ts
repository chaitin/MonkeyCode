/**
 * [INPUT]: 依赖 AbortController、弱引用与终结回调。
 * [OUTPUT]: 提供组合取消信号，并清理输入监听。
 * [POS]: Win7 宿主边界；从老分支逐文件复核迁移。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
type Registration = [AbortSignal, () => void]
const keepController = Symbol('abort-controller')

function release(registrations: Registration[]): void {
  for (const [signal, listener] of registrations.splice(0)) signal.removeEventListener('abort', listener)
}

const collected = new FinalizationRegistry<Registration[]>(release)

function listenerFor(controller: WeakRef<AbortController>, source: AbortSignal, registrations: Registration[]): () => void {
  return () => {
    const target = controller.deref()
    if (target) target.abort(source.reason)
    release(registrations)
  }
}

/** Node 16 的组合信号；输入不持有已无调用方的输出。 */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (!Array.isArray(signals)) throw new TypeError('signals must be an array')
  for (const signal of signals) {
    if (!(signal instanceof AbortSignal)) throw new TypeError('signals must contain AbortSignal instances')
  }
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return controller.signal
    }
  }
  const registrations: Registration[] = []
  const reference = new WeakRef(controller)
  // 输出存活时保留控制器；输入只持有弱引用。
  Object.defineProperty(controller.signal, keepController, { value: controller })
  for (const signal of new Set(signals)) {
    const listener = listenerFor(reference, signal, registrations)
    registrations.push([signal, listener])
    signal.addEventListener('abort', listener, { once: true })
  }
  collected.register(controller, registrations)
  return controller.signal
}
