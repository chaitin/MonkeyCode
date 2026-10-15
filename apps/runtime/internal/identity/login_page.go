// [INPUT]: 依赖登录语言、回调校验结果与宿主的现代版或兼容版桌面唤起能力。
// [OUTPUT]: 提供 OAuth 回调的授权完成页和错误页 HTML。
// [POS]: identity 的浏览器页面；固定链接只唤起桌面，凭据交换仍由 login.go 完成。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import "html"

// ---- 回调文案与固定唤起入口 ----

// 与 desktop/src/main/app-links.ts 及安装包的协议声明保持一致；不携带 code、state 或 token。
const desktopOpenURL = "monkeyai://open"
const developmentOpenURL = "monkeyai-dev://open"
const legacyDesktopOpenURL = "monkeyai-legacy://open"
const legacyDevelopmentOpenURL = "monkeyai-legacy-dev://open"

func validDesktopReturn(target string) bool {
	return target == desktopOpenURL || target == developmentOpenURL || target == legacyDesktopOpenURL || target == legacyDevelopmentOpenURL
}

type loginPageText struct {
	lang         string
	successTitle string
	successBody  string
	desktopBody  string
	openDesktop  string
	desktopHint  string
	errorTitle   string
	errorBody    func(reason string) string
}

func loginPages(lang string) loginPageText {
	if lang == "en-US" {
		return loginPageText{
			lang: lang, successTitle: "Authorization complete",
			successBody: "Return to MonkeyAI to finish signing in. You can then close this tab.",
			desktopBody: "Choose “Open MonkeyAI” in your browser’s prompt to continue in the app.",
			openDesktop: "Open MonkeyAI",
			desktopHint: "No prompt? Click the button above, or open MonkeyAI manually.",
			errorTitle:  "Sign-in failed",
			errorBody:   func(reason string) string { return reason + ". Return to MonkeyAI and try again." },
		}
	}
	return loginPageText{
		lang: "zh-CN", successTitle: "授权完成",
		successBody: "请回到百智办公继续登录，完成后可以关闭此页面。",
		// 浏览器弹窗里的应用名由各系统的注册信息决定（macOS / Linux 中文系统是百智办公，Windows 是 MonkeyAI），文案不写死
		desktopBody: "请在浏览器弹出的提示中确认打开桌面应用。",
		openDesktop: "打开百智办公",
		desktopHint: "没有弹出提示？点击上方按钮，或手动返回应用。",
		errorTitle:  "登录失败",
		errorBody:   func(reason string) string { return reason + "。请回到百智办公重新登录。" },
	}
}

const (
	iconSuccess = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#22c55e"/><path d="M7 12.4l3.3 3.3L17 9.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`
	iconError   = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#ef4444"/><path d="M12 7v6.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17" r="1.4" fill="#fff"/></svg>`
)

func (p loginPageText) success(desktopReturn string) string {
	if !validDesktopReturn(desktopReturn) {
		return p.render(iconSuccess, p.successTitle, p.successBody, "")
	}
	action := `<a class="button" id="open-desktop" href="` + desktopReturn + `">` + html.EscapeString(p.openDesktop) + `</a>
    <p class="hint">` + html.EscapeString(p.desktopHint) + `</p>`
	return p.render(iconSuccess, p.successTitle, p.desktopBody, action)
}

func (p loginPageText) failure(reason string) string {
	return p.render(iconError, p.errorTitle, p.errorBody(reason), "")
}

// ---- 页面渲染 ----

func (p loginPageText) render(icon, title, body, action string) string {
	return `<!doctype html>
<html lang="` + p.lang + `">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>` + html.EscapeString(title) + ` · MonkeyAI</title>
<style>
  :root{--bg:#fff;--fg:#18181b;--muted:#71717a}
  @media(prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#fafafa;--muted:#a1a1aa}}
  html,body{min-height:100%;margin:0}
  body{min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
  main{max-width:400px;padding:32px 24px 64px;text-align:center}
  h1{display:inline-flex;align-items:center;gap:10px;margin:0;font-size:22px;font-weight:600;letter-spacing:-.01em}
  h1 svg{width:22px;height:22px;flex:none}
  p{margin:12px 0 0;color:var(--muted);text-wrap:balance}
  .button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;margin-top:24px;padding:0 24px;border-radius:8px;background:var(--fg);color:var(--bg);font-size:14px;font-weight:600;text-decoration:none}
  .button:hover{opacity:.85}
  .button:focus-visible{outline:2px solid var(--fg);outline-offset:4px}
  .hint{margin-top:16px;font-size:13px}
</style>
</head>
<body>
  <main>
    <h1>` + icon + `<span>` + html.EscapeString(title) + `</span></h1>
    <p>` + html.EscapeString(body) + `</p>
    ` + action + `
  </main>
  <script>
    // 清除地址栏里的授权参数；即使自动唤起被拦截，按钮仍可重试。
    try { history.replaceState(null, '', location.pathname); } catch {}
    const openDesktop = document.getElementById('open-desktop');
    if (openDesktop) location.href = openDesktop.href;
  </script>
</body>
</html>`
}
