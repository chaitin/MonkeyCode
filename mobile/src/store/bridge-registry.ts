/**
 * [INPUT]: 依赖 store/sessions 的 SessionRuntime 类型；不依赖任何具体实现。
 * [OUTPUT]: 提供"每个运行时只建一次交互桥"的登记处。
 * [POS]: chat 与 sessions 之间的解耦点——桥由 chat 提供实现，由 sessions 触发创建。
 * [PROTOCOL]: sessions 在拿到运行时后调 ensureRuntimeBridge；chat 模块加载时注册工厂。
 *             工厂尚未注册时不做任何标记，之后注册也不会补建已有运行时——
 *             那些运行时会在下次 ensureRuntimeBridge 时建（列表刷新每次都会问）。
 */
import type { SessionRuntime } from './sessions';

type BridgeFactory = (runtime: SessionRuntime) => void;

let factory: BridgeFactory | null = null;
const started = new WeakSet<SessionRuntime>();

/** chat 模块加载时调用一次。 */
export function setBridgeFactory(next: BridgeFactory): void {
  factory = next;
}

/**
 * 确保这个运行时已经挂上交互桥。
 *
 * 用 WeakSet 记录：连接被回收（releaseRuntime 断连并从表里删掉）后，
 * 下次 acquireRuntime 会新建对象，自然重新建桥。
 */
export function ensureRuntimeBridge(runtime: SessionRuntime): void {
  if (!factory || started.has(runtime)) return;
  started.add(runtime);
  factory(runtime);
}

/** 测试用：忘掉已建记录，让下次调用重新建桥。 */
export function resetBridgeRegistryForTests(): void {
  factory = null;
}
