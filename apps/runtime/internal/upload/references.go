// [INPUT]: 依赖完整文件引用、会话工作区与共享字节流预算。
// [OUTPUT]: 打开原工作区文件并计算有界摘要，供消息复制时再次核验。
// [POS]: 执行设备内的附件复用；权限由应用层校验，路径从根句柄打开。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package upload

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// BeginCopy 为一条消息的全部附件取得一份预算，避免多附件逐个占用导致自锁。
// 调用方在全部文件关闭且复制结束后释放。
func (s *Service) BeginCopy(ctx context.Context) (func(), error) { return s.stream(ctx) }

type FileSource struct {
	*os.File
	Size   int64
	SHA256 string
	ctx    context.Context
}

func (s *FileSource) Read(p []byte) (int, error) { return (contextReader{s.ctx, s.File}).Read(p) }

// OpenReference 的调用方先确认身份与会话，并持有 BeginCopy 返回的预算。
// 文件不存在时不创建槽位；同一次受理的重试由操作日志去重，不重新读取。
func (s *Service) OpenReference(ctx context.Context, ref device.FileRef) (*FileSource, error) {
	cwd := s.workspace(ref.SessionID)
	if !filepath.IsAbs(cwd) {
		return nil, ErrNotFound
	}
	base, err := workspace.Root(cwd)
	if err != nil {
		return nil, ErrNotFound
	}
	if _, err := workspace.Path(base, ref.Path); err != nil {
		return nil, ErrNotFound
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, ErrNotFound
	}
	before, err := root.Stat(filepath.FromSlash(ref.Path))
	if err != nil || !before.Mode().IsRegular() {
		_ = root.Close()
		return nil, ErrUnavailable
	}
	file, err := root.Open(filepath.FromSlash(ref.Path))
	_ = root.Close()
	if err != nil {
		return nil, ErrNotFound
	}
	fail := func(err error) (*FileSource, error) { _ = file.Close(); return nil, err }
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return fail(ErrUnavailable)
	}
	if info.Size() > MaxFileBytes {
		return fail(ErrTooLarge)
	}
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(contextReader{ctx, file}, info.Size()+1))
	if err != nil {
		return fail(err)
	}
	if n != info.Size() {
		return fail(ErrDigest)
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return fail(err)
	}
	return &FileSource{File: file, Size: n, SHA256: hex.EncodeToString(hash.Sum(nil)), ctx: ctx}, nil
}
