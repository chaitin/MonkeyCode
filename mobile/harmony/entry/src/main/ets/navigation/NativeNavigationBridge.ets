/** UI 线程专用：在 RN 导航意图与 ArkUI Navigation 之间传递，不创建第二个 RNInstance。 */
export interface NativePageRequest {
  key: string;
  name: string;
  depth: number;
  route: string;
  background: string;
  reduced: boolean;
  reset: boolean;
}

export class NativeNavigationBridge {
  static onNavigate: ((request: NativePageRequest) => void) | undefined = undefined;
  static pending: NativePageRequest | undefined = undefined;
  static ready: Set<string> = new Set<string>();
  static navigate(request: NativePageRequest): void {
    NativeNavigationBridge.pending = request;
    NativeNavigationBridge.onNavigate?.(request);
  }
}
