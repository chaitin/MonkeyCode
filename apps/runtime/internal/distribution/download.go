// [INPUT]: 依赖已验签的发行目标与调用方提供的私有暂存目录。
// [OUTPUT]: 流式下载并核对长度、摘要及本机架构 ELF；交付完整可执行文件，失败清理。
// [POS]: 更新下载边界；不解析业务账号配置，不停止旧服务，不直接运行下载结果。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package distribution

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

func (c Candidate) Download(ctx context.Context, directory string) (string, error) {
	_, machine, err := targetArchitecture(runtime.GOARCH)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	res, err := request(ctx, c.URL, "application/octet-stream")
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.ContentLength >= 0 && res.ContentLength != c.Size {
		return "", ErrInvalid
	}
	path := filepath.Join(directory, "monkeyai-runtime")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return "", err
	}
	complete := false
	defer func() {
		file.Close()
		if !complete {
			_ = os.Remove(path)
		}
	}()
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(res.Body, c.Size+1))
	if err != nil || size != c.Size || hex.EncodeToString(hash.Sum(nil)) != c.SHA256 {
		return "", ErrInvalid
	}
	var header [64]byte
	if _, err := file.ReadAt(header[:], 0); err != nil || string(header[:4]) != "\x7fELF" || header[4] != 2 || header[5] != 1 || binary.LittleEndian.Uint16(header[18:20]) != uint16(machine) {
		return "", ErrInvalid
	}
	if err := file.Chmod(0755); err != nil {
		return "", err
	}
	if err := file.Sync(); err != nil {
		return "", err
	}
	if err := file.Close(); err != nil {
		return "", err
	}
	complete = true
	return path, nil
}
