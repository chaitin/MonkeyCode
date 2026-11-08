/**
 * [INPUT]: 依赖 popup.html 的 DOM 容器及 Chrome 消息、标签页与权限 API。
 * [OUTPUT]: 展示当前页控制状态，发送连接、暂停和停止请求，申请下载权限；标题和文案按语言显示百智办公 / MonkeyAI。
 * [POS]: 扩展 popup 的交互入口；向 worker 查询状态，文案语言跟随桌面宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// The popup answers one question: what can MonkeyAI do with the tab in front of
// you, right now. Everything that does not apply to the current state is absent
// rather than offered and ignored.
interface Grant { id: string; tabId: number; state: string }
interface Status { connected?: boolean; error?: string; reason?: string; locale?: string; grants?: Grant[] }

const zh = {
  title: '百智办公浏览器助手',
  connected: '已连接百智办公', offline: '未连接桌面应用',
  offlineBody: '打开百智办公桌面应用，在「设置 → 浏览器」里完成连接。', reconnect: '重新连接',
  idleBody: '百智办公可以使用这个浏览器里的所有页面。它用到哪个页面，这里就会显示哪个。',
  current: '百智办公正在使用这个标签页。', others: '百智办公还在使用另外 {{count}} 个标签页。',
  paused: '这个标签页已暂停，等你在桌面应用里恢复。',
  takeOver: '我来操作', stop: '停止使用',
  downloadsOn: '已允许百智办公管理它发起的下载。', downloadsOff: '允许百智办公管理它发起的下载',
  downloadsDenied: '浏览器拒绝了下载权限。',
  failed: '没有完成。确认百智办公桌面应用正在运行，然后重试。',
  footnote: '随时可以在这里或桌面应用里停止。登录和验证码请你自己完成。',
}
const en: typeof zh = {
  title: 'MonkeyAI Browser',
  connected: 'Connected to MonkeyAI', offline: 'Desktop app not connected',
  offlineBody: 'Open the MonkeyAI desktop app and finish the connection in Settings → Browser.', reconnect: 'Reconnect',
  idleBody: 'MonkeyAI can use every page in this browser. Whichever page it works on shows up here.',
  current: 'MonkeyAI is using this tab.', others: 'MonkeyAI is also using {{count}} other tab(s).',
  paused: 'This tab is paused until you resume it in the desktop app.',
  takeOver: 'Take over', stop: 'Stop using it',
  downloadsOn: 'MonkeyAI may manage downloads it starts.', downloadsOff: 'Let MonkeyAI manage downloads it starts',
  downloadsDenied: 'The browser did not grant download permission.',
  failed: 'That did not go through. Check that the MonkeyAI desktop app is running, then retry.',
  footnote: 'Stop at any time, here or in the desktop app. Complete sign-in and verification yourself.',
}
/** The desktop's language wins: this popup is part of that app, not of the browser. */
function strings(locale?: string): typeof zh {
  const tag = (locale || navigator.language).toLowerCase()
  return tag.startsWith('zh') ? zh : en
}

const main = document.getElementById('main')!
const statusLine = document.getElementById('status')!
const heading = document.getElementById('title')!
let currentTabId: number | undefined
let feedback = ''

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
  try {
    const result: Status = await chrome.runtime.sendMessage({ action, grantId })
    if (result.error) throw new Error(result.error)
    if (action !== 'status') feedback = ''
    await render(result)
  } catch {
    feedback = ''
    await render({ connected: false, failed: true } as Status & { failed: boolean })
  }
}

async function render(status: Status & { failed?: boolean }): Promise<void> {
  const s = strings(status.locale)
  document.title = s.title
  heading.textContent = s.title
  statusLine.textContent = status.connected ? s.connected : s.offline
  main.replaceChildren()
  const grants = status.grants ?? []
  const mine = grants.find(grant => grant.tabId === currentTabId)
  const others = grants.length - (mine ? 1 : 0)

  if (!status.connected) {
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
  if (feedback) main.append(element('p', 'feedback', feedback))
  if (status.connected && others > 0) main.append(element('p', 'hint', s.others.replace('{{count}}', String(others))))

  if (status.connected) {
    const granted = await chrome.permissions.contains({ permissions: ['downloads'] }).catch(() => false)
    if (granted) main.append(element('p', 'hint', s.downloadsOn))
    else main.append(button(s.downloadsOff, 'link', () => {
      void chrome.permissions.request({ permissions: ['downloads'] }).then(allowed => {
        feedback = allowed ? s.downloadsOn : s.downloadsDenied
        void request('status')
      }).catch(() => {})
    }))
  }
  main.append(element('p', 'hint', s.footnote))
}

chrome.runtime.onMessage.addListener(message => { if (message?.type === 'browser-control:status') void request('status') })
void (async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  currentTabId = tab?.id
  await request('status')
})()
