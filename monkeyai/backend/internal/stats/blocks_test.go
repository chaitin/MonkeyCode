package stats

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"reflect"
	"testing"
	"time"
)

func TestStatisticsBlocks(t *testing.T) {
	s, user, _ := fixture(t)
	id := resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, user, id, "测试", at)
	conversationTurn(t, s, id, 1, at, "complete", nil, 0, 0)
	exec(t, s, "UPDATE reporting_backfill SET phase='complete',read_new=true")
	for _, tc := range []struct {
		path   string
		blocks []string
	}{{"/statistics/models/overview?", []string{"usage", "distribution", "quality"}}, {membersOverviewPath + "?days=30", []string{"activity", "depth"}}, {"/statistics/session-reporting/sessions/overview?", []string{"activity", "messages"}}, {"/statistics/session-reporting/resources/panel?kind=expert", []string{"activity", "items"}}} {
		t.Run(tc.path, func(t *testing.T) {
			all := request(t, s, tc.path, 200)
			merged := resource.Object{}
			for _, b := range tc.blocks {
				part := request(t, s, tc.path+"&block="+b, 200)
				if len(part) >= len(all) {
					t.Fatal("区块没有裁剪")
				}
				for k, v := range part {
					merged[k] = v
				}
			}
			if !reflect.DeepEqual(all, merged) {
				t.Fatal("区块合并后与完整口径不符")
			}
			request(t, s, tc.path+"&block=invalid", 400)
		})
	}
}
