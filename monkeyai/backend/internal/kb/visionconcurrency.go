package kb

import (
	"context"
	"errors"
	"sync"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

func knowledgeVisionConcurrency(object resource.Object) int {
	config, _ := object["advanced_config"].(map[string]any)
	n := objectInt64(config["concurrency"])
	if n < 1 || n > 10 {
		return 1
	}
	return int(n)
}

func (s *Service) visionConcurrency(ctx context.Context) (int, error) {
	raw, err := sqlc.New(s.store.Pool).GetKnowledgeModel(ctx, "vision")
	if errors.Is(err, pgx.ErrNoRows) {
		return 1, nil
	}
	if err != nil {
		return 0, err
	}
	_, object, err := knowledgeModel(raw)
	if err != nil {
		return 0, err
	}
	return knowledgeVisionConcurrency(object), nil
}

// All knowledge vision callers in one process share this gate. A lower limit
// drains existing requests; it never interrupts a request already in flight.
type visionGate struct {
	mu      sync.Mutex
	active  int
	changed chan struct{}
}

var knowledgeVisionGate visionGate

func (g *visionGate) acquire(ctx context.Context, limit func(context.Context) (int, error)) (func(), error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		n, err := limit(ctx)
		if err != nil {
			return nil, err
		}
		g.mu.Lock()
		if g.changed == nil {
			g.changed = make(chan struct{})
		}
		if g.active < n {
			g.active++
			g.mu.Unlock()
			var once sync.Once
			return func() {
				once.Do(func() { g.mu.Lock(); g.active--; close(g.changed); g.changed = make(chan struct{}); g.mu.Unlock() })
			}, nil
		}
		changed := g.changed
		g.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-changed:
		}
	}
}

func (s *Service) describeVisionImage(ctx context.Context, actor, mime string, data []byte) (string, error) {
	if s.vision == nil {
		return "", resource.Invalid("知识库图片解析服务不可用")
	}
	release, err := knowledgeVisionGate.acquire(ctx, s.visionConcurrency)
	if err != nil {
		return "", err
	}
	defer release()
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return s.vision.DescribeImage(ctx, actor, mime, data)
}
