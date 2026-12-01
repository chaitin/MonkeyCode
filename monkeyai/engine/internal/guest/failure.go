package guest

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
)

// guest 的响应和 runtime 的输出均不可直接用作宿主日志。
type failure struct {
	Reason     string `json:"reason"`
	Exit       *int   `json:"exit,omitempty"`
	Authorized bool   `json:"authorize,omitempty"`
}

func safeReason(s string) string {
	switch s {
	case "network_error", "access_denied", "expired_token", "invalid_client", "invalid_request", "authorization_pending", "server_error", "permission_denied", "not_found", "deadline_exceeded", "canceled", "invalid_output", "already_running", "maintenance", "not_running", "process_exited", "installation_not_initialized":
		return s
	}
	return "unknown"
}
func (f *failure) Error() string {
	msg := "reason=" + safeReason(f.Reason)
	if f.Exit != nil {
		msg += fmt.Sprintf(" exit=%d", *f.Exit)
	}
	if f.Authorized {
		msg += " authorize=true"
	}
	return msg
}
func describe(err error) *failure {
	var f *failure
	var exit *exec.ExitError
	switch {
	case errors.As(err, &f):
		return f
	case errors.As(err, &exit):
		code := exit.ExitCode()
		return &failure{Reason: "process_exited", Exit: &code}
	case errors.Is(err, context.DeadlineExceeded):
		return &failure{Reason: "deadline_exceeded"}
	case errors.Is(err, context.Canceled):
		return &failure{Reason: "canceled"}
	case errors.Is(err, os.ErrPermission):
		return &failure{Reason: "permission_denied"}
	case errors.Is(err, os.ErrNotExist):
		return &failure{Reason: "not_found"}
	default:
		return nil
	}
}
