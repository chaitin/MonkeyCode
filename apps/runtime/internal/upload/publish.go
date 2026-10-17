//go:build go1.25

// [INPUT]: 依赖已固定的 Go 工具链、os.Root 目录边界与校验后的上传文件。
// [OUTPUT]: 将附件流式复制到工作区并原子发布。
// [POS]: 跨文件系统发布适配；Root.Rename 保证重命名不能逃出工作区。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package upload

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

func publish(ctx context.Context, input *os.File, r record) error {
	root, err := os.OpenRoot(r.Workspace)
	if err != nil {
		return err
	}
	defer root.Close()
	path := finalPath(r.Request)
	for _, directory := range []string{".monkeyai", ".monkeyai/uploads", filepath.Dir(path)} {
		if err := root.Mkdir(directory, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		info, err := root.Lstat(directory)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return ErrUnavailable
		}
	}
	if f, err := root.OpenFile(".monkeyai/uploads/.gitignore", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600); err == nil {
		_, _ = f.WriteString("*\n")
		_ = f.Close()
	}
	temp := path + ".part"
	if err := root.Remove(temp); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	f, err := root.OpenFile(temp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close(); _ = root.Remove(temp) }()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, hash), io.LimitReader(contextReader{ctx, input}, r.Size+1))
	if err == nil && (n != r.Size || hex.EncodeToString(hash.Sum(nil)) != r.SHA256) {
		err = ErrDigest
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := root.Rename(temp, path); err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		directory, err := root.Open(filepath.Dir(path))
		if err != nil {
			return err
		}
		defer directory.Close()
		return directory.Sync()
	}
	return nil
}
