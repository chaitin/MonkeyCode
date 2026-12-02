package kb

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestParallelImageDescriptions(t *testing.T) {
	for _, limit := range []int{1, 3, 10, 20} {
		t.Run(fmt.Sprint(limit), func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			var source strings.Builder
			labels := map[string]string{}
			for i := 0; i < 40; i++ {
				img := image.NewRGBA(image.Rect(0, 0, 1, 1))
				img.Set(0, 0, color.RGBA{R: uint8(i), A: 255})
				var b bytes.Buffer
				if err := png.Encode(&b, img); err != nil {
					t.Fatal(err)
				}
				labels[imageHash(b.Bytes())] = fmt.Sprintf("description-%02d", i)
				fmt.Fprintf(&source, `<img src="data:image/png;base64,%s">`, base64.StdEncoding.EncodeToString(b.Bytes()))
			}
			// Repeated image positions must reuse the same result.
			source.WriteString(source.String())
			started := make(chan struct{}, 40)
			release := make(chan struct{})
			var active, peak, calls atomic.Int32
			done := make(chan error, 1)
			go func() {
				got, err := describeDocumentImagesParallel(ctx, source.String(), "html", limit, func(ctx context.Context, data []byte, _ string) (string, error) {
					n := active.Add(1)
					defer active.Add(-1)
					calls.Add(1)
					for old := peak.Load(); n > old; old = peak.Load() {
						if peak.CompareAndSwap(old, n) {
							break
						}
					}
					started <- struct{}{}
					select {
					case <-release:
					case <-ctx.Done():
						return "", ctx.Err()
					}
					return labels[imageHash(data)], nil
				})
				if err == nil {
					previous := -1
					for i := 0; i < 40; i++ {
						pos := strings.Index(got, fmt.Sprintf("description-%02d", i))
						if pos <= previous {
							err = errors.New("image order changed")
							break
						}
						previous = pos
					}
					if strings.Contains(got, "base64") {
						err = errors.New("base64 remains")
					}
				}
				done <- err
			}()
			for i := 0; i < limit; i++ {
				select {
				case <-started:
				case <-ctx.Done():
					t.Fatal("workers did not run concurrently")
				}
			}
			close(release)
			if err := <-done; err != nil {
				t.Fatal(err)
			}
			if peak.Load() != int32(limit) || calls.Load() != 40 {
				t.Fatalf("peak=%d calls=%d", peak.Load(), calls.Load())
			}
		})
	}
}

func TestVisionGateSharedLimitAndCancellation(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var gate visionGate
	limit := func(context.Context) (int, error) { return 1, nil }
	release, err := gate.acquire(ctx, limit)
	if err != nil {
		t.Fatal(err)
	}
	canceled, stop := context.WithCancel(ctx)
	stop()
	if _, err = gate.acquire(canceled, limit); !errors.Is(err, context.Canceled) {
		t.Fatalf("err=%v", err)
	}
	release()
	release() // Idempotent release must not create extra capacity.
	var wg sync.WaitGroup
	var active, peak atomic.Int32
	for i := 0; i < 20; i++ {
		wg.Go(func() {
			release, err := gate.acquire(ctx, limit)
			if err != nil {
				t.Error(err)
				return
			}
			defer release()
			n := active.Add(1)
			for old := peak.Load(); n > old; old = peak.Load() {
				if peak.CompareAndSwap(old, n) {
					break
				}
			}
			active.Add(-1)
		})
	}
	wg.Wait()
	if peak.Load() != 1 {
		t.Fatalf("peak=%d", peak.Load())
	}
}

func TestVisionConcurrencyConfiguration(t *testing.T) {
	for _, n := range []int{-1, 0, 1, 10, 20, 21} {
		in := knowledgeModelInput{Kind: "vision", ModelID: "v", BaseURL: "https://example.test", Protocol: "openai_chat_completions", MaxOutputTokens: 8192, Enabled: new(true), Concurrency: &n}
		err := validateKnowledgeModel(&in)
		if (err == nil) != (n >= 1 && n <= 20) {
			t.Fatalf("n=%d err=%v", n, err)
		}
	}
	for _, raw := range []string{`{"kind":"vision","advanced_config":{}}`, `{"kind":"vision","advanced_config":{"concurrency":10}}`} {
		_, obj, err := knowledgeModel([]byte(raw))
		if err != nil {
			t.Fatal(err)
		}
		expected := 1
		if strings.Contains(raw, "10") {
			expected = 10
		}
		if n := knowledgeVisionConcurrency(publicKnowledgeModel(obj)); n != expected {
			t.Fatalf("n=%d", n)
		}
	}
}

func TestVisionConcurrencyPersists(t *testing.T) {
	pool, _ := kbTestPool(t)
	s := NewService(resource.NewStore(pool), nil)
	in := knowledgeModelInput{Kind: "vision", ModelID: "v", BaseURL: "https://example.test", APIKey: "key", Protocol: "openai_chat_completions", MaxOutputTokens: 8192, Enabled: new(true)}
	for _, n := range []*int{nil, new(10), nil, new(1)} {
		in.Concurrency = n
		out, err := s.saveKnowledgeModel(t.Context(), in)
		if err != nil {
			t.Fatal(err)
		}
		actual, err := s.visionConcurrency(t.Context())
		if err != nil || actual != knowledgeVisionConcurrency(out) {
			t.Fatalf("actual=%d out=%v err=%v", actual, out, err)
		}
		if n != nil && actual != *n {
			t.Fatalf("actual=%d want=%d", actual, *n)
		}
	}
}

func TestParallelImageFailuresDoNotInterruptLearning(t *testing.T) {
	for _, failures := range []int{2, 3} {
		t.Run(fmt.Sprint(failures), func(t *testing.T) {
			source := `<p>前文</p><img src="data:image/png;base64,` + base64.StdEncoding.EncodeToString(avatarImage(t, "png")) + `"><img src="data:image/webp;base64,` + base64.StdEncoding.EncodeToString(avatarImage(t, "webp")) + `"><p>后文</p>`
			var pngCalls, webpCalls atomic.Int32
			got, err := describeDocumentImagesParallel(t.Context(), source, "html", 2, func(ctx context.Context, _ []byte, mime string) (string, error) {
				if mime == "image/png" {
					if pngCalls.Add(1) <= int32(failures) {
						return "", errors.New("model failed")
					}
					return "恢复成功", nil
				}
				webpCalls.Add(1)
				return "另一张图片描述", nil
			})
			expected := "恢复成功"
			if failures == 3 {
				expected = "图片识别失败"
			}
			if err != nil || pngCalls.Load() != 3 || webpCalls.Load() != 1 || !strings.Contains(got, expected) || !strings.Contains(got, "另一张图片描述") || !strings.Contains(got, "后文") || strings.Contains(got, "base64") {
				t.Fatalf("got=%s err=%v png=%d webp=%d", got, err, pngCalls.Load(), webpCalls.Load())
			}
		})
	}
}

func TestInvalidEmbeddedImageDoesNotInterruptLearning(t *testing.T) {
	got, err := describeDocumentImagesParallel(t.Context(), `<p>正文</p><img src="data:image/png;base64,???"><p>后文</p>`, "html", 1, func(context.Context, []byte, string) (string, error) {
		t.Fatal("invalid image reached model")
		return "", nil
	})
	if err != nil || !strings.Contains(got, "图片解析失败") || !strings.Contains(got, "后文") || strings.Contains(got, "base64") {
		t.Fatalf("got=%q err=%v", got, err)
	}
}

func TestImageParentCancellationStopsRetries(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	calls := 0
	source := `<img src="data:image/png;base64,` + base64.StdEncoding.EncodeToString(avatarImage(t, "png")) + `">`
	_, err := describeDocumentImagesParallel(ctx, source, "html", 1, func(context.Context, []byte, string) (string, error) { calls++; cancel(); return "", context.Canceled })
	if !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatalf("calls=%d err=%v", calls, err)
	}
}

func TestImagesHaveIndependentDeadlines(t *testing.T) {
	source := `<img src="data:image/png;base64,` + base64.StdEncoding.EncodeToString(avatarImage(t, "png")) + `"><img src="data:image/webp;base64,` + base64.StdEncoding.EncodeToString(avatarImage(t, "webp")) + `">`
	var deadlines []time.Time
	_, err := describeDocumentImagesParallel(t.Context(), source, "html", 1, func(ctx context.Context, _ []byte, _ string) (string, error) {
		deadline, ok := ctx.Deadline()
		if !ok || time.Until(deadline) < 59*time.Second || time.Until(deadline) > 60*time.Second {
			t.Error("image did not receive its own 60-second budget")
		}
		deadlines = append(deadlines, deadline)
		return "image description", nil
	})
	if err != nil || len(deadlines) != 2 || !deadlines[1].After(deadlines[0]) {
		t.Fatalf("deadlines=%v err=%v", deadlines, err)
	}
}
