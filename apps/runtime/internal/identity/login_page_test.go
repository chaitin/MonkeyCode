// [INPUT]: 依赖回调页渲染、Authorize 与控制面 HTTP 替身。
// [OUTPUT]: 验证十语入口与书写方向、错误转义及 state 校验对桌面唤起的限制。
// [POS]: 浏览器回调边界回归；不调用操作系统的协议处理器。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"errors"
	"html"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestLoginPageDesktopReturn(t *testing.T) {
	for _, lang := range []string{"zh-CN", "en-US", "zh-TW", "ja-JP", "ko-KR", "es-419", "fr-FR", "de-DE", "ru-RU", "ar", "unknown"} {
		t.Run(lang, func(t *testing.T) {
			pages := loginPages(lang)
			page := pages.success(desktopOpenURL)
			wantLang, dir := lang, "ltr"
			if lang == "unknown" {
				wantLang = "zh-CN"
			}
			if lang == "ar" {
				dir = "rtl"
			}
			if !strings.Contains(page, `lang="`+wantLang+`" dir="`+dir+`"`) {
				t.Fatalf("wrong document language or direction for %q", lang)
			}
			for _, want := range []string{`href="` + desktopOpenURL + `"`, pages.openDesktop, html.EscapeString(pages.desktopBody), html.EscapeString(pages.desktopHint)} {
				if !strings.Contains(page, want) {
					t.Errorf("missing desktop return content: %s", want)
				}
			}
			if strings.Contains(pages.success(""), desktopOpenURL) {
				t.Fatal("a host without protocol support must not show the desktop link")
			}
			development := pages.success(developmentOpenURL)
			if !strings.Contains(development, `href="`+developmentOpenURL+`"`) || strings.Contains(development, desktopOpenURL) {
				t.Fatal("development login must only open the development app")
			}
			reason := `<script>alert("untrusted")</script>`
			failure := pages.failure(reason)
			if strings.Contains(failure, reason) || !strings.Contains(failure, html.EscapeString(reason)) || strings.Contains(failure, desktopOpenURL) {
				t.Fatal("failure must escape the server reason and never offer a desktop link")
			}
		})
	}
}

func TestLoginRejectsUnknownDesktopReturn(t *testing.T) {
	for _, target := range []string{"javascript:alert(1)", "https://example.invalid", desktopOpenURL + "?code=secret", developmentOpenURL + "/other", legacyDesktopOpenURL + "?code=secret", legacyDevelopmentOpenURL + "#secret", "monkeyai-legacy://other", "monkeyai-legacy://open/"} {
		opened := false
		_, err := Authorize(context.Background(), LoginOptions{ServerURL: "https://example.invalid", DesktopReturn: target, Authorize: func(string) { opened = true }})
		var oauth *OAuthError
		if !errors.As(err, &oauth) || oauth.Code != "invalid_desktop_return" || opened {
			t.Fatalf("unknown desktop return was not rejected before authorization: %q %v", target, err)
		}
		if strings.Contains(loginPages("en-US").success(target), `id="open-desktop"`) {
			t.Fatal("unknown return URL must never become an actionable browser link")
		}
	}
}

func TestDesktopReturnRequiresMatchingOAuthState(t *testing.T) {
	for _, target := range []string{desktopOpenURL, developmentOpenURL, legacyDesktopOpenURL, legacyDevelopmentOpenURL} {
		t.Run(target, func(t *testing.T) { testDesktopReturnState(t, target) })
	}
}

func testDesktopReturnState(t *testing.T, target string) {
	stub := newOAuthStub(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	addresses := make(chan string, 1)
	finished := make(chan error, 1)
	go func() {
		session, err := Authorize(ctx, LoginOptions{
			ServerURL: stub.server.URL, DesktopReturn: target,
			Authorize: func(address string) { addresses <- address },
		})
		if session != nil {
			session.Discard()
		}
		finished <- err
	}()
	var address string
	select {
	case address = <-addresses:
	case <-ctx.Done():
		t.Fatal("authorization did not start")
	}
	authorize, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	query := authorize.Query()
	callback := query.Get("redirect_uri")
	client := &http.Client{Timeout: 5 * time.Second}
	for _, state := range []string{"wrong-state", query.Get("state")} {
		response, err := client.Get(callback + "?" + url.Values{"state": {state}, "code": {"fixture-code"}}.Encode())
		if err != nil {
			t.Fatal(err)
		}
		body, readErr := io.ReadAll(response.Body)
		response.Body.Close()
		if readErr != nil {
			t.Fatal(readErr)
		}
		valid := state == query.Get("state")
		if (response.StatusCode == http.StatusOK) != valid || strings.Contains(string(body), target) != valid {
			t.Fatalf("callback state validation disagrees with desktop return: status=%d valid=%v", response.StatusCode, valid)
		}
	}
	select {
	case err := <-finished:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal("login did not finish after the matching callback")
	}
}
