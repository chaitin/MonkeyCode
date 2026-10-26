/**
 * [INPUT]: 依赖 xterm、Unicode 字素提供方、共享滚动历史、运行端尺寸事件和用户输入回调。
 * [OUTPUT]: 创建保留显示与标题的终端适配，按 write 完成确认输出。
 * [POS]: 终端显示适配；协议自动应答归 runtime，尺寸只按服务端事件应用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ITheme, Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import { TERMINAL_SCROLLBACK, TerminalUtf8, terminalBytes, type TerminalServerFrame, type TerminalSize } from '@monkeyai/protocol'
import type { TerminalDisplay } from '@/services/terminal'

export interface WorkspaceTerminalDisplay extends TerminalDisplay {
  terminal: Terminal
  element: HTMLDivElement
  readonly title: string
  subscribeTitle(listener: () => void): () => void
  measure(): TerminalSize | null
  mount(container: HTMLElement): void
  theme(value: ITheme): void
  link(handler: (url: string) => void): void
}

/** 查询默认处理仍执行显示副作用；只在本次同步解析栈内丢弃自动回应。 */
export function terminalReplyGuard(term: Terminal, input: (data: Uint8Array) => void): () => void {
  let protocolTurn = false
  const suppress = () => { protocolTurn = true; queueMicrotask(() => { protocolTurn = false }); return false }
  const disposables = [
    ...[{ final: 'c' }, { prefix: '>', final: 'c' }, { final: 'n' }, { prefix: '?', final: 'n' }, { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }, { final: 't' }]
      .map(id => term.parser.registerCsiHandler(id, suppress)),
    term.parser.registerEscHandler({ final: 'Z' }, suppress),
    term.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, suppress),
    ...[4, 10, 11, 12].map(id => term.parser.registerOscHandler(id, data => data.split(';').includes('?') ? suppress() : false)),
    term.parser.registerOscHandler(52, () => true),
    term.onData(data => { if (!protocolTurn) input(new TextEncoder().encode(data)) }),
    term.onBinary(data => input(Uint8Array.from(data, char => char.charCodeAt(0)))),
  ]
  return () => { for (const disposable of disposables) disposable.dispose() }
}

export async function createTerminalDisplay(options: { theme: ITheme; input(data: Uint8Array): void; link(url: string): void }): Promise<WorkspaceTerminalDisplay> {
  let openLink = options.link
  const [{ Terminal }, { FitAddon }, { WebLinksAddon }, { UnicodeGraphemesAddon }] = await Promise.all([
    import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/addon-web-links'), import('@xterm/addon-unicode-graphemes'),
  ])
  const term = new Terminal({ cols: 80, rows: 24, fontFamily: 'Menlo, Consolas, monospace', fontSize: 12, lineHeight: 1.25,
    scrollback: TERMINAL_SCROLLBACK, cursorBlink: true, disableStdin: true, allowProposedApi: true, allowTransparency: true, macOptionClickForcesSelection: true, theme: options.theme,
    windowOptions: { getWinSizeChars: true, getScreenSizeChars: true }, linkHandler: { activate: (_event, url) => openLink(url) } })
  term.loadAddon(new UnicodeGraphemesAddon())
  const fit: FitAddon = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_event, url) => openLink(url)))
  const releaseReplies = terminalReplyGuard(term, options.input)
  let title = ''
  const titleListeners = new Set<() => void>()
  const setTitle = (value: string) => { title = value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 512); for (const listener of titleListeners) listener() }
  const titleSubscription = term.onTitleChange(setTitle)
  const decoder = new TerminalUtf8()
  const element = document.createElement('div')
  element.className = 'workspace-terminal-content'
  let opened = false, disposed = false
  const write = (data: Uint8Array): Promise<void> => new Promise(resolve => { if (!data.length || disposed) resolve(); else term.write(data, resolve) })
  const display: WorkspaceTerminalDisplay = {
    terminal: term, element,
    get title() { return title },
    subscribeTitle(listener) { titleListeners.add(listener); return () => { titleListeners.delete(listener) } },
    mount(container) { container.append(element); if (!opened) { term.open(element); opened = true }; term.refresh(0, term.rows - 1) },
    measure() {
      const width = element.style.minWidth
      element.style.minWidth = '0'
      const size = fit.proposeDimensions()
      element.style.minWidth = width
      return size && size.cols >= 2 && size.rows >= 1 ? { cols: Math.min(500, size.cols), rows: Math.min(300, size.rows) } : null
    },
    theme(value) { term.options.theme = value },
    memory() { return (term.buffer.normal.length + term.buffer.alternate.length) * term.cols * 128 },
    link(handler) { openLink = handler },
    reset(size) { decoder.reset(); setTitle(''); term.reset(); term.resize(size.cols, size.rows) },
    async write(frame: Extract<TerminalServerFrame, { type: 'output' | 'size' | 'exit' }>) {
      if (frame.type === 'output') await write(decoder.write(terminalBytes(frame.data)))
      else if (frame.type === 'size') { term.resize(frame.cols, frame.rows); sizeElement() }
      else { await write(decoder.finish()); term.options.disableStdin = true }
    },
    dispose() { disposed = true; releaseReplies(); titleSubscription.dispose(); titleListeners.clear(); term.dispose(); element.remove() },
  }
  const sizeElement = () => {
    const screen = element.querySelector<HTMLElement>('.xterm-screen')
    if (screen?.style.width) element.style.minWidth = screen.style.width
  }
  term.onResize(sizeElement)
  return display
}
