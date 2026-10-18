// [INPUT]: 依赖上传槽位、流式文件读写、SHA-256 和工作区发布。
// [OUTPUT]: 提供按偏移续传、摘要校验、完成以及入队读取。
// [POS]: 上传字节流边界；落盘偏移是重试依据，消息读取已完成的槽位。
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

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
)

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

func (s *Service) Write(ctx context.Context, target device.Identity, sessionID, id string, offset int64, body io.Reader) (Snapshot, error) {
	release, err := s.stream(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	defer release()
	item, err := s.lookup(id)
	if err != nil {
		return Snapshot{}, err
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	if err := s.check(item, target, sessionID); err != nil {
		return Snapshot{}, err
	}
	r := item.record
	if r.State != "uploading" {
		return snapshot(r), ErrConflict
	}
	if offset != r.Offset {
		return snapshot(r), ErrOffset
	}
	f, err := os.OpenFile(filepath.Join(s.root, id, "content.part"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return Snapshot{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < r.Offset {
		return Snapshot{}, ErrUnavailable
	}
	// 崩溃可能留下尚未确认的尾部；只承认记录中已经持久化的偏移。
	if err := f.Truncate(r.Offset); err != nil {
		return Snapshot{}, err
	}
	if _, err := f.Seek(r.Offset, io.SeekStart); err != nil {
		return Snapshot{}, err
	}
	limit := min(MaxChunkBytes, r.Size-r.Offset)
	n, err := io.Copy(f, io.LimitReader(contextReader{ctx, body}, limit+1))
	if err == nil && (n == 0 || n > limit) {
		err = ErrInvalid
	}
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		err = f.Sync()
	}
	if err != nil {
		_ = f.Truncate(r.Offset)
		return snapshot(r), err
	}
	r.Offset += n
	if err := s.save(r); err != nil {
		return snapshot(item.record), err
	}
	item.record = r
	return snapshot(r), nil
}

func checkDigest(ctx context.Context, f *os.File, r record) error {
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != r.Size {
		return ErrDigest
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(contextReader{ctx, f}, r.Size+1))
	if err != nil {
		return err
	}
	if n != r.Size || hex.EncodeToString(hash.Sum(nil)) != r.SHA256 {
		return ErrDigest
	}
	_, err = f.Seek(0, io.SeekStart)
	return err
}

func (s *Service) Complete(ctx context.Context, target device.Identity, sessionID, id string) (Snapshot, error) {
	release, err := s.stream(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	defer release()
	item, err := s.lookup(id)
	if err != nil {
		return Snapshot{}, err
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	if err := s.check(item, target, sessionID); err != nil {
		return Snapshot{}, err
	}
	r := item.record
	if r.State == "completed" {
		return snapshot(r), nil
	}
	if r.Offset != r.Size {
		return Snapshot{}, ErrIncomplete
	}
	f, err := os.OpenFile(filepath.Join(s.root, id, "content.part"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return Snapshot{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < r.Offset {
		return Snapshot{}, ErrUnavailable
	}
	// HEAD 已确认全部字节时，客户端会直接完成；此路径也要丢弃未提交的尾部。
	if err := f.Truncate(r.Offset); err != nil {
		return Snapshot{}, err
	}
	if err := checkDigest(ctx, f, r); err != nil {
		return Snapshot{}, err
	}
	if err := publish(ctx, f, r); err != nil {
		return Snapshot{}, err
	}
	r.State = "completed"
	r.FileRef = &device.FileRef{Identity: r.Target, SessionID: r.SessionID, Path: finalPath(r.Request)}
	if err := s.save(r); err != nil {
		return Snapshot{}, err
	}
	item.record = r
	// 完成记录先于删除临时字节；删除失败由槽位过期回收兜底。
	_ = f.Close()
	_ = os.Remove(filepath.Join(s.root, id, "content.part"))
	return snapshot(r), nil
}

// OpenSource 在复制期间锁定槽位。返回值关闭后才允许取消或过期清理。
// 消息取得独立副本，槽位清理不扫描或删除队列附件。
func (s *Service) OpenSource(ctx context.Context, target device.Identity, sessionID, id string) (io.ReadCloser, Snapshot, error) {
	item, err := s.lookup(id)
	if err != nil {
		return nil, Snapshot{}, err
	}
	item.mu.Lock()
	fail := func(err error) (io.ReadCloser, Snapshot, error) { item.mu.Unlock(); return nil, Snapshot{}, err }
	if err := s.check(item, target, sessionID); err != nil {
		return fail(err)
	}
	r := item.record
	if r.State != "completed" {
		return fail(ErrIncomplete)
	}
	root, err := os.OpenRoot(r.Workspace)
	if err != nil {
		return fail(err)
	}
	f, err := root.Open(finalPath(r.Request))
	_ = root.Close()
	if err != nil {
		return fail(err)
	}
	if err := checkDigest(ctx, f, r); err != nil {
		_ = f.Close()
		return fail(err)
	}
	return &source{File: f, release: item.mu.Unlock}, snapshot(r), nil
}

type source struct {
	*os.File
	release func()
}

func (s *source) Close() error {
	if s.release == nil {
		return nil
	}
	err := s.File.Close()
	s.release()
	s.release = nil
	return err
}

func removePublished(r record) error {
	root, err := os.OpenRoot(r.Workspace)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	path := finalPath(r.Request)
	for _, file := range []string{path, path + ".part"} {
		if err := root.Remove(file); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err := root.Remove(filepath.Dir(path)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
