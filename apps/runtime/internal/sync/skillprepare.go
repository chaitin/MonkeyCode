/**
 * [INPUT]: 依赖控制面下载、store 共用技能校验、缓存队列与本机文件系统。
 * [OUTPUT]: 实现技能包下载、摘要验证、解包、旧缓存复制与原子发布。
 * [POS]: skillpackages.go 的准备阶段；与上传共用入口规则，并在发布前再次核对授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (p *SkillPackages) prepare(entry *packageEntry) (PreparedPackage, error) {
	source := entry.source
	ctx := entry.ctx
	target := p.path(source)
	if prepared, err := p.readMetadata(target, source.PackageSHA256); err == nil {
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		p.remember(source, prepared)
		return prepared, nil
	} else if ctx.Err() != nil {
		return PreparedPackage{}, context.Cause(ctx)
	}
	temporary := fmt.Sprintf("%s.tmp-%s", target, uuid.NewString())
	archive := temporary + ".zip"
	ownsUnpackSlot := false
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return PreparedPackage{}, err
	}
	defer func() {
		if ownsUnpackSlot {
			p.mu.Lock()
			if len(p.unpackWaiters) > 0 {
				next := p.unpackWaiters[0]
				p.unpackWaiters = p.unpackWaiters[1:]
				close(next)
			} else {
				p.unpacking--
			}
			p.mu.Unlock()
		}
		_ = os.RemoveAll(temporary)
		_ = os.Remove(archive)
	}()
	publish := func() (PreparedPackage, error) {
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		if !p.valid(source) {
			return PreparedPackage{}, errors.New("skill_unavailable")
		}
		// 已发布的版本从不替换：活动会话可能还在读
		if err := os.Rename(temporary, target); err != nil && !errors.Is(err, fs.ErrExist) && !errors.Is(err, syscall.ENOTEMPTY) {
			return PreparedPackage{}, err
		}
		prepared, err := p.readMetadata(target, source.PackageSHA256)
		if err != nil {
			return PreparedPackage{}, err
		}
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		if !p.valid(source) {
			return PreparedPackage{}, errors.New("skill_unavailable")
		}
		p.remember(source, prepared)
		return prepared, nil
	}
	if source.ExpertID != "" {
		p.mu.Lock()
		legacy := p.cache[p.key(source)]
		p.mu.Unlock()
		if legacy != nil && legacy.Version == source.PackageSHA256 && legacy.RelativePath == p.relative(p.legacyPath(source)) {
			prepared, err := p.copyLegacy(ctx, source, temporary, legacy, publish)
			if err == nil {
				return prepared, nil
			}
			_ = os.RemoveAll(temporary)
			if ctx.Err() != nil || !p.valid(source) {
				return PreparedPackage{}, err
			}
			// 不完整或不安全的旧缓存经带认证的下载路径修复
		}
	}
	zero := int64(0)
	p.mu.Lock()
	p.updateLocked(entry, "downloading", func(state *PackageState) { state.DownloadedBytes = &zero; state.TotalBytes = source.PackageSizeBytes })
	p.mu.Unlock()
	downloadCtx, cancel := context.WithTimeout(ctx, downloadTimeout)
	defer cancel()
	response, err := p.api.Fetch(downloadCtx, source.DownloadPath, controlplane.RequestOptions{})
	if err != nil {
		return PreparedPackage{}, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 || response.Body == nil {
		return PreparedPackage{}, errors.New("skill_download_failed")
	}
	file, err := os.OpenFile(archive, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return PreparedPackage{}, err
	}
	hash := sha256.New()
	var bytes int64
	buffer := make([]byte, 1024*1024)
	for {
		if ctx.Err() != nil {
			file.Close()
			return PreparedPackage{}, context.Cause(ctx)
		}
		count, readErr := response.Body.Read(buffer)
		if count > 0 {
			bytes += int64(count)
			if bytes > maxPackageBytes {
				file.Close()
				return PreparedPackage{}, errors.New("Skill ZIP exceeds 20 MiB")
			}
			hash.Write(buffer[:count])
			if _, err := file.Write(buffer[:count]); err != nil {
				file.Close()
				return PreparedPackage{}, err
			}
			downloaded := bytes
			p.mu.Lock()
			p.updateLocked(entry, "downloading", func(state *PackageState) {
				state.DownloadedBytes = &downloaded
				state.TotalBytes = source.PackageSizeBytes
			})
			p.mu.Unlock()
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			file.Close()
			if ctx.Err() != nil {
				return PreparedPackage{}, context.Cause(ctx)
			}
			return PreparedPackage{}, errors.New("skill_download_failed")
		}
	}
	if err := file.Close(); err != nil {
		return PreparedPackage{}, err
	}
	if ctx.Err() != nil {
		return PreparedPackage{}, context.Cause(ctx)
	}
	if hex.EncodeToString(hash.Sum(nil)) != source.PackageSHA256 {
		return PreparedPackage{}, errors.New("skill_checksum_mismatch")
	}
	p.mu.Lock()
	p.updateLocked(entry, "verifying", nil)
	if p.unpacking >= 2 {
		wait := make(chan struct{})
		p.unpackWaiters = append(p.unpackWaiters, wait)
		p.mu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
			// 轮到我们时把名额还回去
			go func() {
				<-wait
				p.mu.Lock()
				if len(p.unpackWaiters) > 0 {
					next := p.unpackWaiters[0]
					p.unpackWaiters = p.unpackWaiters[1:]
					close(next)
				} else {
					p.unpacking--
				}
				p.mu.Unlock()
			}()
			return PreparedPackage{}, context.Cause(ctx)
		}
	} else {
		p.unpacking++
		p.mu.Unlock()
	}
	ownsUnpackSlot = true
	if ctx.Err() != nil {
		return PreparedPackage{}, context.Cause(ctx)
	}
	data, err := os.ReadFile(archive)
	if err != nil {
		return PreparedPackage{}, err
	}
	entries, manifest, err := store.ReadSkillArchive(data)
	if err != nil {
		return PreparedPackage{}, err
	}
	root := manifest.Root

	names := map[string]bool{}
	for _, item := range entries {
		if ctx.Err() != nil {
			return PreparedPackage{}, context.Cause(ctx)
		}
		if !strings.HasPrefix(item.Name, root) {
			return PreparedPackage{}, errors.New("Invalid skill package root")
		}
		name := item.Name[len(root):]
		if name == "" || cleanPosix(name) != name || strings.HasPrefix(name, "/") || containsDotDot(name) || unsafePackageName.MatchString(name) || names[name] {
			return PreparedPackage{}, errors.New("Invalid skill package path")
		}
		names[name] = true
		path := filepath.Join(temporary, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return PreparedPackage{}, err
		}
		if err := os.WriteFile(path, item.Data, 0o600); err != nil {
			return PreparedPackage{}, err
		}
	}
	return publish()
}

// copyLegacy 把专家技能包从旧位置复制过来；超限或内容不符时报错让调用方走下载。
func (p *SkillPackages) copyLegacy(ctx context.Context, source PackageSource, temporary string, legacy *cacheEntry, publish func() (PreparedPackage, error)) (PreparedPackage, error) {
	from := p.legacyPath(source)
	var files int
	var bytes int64
	err := filepath.Walk(from, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return errors.New("Invalid legacy skill cache")
		}
		rel, _ := filepath.Rel(from, path)
		dest := filepath.Join(temporary, rel)
		if info.IsDir() {
			return os.MkdirAll(dest, 0o700)
		}
		files++
		bytes += info.Size()
		if files > maxPackageFiles || bytes > maxContentBytes {
			return errors.New("Legacy skill cache exceeds limits")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(dest, data, 0o600)
	})
	if err != nil {
		return PreparedPackage{}, err
	}
	metadata, err := p.readMetadata(temporary, source.PackageSHA256)
	if err != nil {
		return PreparedPackage{}, err
	}
	if metadata.CommandName != legacy.CommandName || metadata.Invokable != legacy.Invokable {
		return PreparedPackage{}, errors.New("Legacy skill metadata changed")
	}
	return publish()
}
