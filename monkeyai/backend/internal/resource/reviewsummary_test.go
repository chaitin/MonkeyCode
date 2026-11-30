package resource

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestReviewSummaryRedaction(t *testing.T) {
	old := Object{"authorization_mode": "independent", "oauth_client_secret": "old-private-value"}
	in := Object{"authorization_mode": "none", "_revokeCredentials": true, "skip_tls_verify": true, "oauth_client_secret": "new-private-value", "oauth_config": Object{"token_url": "https://u:private-value@example.com/token?secret=private-value", "unrecognized_secret": "private-value"}}
	summary := ReviewSummary(old, in)
	raw, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "private-value") || summary["credential_changed"] != true || summary["revokes_credentials"] != true {
		t.Fatal("审核摘要泄密或缺少凭证提醒")
	}
	change := summary["changes"].(Object)["authorization_mode"].(Object)
	if change["before"] != "independent" || change["after"] != "none" {
		t.Fatal(change)
	}
}
func TestMixedShareReceiptsKeepEveryRequest(t *testing.T) {
	items := []ShareResult{{ResourceID: "a", ApprovalID: "first", Status: "waiting_for_content"}, {ResourceID: "b", ApprovalID: "second", Status: "pending"}, {ResourceID: "c", Status: "denied"}, {ResourceID: "d", Status: "effective"}}
	r, err := resultsResponse(items, false)
	if err != nil || r.String("approval_id") != "second" || !r.Bool("waiting_for_content") || ShareResponseStatus(r) != 202 {
		t.Fatal(r, err)
	}
	got := r["results"].([]ShareResult)
	if len(got) != 4 || got[0].ApprovalID != "first" || got[1].ApprovalID != "second" {
		t.Fatal(got)
	}
	if _, e := resultsResponse(items[2:3], true); e == nil {
		t.Fatal("仅禁止操作不应成功")
	}
	r, e := resultsResponse(items[2:], true)
	if e != nil || ShareResponseStatus(r) != 200 {
		t.Fatal(r, e)
	}
}
