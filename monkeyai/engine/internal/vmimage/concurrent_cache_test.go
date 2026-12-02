package vmimage

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type countBlobs struct {
	next     http.RoundTripper
	requests atomic.Int32
}

func (c *countBlobs) RoundTrip(r *http.Request) (*http.Response, error) {
	if strings.Contains(r.URL.Path, "/blobs/") {
		c.requests.Add(1)
	}
	return c.next.RoundTrip(r)
}
func TestHotTemplateDoesNotDownloadLayers(t *testing.T) {
	reg, ref, _ := registryFixture(t, "")
	transport := &countBlobs{next: reg.client.HTTP.Transport}
	if transport.next == nil {
		transport.next = http.DefaultTransport
	}
	reg.client.HTTP.Transport = transport
	cache := testCache(t)
	id := testIdentity()
	var cold int32
	for i := 0; i < 2; i++ {
		image, err := reg.Resolve(t.Context(), ref, "amd64", 1<<20)
		if err != nil {
			t.Fatal(err)
		}
		id.ImageDigest = image.Digest()
		_, err = cache.EnsureFor(t.Context(), id, "env", func(ctx context.Context, i Identity, stage string) error {
			if _, err := image.Pull(ctx, filepath.Join(t.TempDir(), "oci")); err != nil {
				return err
			}
			return buildDisk(ctx, i, stage)
		})
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			cold = transport.requests.Load()
			if cold == 0 {
				t.Fatal("冷缓存未请求镜像层")
			}
		} else if transport.requests.Load() != cold {
			t.Fatal("命中仍下载镜像层")
		}
	}
}
func TestTemplateConcurrency(t *testing.T) {
	cache := testCache(t)
	one := testIdentity()
	two := one
	two.ImageDigest = "sha256:" + strings.Repeat("b", 64)
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	entered := make(chan struct{})
	release := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		_, err := cache.EnsureFor(ctx, one, "one", func(ctx context.Context, id Identity, dir string) error {
			close(entered)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-release:
				return buildDisk(ctx, id, dir)
			}
		})
		done <- err
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if _, err := cache.EnsureFor(ctx, two, "two", buildDisk); err != nil {
		t.Fatal("不同模板互相阻塞", err)
	}
	short, stop := context.WithTimeout(ctx, 25*time.Millisecond)
	defer stop()
	if _, err := cache.EnsureFor(short, one, "cancel", nil); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("等待相同模板不可取消", err)
	}
	second := make(chan error, 1)
	go func() { _, err := cache.EnsureFor(ctx, one, "other", nil); second <- err }()
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := <-second; err != nil {
		t.Fatal("未复用同一构建", err)
	}
}
