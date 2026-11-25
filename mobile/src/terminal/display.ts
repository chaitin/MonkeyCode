// WebView 加载晚于 PTY 建连；只保留有界的原始回放，不剥离 ANSI 控制序列。
export class TerminalDisplay {
  private history = '';
  private listener: ((data: string) => void) | null = null;

  write(data: string) {
    this.history = (this.history + data).slice(-262144);
    this.listener?.(data);
  }

  attach(listener: (data: string) => void) {
    this.listener = listener;
    listener(this.history);
    return () => { if (this.listener === listener) this.listener = null; };
  }
}
