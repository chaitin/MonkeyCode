package guest

import (
	"context"
	"errors"
	"os"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/standalone"
)

var ErrRuntimeMissing = errors.New("镜像未预装 runtime")
var errReadyUnsupported = errors.New("guest 不支持独立就绪探测")

func (c *Client) Ready(ctx context.Context) error {
	err := c.call(ctx, "ready", Request{}, nil)
	if errors.Is(err, errReadyUnsupported) {
		// 已有持久盘固定使用旧版 guest；只有端点不存在时才回退。
		_, err = c.Version(ctx)
	}
	return err
}

func (c *Client) Version(ctx context.Context) (string, error) {
	version := ""
	err := c.call(ctx, "version", Request{}, func(event Event) error {
		if event.Event != "version" || version != "" || !lifecycle.ValidRuntimeVersion(event.RuntimeVersion) {
			return errors.New("runtime版本响应无效")
		}
		version = event.RuntimeVersion
		return nil
	})
	if err == nil && version == "" {
		err = errors.New("runtime未返回版本")
	}
	return version, err
}
func (p *Process) Version(ctx context.Context) (string, error) {
	command, err := p.command(ctx, []string{"version"})
	if err != nil {
		return "", err
	}
	var result limitedText
	command.Stdout = &result
	if err := command.Run(); err != nil {
		if command.Path == standalone.Binary && errors.Is(err, os.ErrNotExist) {
			if _, statErr := os.Lstat(command.Path); errors.Is(statErr, os.ErrNotExist) {
				return "", ErrRuntimeMissing
			}
		}
		return "", err
	}
	version := strings.TrimSpace(string(result.data))
	if result.exceeded || !lifecycle.ValidRuntimeVersion(version) {
		return "", &failure{Reason: "invalid_output"}
	}
	return version, nil
}

type limitedText struct {
	data     []byte
	exceeded bool
}

func (t *limitedText) Write(data []byte) (int, error) {
	n := len(data)
	left := 1024 - len(t.data)
	if len(data) > left {
		t.exceeded = true
		data = data[:left]
	}
	t.data = append(t.data, data...)
	return n, nil
}
