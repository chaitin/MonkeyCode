// [INPUT]: 引擎请求准备一个公开技能。
// [OUTPUT]: 向同一次调用返回已准备的命令名或真实错误。
// [POS]: 会话技能按需准备协议。
package engine

import "context"

type SkillCandidate struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source,omitempty"`
}
type SkillPrepareRequest struct {
	RequestID string `json:"request_id"`
	SessionID string `json:"session_id"`
	SkillID   string `json:"skill_id"`
}

func (e *OhMyAgent) RespondSkillPreparation(ctx context.Context, r SkillPrepareRequest, command string, failure error) error {
	c, err := e.live()
	if err != nil {
		return err
	}
	params := map[string]string{"request_id": r.RequestID, "session_id": r.SessionID}
	if failure != nil {
		params["error"] = failure.Error()
	} else {
		params["command"] = command
	}
	_, err = c.call(ctx, "skill/prepared", params, r.SessionID, callOptions{timeout: quickTimeout})
	return err
}
