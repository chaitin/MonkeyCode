//go:build !windows

// [INPUT]: 依赖真实 runtime/PTY、中转、受限链路、64 MiB 文件及持续 SSE。
// [OUTPUT]: 按往返中位数校准链路并记录控制请求 P95；校准失败列出每次尝试，负载不足时输出终端状态、首个连接错误、runtime 记下的协议失败原因与最近输出。
// [POS]: 校准链路下的性能门禁；审批经过实际持久业务，真实网络另行验收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal"
	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/chaitin/MonkeyAI/runtime/internal/upload"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

type pressureTerminal struct {
	socket            *websocket.Conn
	ctx               context.Context
	mu                sync.Mutex
	output            []byte
	generation, input uint64
	ready             chan struct{}
	changed           chan struct{}
	bytes             atomic.Int64
	err               error
}

func pressureConnection(t *testing.T, ctx context.Context, f *endpointFixture, ticket connectionTicket, state terminal.State) *pressureTerminal {
	t.Helper()
	ws, _, err := websocket.Dial(ctx, strings.Replace(ticket.Base, "http", "ws", 1)+"terminal", &websocket.DialOptions{Subprotocols: []string{terminal.Subprotocol, "monkeyai.token." + ticket.Token}})
	if err != nil {
		t.Fatal(err)
	}
	p := &pressureTerminal{socket: ws, ctx: ctx, ready: make(chan struct{}), changed: make(chan struct{})}
	t.Cleanup(func() { _ = ws.CloseNow() })
	go func() {
		var once sync.Once
		for {
			_, data, err := ws.Read(ctx)
			if err != nil {
				p.mu.Lock()
				if p.err == nil {
					p.err = err
				}
				close(p.changed)
				p.changed = make(chan struct{})
				p.mu.Unlock()
				return
			}
			var frame struct {
				Type       string `json:"type"`
				Seq        uint64 `json:"seq"`
				Data       string `json:"data"`
				Generation uint64 `json:"controlGeneration"`
				Code       string `json:"code"`
				Reason     string `json:"reason"`
				Resource   string `json:"resource"`
				Nonce      string `json:"nonce"`
			}
			if json.Unmarshal(data, &frame) != nil {
				continue
			}
			p.mu.Lock()
			if frame.Type == "attached" || frame.Type == "control" {
				p.generation = frame.Generation
			}
			if frame.Type == "output" {
				decoded, _ := base64.StdEncoding.DecodeString(frame.Data)
				p.output = append(p.output, decoded...)
				p.bytes.Add(int64(len(decoded)))
				if len(p.output) > 128*1024 {
					p.output = bytes.Clone(p.output[len(p.output)-128*1024:])
				}
			}
			if frame.Type == "error" && p.err == nil {
				p.err = fmt.Errorf("terminal error: %s (reason=%s resource=%s)", frame.Code, frame.Reason, frame.Resource)
			}
			close(p.changed)
			p.changed = make(chan struct{})
			p.mu.Unlock()
			if frame.Type == "output" || frame.Type == "size" || frame.Type == "replay_end" {
				p.send(map[string]any{"type": "ack", "seq": frame.Seq})
			}
			if frame.Type == "heartbeat" {
				p.send(map[string]string{"type": "heartbeat", "nonce": frame.Nonce})
			}
			if frame.Type == "replay_end" {
				once.Do(func() { close(p.ready) })
			}
		}
	}()
	p.send(terminal.AttachRequest{Type: "attach", Identity: terminal.Identity{RuntimeInstanceID: state.RuntimeInstanceID, SessionID: f.sessionID, TerminalID: state.TerminalID}, ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "control-if-free"})
	select {
	case <-p.ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	return p
}

func (p *pressureTerminal) send(value any) {
	data, _ := json.Marshal(value)
	_ = p.socket.Write(p.ctx, websocket.MessageText, data)
}
func (p *pressureTerminal) write(data string) {
	p.mu.Lock()
	p.input++
	sequence, generation := p.input, p.generation
	p.mu.Unlock()
	p.send(map[string]any{"type": "input", "inputSeq": sequence, "controlGeneration": generation, "data": base64.StdEncoding.EncodeToString([]byte(data))})
}
func (p *pressureTerminal) until(ctx context.Context, text string) error {
	for {
		p.mu.Lock()
		found := bytes.Contains(p.output, []byte(text))
		err, changed := p.err, p.changed
		p.mu.Unlock()
		if found {
			return nil
		}
		if err != nil {
			return err
		}
		select {
		case <-changed:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}
func percentile(values []time.Duration) time.Duration {
	sort.Slice(values, func(i, j int) bool { return values[i] < values[j] })
	return values[(len(values)*95+99)/100-1]
}

func TestTerminalAndBulkDataKeepControlLatencyBounded(t *testing.T) {
	if os.Getenv("MONKEYAI_TEST_TERMINAL_PRESSURE") != "1" {
		t.Skip("explicit bandwidth/latency probe not requested")
	}
	t.Setenv("SHELL", "/bin/sh")
	link := &shapedLink{latency: 25 * time.Millisecond, bytesPerSecond: 100_000_000 / 8}
	// 宿主定时器存在调度开销；按实际 TCP 往返的中位数校准，而非把 sleep 参数当成实测值。
	// 用 P95 校准时，少数被调度停顿抬高的样本会把单程延迟压到远低于设定，之后再也收敛不回来。
	// 开销只会让往返变长，所以单程延迟不超过初始的 25 ms。
	nominal := link.latency
	outside := func(rtt time.Duration) bool { return rtt < 45*time.Millisecond || rtt > 55*time.Millisecond }
	rtt, rttP95 := link.roundtrip(t)
	calibration := []string{fmt.Sprintf("latency=%v median=%v p95=%v", link.latency, rtt, rttP95)}
	for attempt := 0; attempt < 3 && outside(rtt); attempt++ {
		link.latency = min(nominal, max(time.Millisecond, link.latency+(50*time.Millisecond-rtt)/2))
		rtt, rttP95 = link.roundtrip(t)
		calibration = append(calibration, fmt.Sprintf("latency=%v median=%v p95=%v", link.latency, rtt, rttP95))
	}
	if outside(rtt) {
		t.Fatalf("network RTT calibration outside 50±5 ms: %s", strings.Join(calibration, "; "))
	}
	var sseBytes atomic.Int64
	// 终端被判协议失败时，状态里只有 terminal_protocol_failed；runtime 日志记下阶段、原因与解析耗时
	var terminalLogMu sync.Mutex
	var terminalLog []string
	runtimeLog := func(line string) {
		if strings.HasPrefix(line, "[terminal]") {
			terminalLogMu.Lock()
			terminalLog = append(terminalLog, line)
			terminalLogMu.Unlock()
		}
	}
	approvalProbe := newPressureApprovals(t)
	bootstrapID := uuid.NewString()
	f := endpointSetupTuned(t, "http", true, 5000, nil, map[string]bool{"terminal_ws": true}, endpointTuning{client: link.client, engine: approvalProbe.engine, log: runtimeLog, handlers: func(options *httpserver.RemoteOptions) {
		options.Capability = func(w http.ResponseWriter, r *http.Request, _ *access.Context, _ string) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-store")
			w.(http.Flusher).Flush()
			ticker := time.NewTicker(50 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-r.Context().Done():
					return
				case <-ticker.C:
					n, err := fmt.Fprintf(w, "data: %s\n\n", strings.Repeat("s", 1024))
					if err != nil {
						return
					}
					sseBytes.Add(int64(n))
					w.(http.Flusher).Flush()
				}
			}
		}
	}}, func(disk *store.Store, id string) {
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if _, err := disk.Create(&store.SessionInfo{ID: bootstrapID, Cwd: t.TempDir(), Mode: "auto", Status: "idle", CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
		info, _ := disk.Get(id)
		if err := os.MkdirAll(info.Cwd, 0700); err != nil {
			t.Fatal(err)
		}
		file, err := os.Create(filepath.Join(info.Cwd, "pressure.bin"))
		if err != nil {
			t.Fatal(err)
		}
		err = file.Truncate(64 << 20)
		_ = file.Close()
		if err != nil {
			t.Fatal(err)
		}
	})
	ticket := f.ticket(map[string]any{})
	control := f.connect(ticket)
	if result := rpc(t, control, "initialize", map[string]any{"protocolVersion": 1}); result["error"] != nil {
		t.Fatal(string(result["error"]))
	}
	// 清理隔离的引擎会话会按正常业务启动引擎，无需配置模型或新增生产测试入口。
	if result := rpc(t, control, "session/delete", map[string]any{"sessionId": bootstrapID}); result["error"] != nil {
		t.Fatal(string(result["error"]))
	}
	approvalProbe.attach(t, f)
	measure := func(count int) (queries, mutations, approvals []time.Duration) {
		for i := 0; i < count; i++ {
			for _, method := range []string{"session/list", "_monkeyai/session/rename"} {
				params := map[string]any{}
				if method != "session/list" {
					params = map[string]any{"sessionId": f.sessionID, "title": "pressure-control"}
				}
				start := time.Now()
				result := rpc(t, control, method, params)
				elapsed := time.Since(start)
				if result["error"] != nil {
					t.Fatal(string(result["error"]))
				}
				if method == "session/list" {
					queries = append(queries, elapsed)
				} else {
					mutations = append(mutations, elapsed)
				}
			}
			approvals = append(approvals, approvalProbe.measure(t, f))
		}
		return
	}
	baselineQuery, baselineMutation, baselineApproval := measure(20)
	baseline := percentile(baselineQuery)
	state := terminalState(t, control, f.sessionID)
	opened := rpc(t, control, "_monkeyai/terminal/open", terminal.OpenRequest{SessionID: f.sessionID, RuntimeInstanceID: state.RuntimeInstanceID, TerminalID: uuid.NewString(), ExpectedRevision: state.SlotRevision, Size: pty.Size{Cols: 80, Rows: 24}})
	if opened["error"] != nil {
		t.Fatal(string(opened["error"]))
	}
	until := time.Now().Add(5 * time.Second)
	for state.State != "running" && time.Now().Before(until) {
		state = terminalState(t, control, f.sessionID)
		time.Sleep(10 * time.Millisecond)
	}
	if state.State != "running" {
		t.Fatalf("terminal startup: %+v", state)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	terminal := pressureConnection(t, ctx, f, ticket, state)
	marker := "ready-" + uuid.NewString()
	terminal.write("stty -echo; echo 'ready-''" + strings.TrimPrefix(marker, "ready-") + "'\r")
	if err := terminal.until(ctx, marker); err != nil {
		t.Fatal(err)
	}
	var echoes []time.Duration
	for range 20 {
		marker := "echo-" + uuid.NewString()
		start := time.Now()
		terminal.write("echo 'echo-''" + strings.TrimPrefix(marker, "echo-") + "'\r")
		if err := terminal.until(ctx, marker); err != nil {
			t.Fatal(err)
		}
		echoes = append(echoes, time.Since(start))
	}
	ref := device.FileRef{Identity: f.id, SessionID: f.sessionID, Path: "pressure.bin"}
	linked := rpc(t, control, "_monkeyai/files/link", map[string]any{"fileRef": ref, "purpose": "download"})
	var grant filegrant.Link
	if linked["error"] != nil || json.Unmarshal(linked["result"], &grant) != nil {
		t.Fatal("file grant unavailable")
	}
	block := make([]byte, 1024*1024)
	digest := sha256.New()
	for range 64 {
		_, _ = digest.Write(block)
	}
	uploadID := uuid.NewString()
	uploadRequest := upload.Request{SessionID: f.sessionID, UploadID: uploadID, Name: "pressure-upload.bin", Size: 64 << 20, SHA256: hex.EncodeToString(digest.Sum(nil))}
	if result := rpc(t, control, "_monkeyai/uploads/create", uploadRequest); result["error"] != nil {
		t.Fatal(string(result["error"]))
	}
	var uploaded atomic.Int64
	uploadDone := make(chan error, 1)
	go func() {
		for offset := int64(0); offset < uploadRequest.Size; offset += int64(len(block)) {
			request, err := http.NewRequestWithContext(ctx, http.MethodPut, ticket.Base+"uploads/"+uploadID, bytes.NewReader(block))
			if err != nil {
				uploadDone <- err
				return
			}
			request.Header.Set("Authorization", "Bearer "+ticket.Token)
			request.Header.Set("Upload-Session-ID", f.sessionID)
			request.Header.Set("Upload-Offset", strconv.FormatInt(offset, 10))
			response, err := f.http.Client().Do(request)
			if err != nil {
				uploadDone <- err
				return
			}
			_, _ = io.Copy(io.Discard, response.Body)
			_ = response.Body.Close()
			if response.StatusCode != http.StatusNoContent {
				uploadDone <- fmt.Errorf("upload chunk status %d", response.StatusCode)
				return
			}
			uploaded.Add(int64(len(block)))
		}
		uploadDone <- nil
	}()
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, grant.URL, nil)
	download, err := f.http.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer download.Body.Close()
	if download.StatusCode != 200 {
		t.Fatal(download.StatusCode)
	}
	var downloaded atomic.Int64
	downloadDone := make(chan error, 1)
	go func() {
		buffer := make([]byte, 64*1024)
		for {
			n, err := download.Body.Read(buffer)
			downloaded.Add(int64(n))
			if err != nil {
				if err == io.EOF {
					err = nil
				}
				downloadDone <- err
				return
			}
		}
	}()
	request, _ = http.NewRequestWithContext(ctx, http.MethodGet, ticket.Base+"cap/pressure/mcp", nil)
	request.Header.Set("Authorization", "Bearer "+ticket.Token)
	sse, err := f.http.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer sse.Body.Close()
	if sse.StatusCode != 200 {
		t.Fatal(sse.StatusCode)
	}
	go func() { _, _ = io.Copy(io.Discard, sse.Body) }()
	terminal.write("yes terminal-load\r")
	loadedQuery, loadedMutation, loadedApproval := measure(50)
	terminal.write("\x03")
	select {
	case err := <-downloadDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	select {
	case err := <-uploadDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	completed := rpc(t, control, "_monkeyai/uploads/complete", map[string]any{"sessionId": f.sessionID, "uploadId": uploadID, "_meta": map[string]string{"operationId": uuid.NewString()}})
	var snapshot upload.Snapshot
	if completed["error"] != nil || json.Unmarshal(completed["result"], &snapshot) != nil || snapshot.FileRef == nil || snapshot.State != "completed" {
		t.Fatalf("upload not committed: %s", completed["error"])
	}
	saved, err := os.Open(filepath.Join(f.profile, "workspace", filepath.FromSlash(snapshot.FileRef.Path)))
	if err != nil {
		t.Fatal(err)
	}
	copied := sha256.New()
	_, err = io.Copy(copied, saved)
	_ = saved.Close()
	if err != nil || !bytes.Equal(copied.Sum(nil), digest.Sum(nil)) {
		t.Fatal("uploaded file changed in transit")
	}
	if downloaded.Load() != 64<<20 || uploaded.Load() != 64<<20 || sseBytes.Load() < 4096 || terminal.bytes.Load() < 64*1024 {
		terminal.mu.Lock()
		terminalErr := terminal.err
		recent := string(terminal.output[max(0, len(terminal.output)-512):])
		terminal.mu.Unlock()
		state = terminalState(t, control, f.sessionID)
		terminalLogMu.Lock()
		runtimeTerminal := strings.Join(terminalLog, "; ")
		terminalLogMu.Unlock()
		t.Fatalf("missing concurrent workload: download=%d upload=%d SSE=%d terminal=%d state=%s lastError=%s socketError=%v runtimeLog=%q recentOutput=%q", downloaded.Load(), uploaded.Load(), sseBytes.Load(), terminal.bytes.Load(), state.State, state.LastError, terminalErr, runtimeTerminal, recent)
	}
	queryP95, mutationP95, echoP95 := percentile(loadedQuery), percentile(loadedMutation), percentile(echoes)
	approvalP95 := percentile(loadedApproval)
	if queryP95-baseline > 200*time.Millisecond || mutationP95-percentile(baselineMutation) > 200*time.Millisecond || approvalP95-percentile(baselineApproval) > 200*time.Millisecond || echoP95 > 150*time.Millisecond {
		t.Fatalf("latency budget: base=%v query=%v mutation=%v approval=%v echo=%v", baseline, queryP95, mutationP95, approvalP95, echoP95)
	}
	t.Logf("100 Mbps; network RTT median=%v P95=%v (one-way %v), baseline query=%v, baseline approval=%v, loaded query=%v, mutation=%v, approval=%v, idle echo=%v; downloaded=%d uploaded=%d SSE=%d PTY=%d", rtt, rttP95, link.latency, baseline, percentile(baselineApproval), queryP95, mutationP95, approvalP95, echoP95, downloaded.Load(), uploaded.Load(), sseBytes.Load(), terminal.bytes.Load())
}
