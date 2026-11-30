package resource

// A batch may contain independent decisions; the top-level approval_id is only
// the primary receipt. Each target carries its own outcome and request ID.
type ShareResult struct {
	ResourceType string `json:"resource_type"`
	ResourceID   string `json:"resource_id"`
	SubjectType  string `json:"subject_type"`
	SubjectID    string `json:"subject_id"`
	AccessLevel  string `json:"access_level"`
	Status       string `json:"status"`
	ApprovalID   string `json:"approval_id,omitempty"`
}

func shareResult(item shareItem, status, approvalID string) ShareResult {
	return ShareResult{item.Resource.Type, item.Resource.ID, item.SubjectType, item.SubjectID, item.Level, status, approvalID}
}
func resultsResponse(items []ShareResult, live bool) (Object, error) {
	if len(items) == 0 {
		return nil, nil
	}
	denied := 0
	waiting := false
	var primary *ShareResult
	for i := range items {
		v := &items[i]
		switch v.Status {
		case "denied":
			denied++
		case "waiting_for_content":
			waiting = true
			if primary == nil {
				primary = v
			}
		case "pending":
			if primary == nil || primary.Status != "pending" {
				primary = v
			}
		}
	}
	if denied == len(items) {
		return nil, policyDenied.WithReferences(items)
	}
	out := Object{"results": items}
	if primary != nil {
		out = receipt(primary.ResourceID, primary.ApprovalID, live)
		out["results"] = items
		out["waiting_for_content"] = waiting
		if primary.Status != "pending" {
			out["review_status"] = "approved"
		}
	}
	return out, nil
}
func ShareResponseStatus(o Object) int {
	if o.String("approval_id") != "" || o.Bool("waiting_for_content") {
		return 202
	}
	return 200
}
