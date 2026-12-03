package stats

import (
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestMemberTokenTrend(t *testing.T) {
	s, user, model := fixture(t)
	now := time.Now().UTC().Truncate(time.Hour).Add(30 * time.Minute)
	s.now = func() time.Time { return now }
	other := resource.ID()
	exec(t, s, "INSERT INTO users(id,name,email) VALUES($1,'其他成员','token-other@example.test')", other)
	add := func(owner string, at time.Time, n int64) {
		call(t, s, owner, model, "succeeded", at.Add(-time.Second), at, n, 0, n*2, 1)
	}
	add(user, now.Add(-24*time.Hour-time.Second), 1)
	add(user, now.Add(-24*time.Hour), 2)
	add(user, now.Add(-time.Hour), 4)
	add(user, now.Add(-time.Second), 8)
	add(user, now, 16)
	add(other, now.Add(-time.Second), 32)
	for _, tc := range []struct {
		query   string
		buckets int
		sum     float64
	}{{"?token_days=1", 25, 14}, {"?token_days=7", 7, 15}, {"", 30, 15}, {"?token_days=90", 90, 15}} {
		rows := request(t, s, memberAnalysisPath+user+tc.query, 200)["token_trend"].([]any)
		if len(rows) != tc.buckets {
			t.Fatalf("期望 %d 个时间桶，得到 %d", tc.buckets, len(rows))
		}
		var in, out float64
		prev := ""
		for _, raw := range rows {
			p := raw.(map[string]any)
			date := p["date"].(string)
			if date <= prev {
				t.Fatal("时间桶无序")
			}
			prev = date
			in += p["input_tokens"].(float64)
			out += p["output_tokens"].(float64)
		}
		if in != tc.sum || out != tc.sum*2 {
			t.Fatalf("%s 输入/输出总量错误: %v/%v", tc.query, in, out)
		}
	}
	request(t, s, memberAnalysisPath+user+"?token_days=2", 400)
}
