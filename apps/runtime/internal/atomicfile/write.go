// [INPUT]: 依赖标准库文件操作、UUID 临时文件名与平台的替换实现。
// [OUTPUT]: 提供 Write 原子替换、WriteDurable 持久替换和配套的 ReadFile；Windows 上读写互相短暂占用时有界重试。
// [POS]: runtime 的底层文件写入原语；store 和 engine 共用，不依赖业务类型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package atomicfile

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"github.com/google/uuid"
)

// Write 先写同目录临时文件，再替换目标；错误不截断已有文件。
func Write(path string, data []byte) error { return writeFile(path, data, false) }

// WriteDurable 在替换前同步文件，替换后同步父目录；Windows 不同步目录。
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
	if err := replace(temporary, path); err != nil {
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
