package httpserver

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// 签名地址里的路径只解码一次：名字里本来就有 % 或 %20 的文件也要能取到（与 TS 内核一致）
func TestSignedLinksDecodeThePathExactlyOnce(t *testing.T) {
	workspace := t.TempDir()
	for _, name := range []string{"100%.svg", "literal%20space.svg", "plain space.svg"} {
		if err := os.WriteFile(filepath.Join(workspace, name), []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const sessionID = "11111111-1111-4111-8111-111111111111"
	files := NewWorkspaceFiles(func(string) string { return workspace })
	server, err := Start(Options{Token: "token-for-tests", Files: files.Serve, Log: func(string) {}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	for _, name := range []string{"100%.svg", "literal%20space.svg", "plain space.svg"} {
		link, err := files.Link(sessionID, name, 0, false)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			request, _ := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", server.Port, link), nil)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != http.StatusOK {
				t.Fatalf("%s %s (%s): %d", method, name, link, response.StatusCode)
			}
		}
	}
	// 伪造的路径仍然拒绝
	response, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/files/%s.0.bad/100%%25.svg", server.Port, sessionID))
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("forged grant: %d", response.StatusCode)
	}
}

func TestFilesServesAudioMimeTypesAndRanges(t *testing.T) {
	workspace := t.TempDir()
	types := map[string]string{
		"视频容器-音频.wav": "audio/wav",
		"voice.mp3":   "audio/mpeg",
		"voice.m4a":   "audio/mp4",
		"voice.WAV":   "audio/wav",
	}
	const content = "RIFFtestWAVEdata"
	const sessionID = "33333333-3333-4333-8333-333333333333"
	files := NewWorkspaceFiles(func(string) string { return workspace })
	server, err := Start(Options{Token: "token-for-tests", Files: files.Serve, Log: func(string) {}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	for name, mimeType := range types {
		t.Run(name, func(t *testing.T) {
			if err := os.WriteFile(filepath.Join(workspace, name), []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
			link, err := files.Link(sessionID, name, 0, false)
			if err != nil {
				t.Fatal(err)
			}
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				for _, partial := range []bool{false, true} {
					request, err := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", server.Port, link), nil)
					if err != nil {
						t.Fatal(err)
					}
					status, body := http.StatusOK, content
					if partial {
						request.Header.Set("Range", "bytes=4-7")
						status, body = http.StatusPartialContent, content[4:8]
					}
					response, err := http.DefaultClient.Do(request)
					if err != nil {
						t.Fatal(err)
					}
					data, err := io.ReadAll(response.Body)
					response.Body.Close()
					if err != nil {
						t.Fatal(err)
					}
					if response.StatusCode != status || response.Header.Get("Content-Type") != mimeType {
						t.Fatalf("%s partial=%v: status %d, MIME %q; want %d, %q", method, partial, response.StatusCode, response.Header.Get("Content-Type"), status, mimeType)
					}
					if response.Header.Get("Accept-Ranges") != "bytes" || response.Header.Get("Content-Length") != fmt.Sprint(len(body)) {
						t.Fatalf("%s partial=%v: unexpected headers %v", method, partial, response.Header)
					}
					if partial && response.Header.Get("Content-Range") != fmt.Sprintf("bytes 4-7/%d", len(content)) {
						t.Fatalf("unexpected content range %q", response.Header.Get("Content-Range"))
					}
					if method == http.MethodHead {
						body = ""
					}
					if string(data) != body {
						t.Fatalf("%s partial=%v: body %q, want %q", method, partial, data, body)
					}
				}
			}
		})
	}
}

// office 文件走 /files 流式下发：扩展名要映射到 OOXML 的 MIME，预览窗口才认识。
func TestFilesServesOfficeMimeTypes(t *testing.T) {
	workspace := t.TempDir()
	types := map[string]string{
		"a.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		"b.pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
		"c.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	}
	for name := range types {
		if err := os.WriteFile(filepath.Join(workspace, name), []byte("office"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	const sessionID = "22222222-2222-4222-8222-222222222222"
	files := NewWorkspaceFiles(func(string) string { return workspace })
	server, err := Start(Options{Token: "token-for-tests", Files: files.Serve, Log: func(string) {}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	for name, want := range types {
		link, err := files.Link(sessionID, name, 0, false)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		response, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d%s", server.Port, link))
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("%s: status %d", name, response.StatusCode)
		}
		if got := response.Header.Get("Content-Type"); got != want {
			t.Fatalf("%s: content-type %q, want %q", name, got, want)
		}
	}
}
