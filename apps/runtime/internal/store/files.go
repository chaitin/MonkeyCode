/**
 * [INPUT]: 依赖本机文件系统、JSON 编码和 UTF-8 兼容转换。
 * [OUTPUT]: 提供原子文件替换、JSON 读写和可确认落盘写入。
 * [POS]: store 的共享文件工具；上报复用持久化写入保证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package store 是 profile 里的会话记录（docs/LOCAL-STORAGE.md）：events.jsonl 是唯一的真相，
// replay.jsonl 与 meta.json 里的检查点只是缓存；项目、草稿、偏好各是一个 JSON 文件。
package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
)

// marshal 与 JSON.stringify 一样不转义 HTML 字符；一行一条记录时不带缩进。
func marshal(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	out := buffer.Bytes()
	return wtf8.Restore(out[:len(out)-1]), nil
}

// marshalIndent 与 JSON.stringify(value, null, 2) 一致。
func marshalIndent(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	out := buffer.Bytes()
	return wtf8.Restore(out[:len(out)-1]), nil
}

func encodeLine(value any) ([]byte, error) {
	data, err := marshal(value)
	if err != nil {
		return nil, err
	}
	return append(data, '\n'), nil
}

// readJSON 读一个 JSON 文件；不存在时返回 (false, nil)。
func readJSON(path string, out any) (bool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("Cannot read configuration %s: %w", path, err)
	}
	if err := json.Unmarshal(data, out); err != nil {
		return false, fmt.Errorf("Cannot read configuration %s: %w", path, err)
	}
	return true, nil
}

// writeText 原子替换：先写临时文件再改名。
func writeText(path string, data []byte) error { return writeFile(path, data, false) }

// WriteDurable 原子替换前同步文件，替换后同步父目录。
func WriteDurable(path string, data []byte) error { return writeFile(path, data, true) }

func writeFile(path string, data []byte, durable bool) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	temporary := fmt.Sprintf("%s.%s.tmp", path, uuid.NewString())
	defer os.Remove(temporary)
	if durable {
		file, err := os.OpenFile(temporary, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = file.Write(data)
		if err == nil {
			err = file.Sync()
		}
		closeErr := file.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	} else if err := os.WriteFile(temporary, data, 0600); err != nil {
		return err
	}
	if err := os.Rename(temporary, path); err != nil {
		return err
	}
	if !durable || runtime.GOOS == "windows" {
		return nil
	}
	directory, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}

// writeJSON 与 writeJson 一致：两空格缩进加末尾换行。
func writeJSON(path string, value any) error {
	data, err := marshalIndent(value)
	if err != nil {
		return err
	}
	return writeText(path, append(data, '\n'))
}

func appendFile(path string, data []byte) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = file.Write(data)
	return err
}

func syncFile(path string) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	return file.Sync()
}

func fileSize(path string) (int64, error) {
	info, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	return info.Size(), nil
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// nowISO 是落盘与协议里的时刻格式：UTC 毫秒精度的 YYYY-MM-DDTHH:mm:ss.sssZ。
func nowISO() string { return formatISO(time.Now()) }

func formatISO(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

// parseMillis 与 Date.parse 一样接受 RFC 3339；解析不了返回 0（JS 是 NaN，写进 JSON 变 null，这里退回 0）。
func parseMillis(iso string) int64 {
	t, err := time.Parse(time.RFC3339Nano, iso)
	if err != nil {
		return 0
	}
	return t.UnixMilli()
}

// WriteJSON 给别的包用：两空格缩进加末尾换行，原子替换。
func WriteJSON(path string, value any) error { return writeJSON(path, value) }

// ReadJSON 给别的包用：不存在时返回 (false, nil)。
func ReadJSON(path string, out any) (bool, error) { return readJSON(path, out) }

// MarshalIndent 给别的包用：与 JSON.stringify(value, null, 2) 一致，不转义 HTML 字符。
func MarshalIndent(value any) ([]byte, error) { return marshalIndent(value) }
