// [INPUT]: 依赖与实际开流共用的数据预算和关闭信号。
// [OUTPUT]: 验证满额仍可重连、候选转常规、连续重连与取消等待。
// [POS]: 中转配额回归；不把提高 HTTP 上限当作保留了隧道名额。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"context"
	"errors"
	"testing"
)

func TestDataBudgetReservesCandidateAndPromotesBeforeOrdinaryRequests(t *testing.T) {
	b := newDataBudget(make(chan struct{}))
	var regular []*streamPermit
	for i := range DataStreams - 1 {
		class := dataStream
		if i < terminalStreams {
			class = terminalStream
		}
		p, err := b.acquire(context.Background(), class)
		if err != nil {
			t.Fatal(err)
		}
		regular = append(regular, p)
	}
	if _, err := b.acquire(context.Background(), terminalStream); !errors.Is(err, ErrStreamLimit) {
		t.Fatal(err)
	}
	candidate, err := b.acquire(context.Background(), candidateStream)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-candidate.promoted:
		t.Fatal("promoted without a regular slot")
	default:
	}
	if _, err := b.acquire(context.Background(), candidateStream); !errors.Is(err, ErrStreamLimit) {
		t.Fatal(err)
	}
	regular[0].release()
	select {
	case <-candidate.promoted:
	default:
		t.Fatal("candidate did not acquire released slot")
	}
	next, err := b.acquire(context.Background(), candidateStream)
	if err != nil {
		t.Fatal(err)
	}
	candidate.release()
	next.release()
	for _, p := range regular {
		p.release()
	}
	if b.regular != 0 || b.terminals != 0 || b.candidate != nil {
		t.Fatal("released streams leaked budget")
	}
}

func TestDataBudgetCancelsOrdinaryWaitWithoutConsumingReservation(t *testing.T) {
	b := newDataBudget(make(chan struct{}))
	var permits []*streamPermit
	for range DataStreams - 1 {
		p, _ := b.acquire(context.Background(), dataStream)
		permits = append(permits, p)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := b.acquire(ctx, dataStream); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	candidate, err := b.acquire(context.Background(), candidateStream)
	if err != nil {
		t.Fatal(err)
	}
	candidate.release()
	for _, p := range permits {
		p.release()
	}
}
