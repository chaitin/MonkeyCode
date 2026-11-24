// [INPUT]: 依赖编译时资源、distribution 的公开更新配置校验、gzip、SHA-256 与原子改名。
// [OUTPUT]: 提供内嵌版本与更新信任根、安装释放和已安装引擎校验。
// [POS]: 独立单文件的资源边界；上层安装器确定目录与权限，业务引擎仍走 stdio。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package bundledengine

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"

	"github.com/chaitin/MonkeyAI/runtime/internal/distribution"
)

const MaxEngineSize = 512 << 20
const LicenseFile = "LICENSES.txt"

var (
	ErrMissing     = errors.New("runtime_bundle_missing")
	ErrInvalid     = errors.New("runtime_bundle_invalid")
	ErrInstalled   = errors.New("runtime_bundle_not_installed")
	versionPattern = regexp.MustCompile(`^[0-9][0-9A-Za-z._-]{0,79}$`)
	hashPattern    = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

type Info struct {
	Schema          int                  `json:"schema"`
	Development     bool                 `json:"development,omitempty"`
	Version         string               `json:"version"`
	RuntimeRevision string               `json:"runtimeRevision"`
	EngineRevision  string               `json:"engineRevision"`
	OS              string               `json:"os"`
	Arch            string               `json:"arch"`
	EngineSize      int64                `json:"engineSize"`
	EngineSHA256    string               `json:"engineSha256"`
	LicenseSHA256   string               `json:"licenseSha256"`
	Updates         *distribution.Source `json:"updates,omitempty"`
}

type Bundle struct {
	Info                Info
	compressed, notices []byte
}

func Available() bool { return len(metadata) != 0 }

func (b *Bundle) Licenses() string { return string(b.notices) }

func Current() (*Bundle, error) { return Parse(metadata, compressedEngine, licenses) }

// Parse 校验由构建交付的资源；外部下载的真实性仍由发行签名确认。
func Parse(meta, compressed, notices []byte) (*Bundle, error) {
	if len(meta) == 0 {
		return nil, ErrMissing
	}
	var info Info
	decoder := json.NewDecoder(bytes.NewReader(meta))
	decoder.DisallowUnknownFields()
	if len(meta) > 16384 || decoder.Decode(&info) != nil || decoder.Decode(new(any)) != io.EOF {
		return nil, ErrInvalid
	}
	if info.Schema != 1 || !versionPattern.MatchString(info.Version) || info.OS != runtime.GOOS || info.Arch != runtime.GOARCH ||
		info.RuntimeRevision == "" || info.EngineRevision == "" || info.EngineSize < 1 || info.EngineSize > MaxEngineSize ||
		!hashPattern.MatchString(info.EngineSHA256) || !hashPattern.MatchString(info.LicenseSHA256) ||
		len(compressed) == 0 || len(compressed) > MaxEngineSize || len(notices) == 0 || len(notices) > 8<<20 || digest(notices) != info.LicenseSHA256 {
		return nil, ErrInvalid
	}
	if info.Updates != nil && info.Updates.Validate() != nil {
		return nil, ErrInvalid
	}
	return &Bundle{Info: info, compressed: compressed, notices: notices}, nil
}

func digest(data []byte) string { sum := sha256.Sum256(data); return hex.EncodeToString(sum[:]) }

type contextReader struct {
	ctx context.Context
	io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}

// VerifyFile 只接受普通文件；长度和摘要均属于同一发行清单。
func VerifyFile(path, expected string, size int64) error {
	return verifyFile(context.Background(), path, expected, size)
}

func verifyFile(ctx context.Context, path, expected string, size int64) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != size {
		return ErrInvalid
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return ErrInvalid
	}
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(contextReader{ctx, file}, size+1))
	if err != nil || n != size || hex.EncodeToString(hash.Sum(nil)) != expected {
		return ErrInvalid
	}
	return nil
}

func (b *Bundle) EngineName() string {
	if b.Info.OS == "windows" {
		return "ohmyagent.exe"
	}
	return "ohmyagent"
}

// Install 的目录必须已经由安装器创建；不沿链接写入，不覆盖已有的不同内容。
func (b *Bundle) Install(directory string) (string, error) {
	info, err := os.Lstat(directory)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", ErrInvalid
	}
	path := filepath.Join(directory, b.EngineName())
	reader, err := gzip.NewReader(bytes.NewReader(b.compressed))
	if err != nil {
		return "", ErrInvalid
	}
	defer reader.Close()
	if err := installFile(path, reader, b.Info.EngineSHA256, b.Info.EngineSize, 0755); err != nil {
		return "", err
	}
	if err := installFile(filepath.Join(directory, LicenseFile), bytes.NewReader(b.notices), b.Info.LicenseSHA256, int64(len(b.notices)), 0644); err != nil {
		return "", err
	}
	return path, nil
}

func installFile(path string, source io.Reader, expected string, size int64, mode os.FileMode) error {
	if err := VerifyFile(path, expected, size); err == nil {
		info, err := os.Lstat(path)
		if err != nil || info.Mode().Perm() != mode {
			return ErrInvalid
		}
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".bundle-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(source, size+1))
	if err != nil || n != size || hex.EncodeToString(hash.Sum(nil)) != expected {
		return ErrInvalid
	}
	if err = file.Chmod(mode); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	// 安装锁由上层持有；已有同名文件也不能在错误恢复中被覆盖。
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return ErrInvalid
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (b *Bundle) InstalledEngine(executable string) (string, error) {
	path := filepath.Join(filepath.Dir(executable), b.EngineName())
	if err := VerifyFile(path, b.Info.EngineSHA256, b.Info.EngineSize); err != nil {
		return "", ErrInstalled
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm()&0111 == 0 {
		return "", ErrInstalled
	}
	return path, nil
}
