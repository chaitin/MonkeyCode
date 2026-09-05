import { join } from 'node:path'
import { nativeImage } from 'electron'
import { resourcesDir } from './paths'
import { readPrefs } from './prefs'

// 浏览器里 OAuth 回调落地页：这是 MonkeyAI 唯一出现在浏览器里的一页，只说一件事。
// 没有卡片和装饰，logo + 一行状态 + 一行说明，语言跟应用设置。

type Locale = 'zh-CN' | 'en-US'

const TEXT: Record<Locale, { success: [string, string]; error: [string, (reason: string) => string] }> = {
  'zh-CN': {
    success: ['登录成功', '现在可以关闭这个页面，回到 MonkeyAI 继续。'],
    error: ['登录失败', (reason) => `${reason}。请回到 MonkeyAI 重新登录。`],
  },
  'en-US': {
    success: ['Signed in', 'You can close this tab and return to MonkeyAI.'],
    error: ['Sign-in failed', (reason) => `${reason}. Return to MonkeyAI and try again.`],
  },
}

function locale(): Locale {
  return readPrefs().locale === 'en-US' ? 'en-US' : 'zh-CN'
}

// 图标带透明圆角，按 3 倍尺寸缩放、best 质量，页面里不再套圆角，避免双重边缘
let logoCache: string | null = null
function logoDataUrl(): string {
  if (logoCache !== null) return logoCache
  try {
    logoCache = nativeImage.createFromPath(join(resourcesDir, 'icon.png')).resize({ width: 192, height: 192, quality: 'best' }).toDataURL()
  } catch {
    logoCache = ''
  }
  return logoCache
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const ICON = {
  success:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#22c55e"/><path d="M7 12.4l3.3 3.3L17 9.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  error:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#ef4444"/><path d="M12 7v6.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17" r="1.4" fill="#fff"/></svg>',
}

function render(kind: 'success' | 'error', title: string, body: string, lang: Locale): string {
  const logo = logoDataUrl()
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)} · MonkeyAI</title>
<style>
  :root{--bg:#fff;--fg:#18181b;--muted:#71717a}
  @media(prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#fafafa;--muted:#a1a1aa}}
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
  main{max-width:380px;padding:32px 24px 64px;text-align:center}
  .logo{width:64px;height:64px;margin:0 auto 28px;display:block}
  h1{display:inline-flex;align-items:center;gap:10px;margin:0;font-size:22px;font-weight:600;letter-spacing:-.01em}
  h1 svg{width:22px;height:22px;flex:none}
  p{margin:10px 0 0;color:var(--muted)}
</style>
</head>
<body>
  <main>
    ${logo ? `<img class="logo" src="${logo}" alt="MonkeyAI">` : ''}
    <h1>${ICON[kind]}<span>${escapeHtml(title)}</span></h1>
    <p>${escapeHtml(body)}</p>
  </main>
</body>
</html>`
}

export function successPage(): string {
  const lang = locale()
  const [title, body] = TEXT[lang].success
  return render('success', title, body, lang)
}

export function errorPage(reason: string): string {
  const lang = locale()
  const [title, body] = TEXT[lang].error
  return render('error', title, body(reason), lang)
}
