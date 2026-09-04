import { join } from 'node:path'
import { nativeImage } from 'electron'
import { resourcesDir } from './paths'

// 浏览器里 OAuth 回调落地页。只有这一页是"MonkeyAI 自己"出现在浏览器里的地方，
// 所以要像应用：logo、卡片、跟随系统深浅色。文案中英双语，不依赖应用语言设置。

export type CallbackPageKind = 'success' | 'error'

interface CallbackPage {
  kind: CallbackPageKind
  title: string
  titleEn: string
  message: string
  messageEn: string
}

let logoCache: string | null = null
function logoDataUrl(): string {
  if (logoCache !== null) return logoCache
  try {
    logoCache = nativeImage.createFromPath(join(resourcesDir, 'icon.png')).resize({ width: 160 }).toDataURL()
  } catch {
    logoCache = ''
  }
  return logoCache
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export function renderCallbackPage(page: CallbackPage): string {
  const logo = logoDataUrl()
  const ok = page.kind === 'success'
  const icon = ok
    ? '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5l4 4 8-9"/></svg>'
    : '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M10 5v6M10 14.5v.5"/></svg>'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(page.title)} · MonkeyAI</title>
<style>
  :root{color-scheme:light dark;--bg:#f4f4f5;--card:#fff;--fg:#18181b;--muted:#71717a;--border:rgba(0,0,0,.08);--ok:#16a34a;--ok-bg:#dcfce7;--err:#dc2626;--err-bg:#fee2e2}
  @media(prefers-color-scheme:dark){:root{--bg:#0c0c0d;--card:#18181b;--fg:#fafafa;--muted:#a1a1aa;--border:rgba(255,255,255,.1);--ok:#4ade80;--ok-bg:rgba(74,222,128,.28);--err:#f87171;--err-bg:rgba(248,113,113,.28)}}
  *{box-sizing:border-box}
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
  .card{width:100%;max-width:400px;padding:40px 32px 32px;border:1px solid var(--border);border-radius:20px;background:var(--card);box-shadow:0 1px 2px rgba(0,0,0,.04),0 12px 40px -12px rgba(0,0,0,.12);text-align:center}
  .logo{position:relative;width:80px;height:80px;margin:0 auto 20px}
  .logo img{width:80px;height:80px;border-radius:20px;display:block}
  .badge{position:absolute;right:-8px;bottom:-8px;width:30px;height:30px;padding:6px;border-radius:999px;border:3px solid var(--card);background:var(--ok-bg);color:var(--ok)}
  .badge.err{background:var(--err-bg);color:var(--err)}
  .badge svg{width:100%;height:100%;display:block}
  h1{margin:0;font-size:20px;font-weight:600;letter-spacing:-.01em}
  .en{margin:2px 0 0;font-size:13px;color:var(--muted)}
  p{margin:16px 0 0;color:var(--muted);font-size:14px}
  .brand{margin-top:28px;padding-top:16px;border-top:1px solid var(--border);font-size:12px;color:var(--muted);letter-spacing:.02em}
</style>
</head>
<body>
  <main class="card">
    <div class="logo">${logo ? `<img src="${logo}" alt="">` : ''}<span class="badge${ok ? '' : ' err'}">${icon}</span></div>
    <h1>${escapeHtml(page.title)}</h1>
    <div class="en">${escapeHtml(page.titleEn)}</div>
    <p>${escapeHtml(page.message)}<br>${escapeHtml(page.messageEn)}</p>
    <div class="brand">MonkeyAI</div>
  </main>
</body>
</html>`
}

export const successPage = (): string =>
  renderCallbackPage({
    kind: 'success',
    title: '登录成功',
    titleEn: 'Signed in',
    message: '已经回到 MonkeyAI，这个页面可以关闭了。',
    messageEn: 'You can close this tab and return to MonkeyAI.',
  })

export const errorPage = (message: string): string =>
  renderCallbackPage({
    kind: 'error',
    title: '登录失败',
    titleEn: 'Sign-in failed',
    message: `${message}。请回到 MonkeyAI 重新登录。`,
    messageEn: 'Return to MonkeyAI and try again.',
  })
