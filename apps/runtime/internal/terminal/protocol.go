// [INPUT]: 依赖平台尺寸、可取消的终端解析接口与安全整数约束。
// [OUTPUT]: 提供终端状态、创建请求、事件、控制者及资源限制；可选槽位 0–7，默认 0。
// [POS]: Go 终端业务契约；由跨语言测试与 packages/protocol 对照。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

const (
	Version              = 1
	Path                 = "/terminal"
	Subprotocol          = "monkeyai.terminal.v1"
	MaxTerminals         = 8
	MaxAttachments       = 8
	MaxPerTerminal       = 4
	MaxInputBytes        = 16 * 1024
	MaxFrameBytes        = 32 * 1024
	MaxQueuedInputBytes  = 64 * 1024
	MaxQueueItems        = 128
	MaxReplyBytes        = 16 * 1024
	MaxOutputBytes       = 2 * 1024 * 1024
	MaxTotalOutputBytes  = 16 * 1024 * 1024
	MaxOutputEvents      = 4096
	MaxTotalOutputEvents = 32768
	TerminalOutputRate   = 512 * 1024
	ProfileOutputRate    = 2 * 1024 * 1024
	MaxRetainedTerminals = 256
	OutputRetention      = 10 * time.Minute
	MaxSafeInteger       = 1<<53 - 1
)

type Error struct {
	Code     string `json:"code"`
	Reason   string `json:"reason,omitempty"`
	Resource string `json:"resource,omitempty"`
}

func (e *Error) Error() string      { return e.Code }
func failure(code string) *Error    { return &Error{Code: code} }
func conflict(reason string) *Error { return &Error{Code: "terminal_conflict", Reason: reason} }
func limit(resource string) *Error  { return &Error{Code: "terminal_limit_reached", Resource: resource} }

type Session struct{ ID, Cwd, Title string }

type OpenRequest struct {
	SessionID         string `json:"sessionId"`
	RuntimeInstanceID string `json:"runtimeInstanceId"`
	TerminalID        string `json:"terminalId"`
	Slot              uint32 `json:"slot,omitempty"`
	ExpectedRevision  uint64 `json:"expectedRevision"`
	pty.Size
}

type Identity struct {
	SessionID         string `json:"sessionId"`
	RuntimeInstanceID string `json:"runtimeInstanceId"`
	TerminalID        string `json:"terminalId"`
}

type Controller struct {
	AttachmentID string `json:"attachmentId"`
	Name         string `json:"name"`
}

type State struct {
	ControlPending    bool   `json:"controlPending,omitempty"`
	RuntimeInstanceID string `json:"runtimeInstanceId"`
	SessionID         string `json:"sessionId"`
	Slot              uint32 `json:"slot,omitempty"`
	SlotRevision      uint64 `json:"slotRevision"`
	State             string `json:"state"`
	Deleting          bool   `json:"deleting"`
	TerminalID        string `json:"terminalId,omitempty"`
	Title             string `json:"title,omitempty"`
	Cwd               string `json:"cwd,omitempty"`
	Shell             string `json:"shell,omitempty"`
	pty.Size
	InitialSize       pty.Size    `json:"initialSize"`
	CreatedAt         string      `json:"createdAt,omitempty"`
	ExitCode          *int        `json:"exitCode,omitempty"`
	FirstSeq          uint64      `json:"firstSeq"`
	LastSeq           uint64      `json:"lastSeq"`
	LastError         string      `json:"lastError,omitempty"`
	ControlGeneration uint64      `json:"controlGeneration"`
	Controller        *Controller `json:"controller,omitempty"`
	OutputTruncated   bool        `json:"outputTruncated,omitempty"`
}

type List struct {
	RuntimeInstanceID string  `json:"runtimeInstanceId"`
	ActiveCount       int     `json:"activeCount"`
	MaxTerminals      int     `json:"maxTerminals"`
	Items             []State `json:"items"`
}

type Event struct {
	Type            string `json:"type"`
	Seq             uint64 `json:"seq"`
	Data            []byte `json:"data,omitempty"`
	Cols            int    `json:"cols,omitempty"`
	Rows            int    `json:"rows,omitempty"`
	ExitCode        *int   `json:"exitCode,omitempty"`
	Reason          string `json:"reason,omitempty"`
	OutputTruncated bool   `json:"outputTruncated,omitempty"`
	order           uint64
}

type emulator interface {
	Write([]byte) ([][]byte, error)
	Resize(context.Context, pty.Size) ([][]byte, error)
	Flush() ([][]byte, error)
	Close()
}

type Options struct {
	Context           context.Context
	Backend           pty.Backend
	ResourceDirectory string
	Lookup            func(string) (Session, error)
	Config            func(Session, pty.Size) (pty.Config, error)
	Log               func(string)
	now               func() time.Time
	virtual           func(context.Context, pty.Size) (emulator, error)
}
