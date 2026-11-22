// [INPUT]: 依赖发行包内设计文件清单、按 SHA-256 压缩的资源和已加安装锁的私有状态根。
// [OUTPUT]: PrepareDesign 支持取消校验和解压；换版失败或切换中断时保留可恢复的旧目录。
// [POS]: Linux 独立设计宿主的资源边界。缓存仅含可重建的代码，不存放授权或画布。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package bundledengine

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

type designFile struct {
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

type designIndex map[string]*designFile

func designMode(name string) fs.FileMode {
	if name == "monkeyai-node" {
		return 0500
	}
	return 0400
}

// 调用者持有整个独立实例的安装锁，直到设计子进程退出。
func PrepareDesign(ctx context.Context, root string) (string, error) {
	return prepareDesign(ctx, root, designFiles)
}

func prepareDesign(ctx context.Context, root string, assets fs.FS) (string, error) {
	index, err := fs.ReadFile(assets, "payload/design-files.json")
	if err != nil {
		return "", err
	}
	var files designIndex
	if err := json.Unmarshal(index, &files); err != nil || files["monkeyai-node"] == nil || files["design.cjs"] == nil {
		return "", ErrInvalid
	}
	cache := filepath.Join(root, "design-cache")
	if err := ctx.Err(); err != nil {
		return "", err
	}
	stage, previous := cache+".next", cache+".old"
	// 进程可能在两次改名之间停止。先恢复旧入口，再决定是否需要准备新版。
	if _, err := os.Lstat(cache); errors.Is(err, fs.ErrNotExist) {
		if err := os.Rename(previous, cache); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
	}
	if files.matches(ctx, cache) {
		_ = removeDesignTree(stage)
		_ = removeDesignTree(previous)
		return cache, nil
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := removeDesignTree(stage); err != nil {
		return "", err
	}
	if err := os.Mkdir(stage, 0700); err != nil {
		return "", err
	}
	defer os.RemoveAll(stage)
	for name, file := range files {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		if !fs.ValidPath(name) || name == "." {
			return "", ErrInvalid
		}
		local, err := filepath.Localize(name)
		if err != nil {
			return "", err
		}
		path := filepath.Join(stage, local)
		if file == nil {
			if err := os.MkdirAll(path, 0700); err != nil {
				return "", err
			}
			continue
		}
		if file.Size < 0 || !hashPattern.MatchString(file.SHA256) {
			return "", ErrInvalid
		}
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return "", err
		}
		if err := file.install(ctx, assets, path, designMode(name)); err != nil {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			return "", err
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	// 安装锁内先移开旧目录，只有新目录就位后才回收旧文件。
	if _, err := os.Lstat(cache); err == nil {
		if err := removeDesignTree(previous); err != nil {
			return "", err
		}
		if err := os.Rename(cache, previous); err != nil {
			return "", err
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	if err := os.Rename(stage, cache); err != nil {
		if _, statErr := os.Lstat(previous); statErr == nil {
			return "", errors.Join(err, os.Rename(previous, cache))
		}
		return "", err
	}
	_ = removeDesignTree(previous)
	return cache, nil
}

// 缓存属于当前安装。只在正常清理遇到权限错误时修复其中的目录权限。
func removeDesignTree(dir string) error {
	err := os.RemoveAll(dir)
	if !errors.Is(err, fs.ErrPermission) {
		return err
	}
	if err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err == nil && entry.IsDir() {
			return os.Chmod(path, 0700)
		}
		return err
	}); err != nil {
		return err
	}
	return os.RemoveAll(dir)
}

func (f *designFile) install(ctx context.Context, assets fs.FS, path string, mode fs.FileMode) error {
	blob, err := assets.Open("payload/design/" + f.SHA256 + ".gz")
	if err != nil {
		return err
	}
	defer blob.Close()
	reader, err := gzip.NewReader(blob)
	if err != nil {
		return err
	}
	defer reader.Close()
	return installFile(path, contextReader{ctx, reader}, f.SHA256, f.Size, mode)
}

func (files designIndex) matches(ctx context.Context, dir string) bool {
	root, err := os.Lstat(dir)
	if err != nil || !root.IsDir() || root.Mode().Perm() != 0700 {
		return false
	}
	count := 0
	err = fs.WalkDir(os.DirFS(dir), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if name == "." {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		file, ok := files[name]
		if !ok || (file == nil) != entry.IsDir() {
			return ErrInvalid
		}
		count++
		if file == nil {
			if info.Mode().Perm() != 0700 {
				return ErrInvalid
			}
			return nil
		}
		if !info.Mode().IsRegular() || info.Mode().Perm() != designMode(name) {
			return ErrInvalid
		}
		return verifyFile(ctx, filepath.Join(dir, filepath.FromSlash(name)), file.SHA256, file.Size)
	})
	return err == nil && count == len(files)
}
