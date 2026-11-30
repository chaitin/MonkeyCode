package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type draftAvatarStorage struct {
	reviewBlobs
	writes int
}

func (s *draftAvatarStorage) Put(ctx context.Context, key string, data []byte, mime string) error {
	s.writes++
	return s.reviewBlobs.Put(ctx, key, data, mime)
}

func testFirstDraftAvatars(t *testing.T, handler http.Handler, storage *draftAvatarStorage, decide func(string, string)) {
	for _, path := range []string{"/member/experts", "/member/kb"} {
		t.Run(path, func(t *testing.T) {
			upload := func(method, id, actor string, tint byte, want int) (resource.Object, []byte) {
				t.Helper()
				img := image.NewRGBA(image.Rect(0, 0, 1, 1))
				img.SetRGBA(0, 0, color.RGBA{R: tint, A: 255})
				var photo, body bytes.Buffer
				if err := png.Encode(&photo, img); err != nil {
					t.Fatal(err)
				}
				mime := "application/json"
				meta := resource.Object{"name": "测试草稿头像"}
				if path == "/member/experts" {
					meta["prompt"] = "审核测试"
					meta["avatar"] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(photo.Bytes())
					if err := json.NewEncoder(&body).Encode(meta); err != nil {
						t.Fatal(err)
					}
				} else {
					w := multipart.NewWriter(&body)
					mime = w.FormDataContentType()
					metadata, err := json.Marshal(meta)
					if err != nil {
						t.Fatal(err)
					}
					if err = w.WriteField("metadata", string(metadata)); err != nil {
						t.Fatal(err)
					}
					f, err := w.CreateFormFile("avatar", "avatar.png")
					if err != nil {
						t.Fatal(err)
					}
					if _, err = f.Write(photo.Bytes()); err != nil {
						t.Fatal(err)
					}
					if err = w.Close(); err != nil {
						t.Fatal(err)
					}
				}
				target := path
				if id != "" {
					target += "/" + id
				}
				req := httptest.NewRequest(method, target, &body)
				req.Header.Set("Authorization", "Bearer "+actor)
				req.Header.Set("Content-Type", mime)
				resp := httptest.NewRecorder()
				handler.ServeHTTP(resp, req)
				if resp.Code != want {
					t.Fatalf("%s %s: 得到 %d，预期 %d: %s", method, target, resp.Code, want, resp.Body.String())
				}
				var out resource.Object
				if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil {
					t.Fatal(err)
				}
				return out, photo.Bytes()
			}
			first, _ := upload("POST", "", "author", 1, 202)
			id, approval := first.String("resource_id"), first.String("approval_id")
			if id == "" || approval == "" {
				t.Fatal(first)
			}
			read := func(want int, photo []byte) {
				t.Helper()
				req := httptest.NewRequest("GET", path+"/"+id+"/avatar", nil)
				req.Header.Set("Authorization", "Bearer author")
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, req)
				if w.Code != want || (want == 200 && !bytes.Equal(w.Body.Bytes(), photo)) {
					t.Fatalf("正式头像响应错误: %d，预期 %d", w.Code, want)
				}
			}
			deny := func(target string) {
				t.Helper()
				before := storage.writes
				upload("PUT", target, "other", 99, 404)
				if storage.writes != before {
					t.Fatal("非所有者请求不应写入头像文件")
				}
			}
			deny(id)
			deny(resource.ID())
			next, _ := upload("PUT", id, "author", 2, 202)
			if next.String("approval_id") != approval || next.String("resource_id") != id {
				t.Fatal(next)
			}
			read(404, nil)
			decide(approval, "rejected")
			deny(id)
			resubmitted, imageData := upload("PUT", id, "author", 3, 202)
			newRequest := resubmitted.String("approval_id")
			if newRequest == "" || newRequest == approval || resubmitted.String("resource_id") != id {
				t.Fatal(resubmitted)
			}
			read(404, nil)
			decide(newRequest, "approved")
			read(200, imageData)
			deny(id)
		})
	}
}
