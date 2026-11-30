/**
 * [INPUT]: 依赖 popup.html 的 DOM 容器及 Chrome 消息、标签页与权限 API。
 * [OUTPUT]: 展示当前页控制状态，发送连接、暂停和停止请求，申请下载权限；标题和文案按语言显示百智办公 / MonkeyAI。
 * [POS]: 扩展 popup 的交互入口；向 worker 查询状态，文案语言跟随桌面宿主。状态请求及下载权限查询只更新当前一轮界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { desktopLanguageDirection } from '@monkeyai/protocol/desktop-locale'
import { popupLanguage } from './popup-locale'

// The popup answers one question: what can MonkeyAI do with the tab in front of
// you, right now. Everything that does not apply to the current state is absent
// rather than offered and ignored.
interface Grant { id: string; tabId: number; state: string }
interface Status { connected?: boolean; error?: string; reason?: string; locale?: string; grants?: Grant[] }

const main = document.getElementById('main')!
const statusLine = document.getElementById('status')!
const heading = document.getElementById('title')!
let latestRequest = 0
let currentTabId: number | undefined
let downloadDenied = false

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
function button(label: string, variant: 'primary' | 'secondary' | 'link', onClick: () => void): HTMLButtonElement {
  const node = element('button', variant === 'primary' ? '' : variant)
  node.type = 'button'
  node.textContent = label
  node.addEventListener('click', onClick)
  return node
}

async function request(action: string, grantId?: string): Promise<void> {
  const sequence = ++latestRequest
  try {
    const result: Status = await chrome.runtime.sendMessage({ action, grantId })
    if (sequence !== latestRequest) return
    if (result.error) throw new Error(result.error)
    if (action !== 'status') downloadDenied = false
    await render(result, sequence)
  } catch {
    if (sequence !== latestRequest) return
    downloadDenied = false
    await render({ connected: false, failed: true }, sequence)
  }
}

async function render(status: Status & { failed?: boolean }, sequence: number): Promise<void> {
  const { locale, labels: s } = popupLanguage(status.connected ? status.locale : undefined, navigator.languages)
  document.documentElement.lang = locale
  document.documentElement.dir = desktopLanguageDirection(locale)
  document.title = s.title
  heading.textContent = s.title
  statusLine.textContent = status.connected ? s.connected : s.offline
  main.replaceChildren()
  const grants = status.grants ?? []
  const mine = grants.find(grant => grant.tabId === currentTabId)
  const others = grants.length - (mine ? 1 : 0)

  if (!status.connected) {
    downloadDenied = false
    main.append(element('p', '', status.failed ? s.failed : s.offlineBody))
    main.append(button(s.reconnect, 'primary', () => void request('connect')))
  } else if (mine) {
    main.append(element('p', '', mine.state === 'paused' ? s.paused : s.current))
    const actions = element('div', 'actions')
    if (mine.state !== 'paused') actions.append(button(s.takeOver, 'secondary', () => void request('pause', mine.id)))
    actions.append(button(s.stop, 'secondary', () => void request('revoke', mine.id)))
    main.append(actions)
  } else {
    main.append(element('p', '', s.idleBody))
  }
  if (status.connected && others > 0) main.append(element('p', 'hint', s.others.replace('{{count}}', new Intl.NumberFormat(locale).format(others))))

  if (status.connected) {
    const granted = await chrome.permissions.contains({ permissions: ['downloads'] }).catch(() => false)
    if (sequence !== latestRequest) return
    if (granted) {
      downloadDenied = false
      main.append(element('p', 'hint', s.downloadsOn))
    } else {
      if (downloadDenied) main.append(element('p', 'feedback', s.downloadsDenied))
      main.append(button(s.downloadsOff, 'link', () => {
        void chrome.permissions.request({ permissions: ['downloads'] }).catch(() => false).then(allowed => {
          downloadDenied = !allowed
          void request('status')
        })
      }))
    }
  }
  main.append(element('p', 'hint', s.footnote))
}

chrome.runtime.onMessage.addListener(message => { if (message?.type === 'browser-control:status') void request('status') })
void (async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  currentTabId = tab?.id
  await request('status')
})()
