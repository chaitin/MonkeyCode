/**
 * [INPUT]: 依赖 archive/zip、CRC 校验、本机文件读取和技能包限额。
 * [OUTPUT]: 提供有界原包校验、路径冲突检查、规范化文件读取、ZIP 重写与 ReadSkillArchive。
 * [POS]: 技能导入和下载在完整性校验后移除 macOS 元数据；专家包复用原始校验；标准技能包不重写。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path"
	"strings"
)

type skillZip struct {
	data       []byte
	archive    *zip.Reader
	names      []string
	entries    []ZipEntry
	changed    bool
	maxContent int
	maxFiles   int
}

const (
	zipMaxPathBytes = 4096
	zipMaxPathDepth = 128
)

// readSkillZip 先校验原包，再提供规范化文件；本机读取不经过 ZIP 重写。
func readSkillZip(file string) (*skillZip, error) {
	source, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer source.Close()
	data, err := io.ReadAll(io.LimitReader(source, skillMaxPackage+1))
	if err != nil {
		return nil, err
	}
	if len(data) > skillMaxPackage {
		return nil, errors.New("Skill ZIP exceeds 20 MiB")
	}
	return readSkillZipBytes(data)
}

func readSkillZipBytes(data []byte) (*skillZip, error) {
	result, err := readBoundedZip(data, skillMaxPackage, skillMaxContent, skillMaxFiles, 0)
	if err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, errors.New("skill_package_truncated")
		}
		var corrupt flate.CorruptInputError
		if errors.As(err, &corrupt) {
			return nil, errors.New("skill_package_corrupt")
		}
		return nil, err
	}
	// 先校验原包的路径、大小和 CRC，再去除系统元数据，不能借忽略文件绕过校验。
	for i, name := range result.names {
		if skillMetadata(name) {
			result.names[i], result.changed = "", true
		}
	}
	kept := result.entries[:0]
	for _, entry := range result.entries {
		if !skillMetadata(entry.Name) {
			kept = append(kept, entry)
		}
	}
	result.entries = kept
	if !hasManifestEntry(result.entries) {
		return nil, errors.New("skill_manifest_missing")
	}
	return result, nil
}

// ReadSkillArchive 校验内存中的 ZIP，预检和下载与上传共用解析、元数据清理和入口规则。
func ReadSkillArchive(data []byte) ([]ZipEntry, SkillManifest, error) {
	archive, err := readSkillZipBytes(data)
	if err != nil {
		return nil, SkillManifest{}, err
	}
	manifest, err := InspectSkillEntries(archive.entries)
	return archive.entries, manifest, err
}

func skillMetadata(name string) bool {
	for _, component := range strings.Split(strings.TrimSuffix(name, "/"), "/") {
		if component == "__MACOSX" || component == ".DS_Store" {
			return true
		}
	}
	return false
}

// readBoundedZip 校验所有原始负载；maxEntries 为 0 时保留本机技能仅计普通文件的语义。
func readBoundedZip(data []byte, maxPackage, maxContent, maxFiles, maxEntries int) (*skillZip, error) {
	if len(data) > maxPackage {
		return nil, errors.New("ZIP exceeds compressed size limit")
	}
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	// 严格 ZIP 模式拒绝所有反斜杠。保留读取结果，按下面的统一规则校验。
	if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
		return nil, err
	}
	if maxEntries > 0 && len(archive.File) > maxEntries {
		return nil, errors.New("Too many entries in ZIP")
	}
	result := &skillZip{data: data, archive: archive, names: make([]string, len(archive.File)), maxContent: maxContent, maxFiles: maxFiles}
	if err := result.validateHeaders(); err != nil {
		return nil, err
	}
	if err := result.readEntries(); err != nil {
		return nil, err
	}
	return result, nil
}

// validateHeaders 只记录规范化名称，不修改供完整性校验读取的原始条目。
func (z *skillZip) validateHeaders() error {
	type pathNode struct {
		children map[string]*pathNode
		entry    bool
		file     bool
	}
	root := &pathNode{}
	files := 0
	var expanded uint64
	for i, file := range z.archive.File {
		if len(file.Name) > zipMaxPathBytes {
			return errors.New("ZIP paths cannot exceed 4096 bytes")
		}
		name := strings.ReplaceAll(file.Name, `\`, "/")
		if file.FileInfo().IsDir() && !strings.HasSuffix(name, "/") {
			name += "/"
		}
		decoded := utf8Lossy([]byte(name))
		if len(decoded) > zipMaxPathBytes {
			return errors.New("ZIP paths cannot exceed 4096 bytes")
		}
		key := strings.TrimSuffix(decoded, "/")
		if key == "" || key == "." || strings.ContainsAny(key, "\x00:") || path.IsAbs(key) || path.Clean(key) != key || key == ".." || strings.HasPrefix(key, "../") {
			return errors.New("Skill packages cannot include unsafe paths")
		}
		if file.Mode()&os.ModeSymlink != 0 {
			return errors.New("Skill packages cannot include symbolic links")
		}
		if !file.Mode().IsRegular() && !file.FileInfo().IsDir() {
			return errors.New("Skill packages can only include regular files")
		}
		components := strings.Split(key, "/")
		if len(components) > zipMaxPathDepth {
			return errors.New("ZIP paths cannot exceed 128 components")
		}
		// 每个组件仅插入一次；隐式父目录可随后声明，但不能随后变成文件。
		node := root
		for _, component := range components {
			if node.file {
				return errors.New("ZIP contains conflicting file and parent paths")
			}
			if node.children == nil {
				node.children = make(map[string]*pathNode)
			}
			child := node.children[component]
			if child == nil {
				child = &pathNode{}
				node.children[component] = child
			}
			node = child
		}
		if node.entry {
			return errors.New("Skill packages cannot include duplicate paths")
		}
		directory := strings.HasSuffix(name, "/")
		if !directory && len(node.children) != 0 {
			return errors.New("ZIP contains conflicting file and parent paths")
		}
		node.entry = true
		node.file = !directory
		if file.Flags&1 != 0 {
			return errors.New("Encrypted ZIP packages are not supported")
		}
		if file.Method != zip.Store && file.Method != zip.Deflate {
			return fmt.Errorf("unsupported zip method %d for %q", file.Method, file.Name)
		}
		if strings.HasSuffix(name, "/") {
			if file.UncompressedSize64 != 0 {
				return errors.New("Skill packages cannot include non-empty directories")
			}
		} else {
			files++
			if files > z.maxFiles {
				return errors.New("Too many files in ZIP")
			}
		}
		if file.UncompressedSize64 > uint64(z.maxContent)-expanded {
			return errors.New("ZIP contents exceed the size limit")
		}
		expanded += file.UncompressedSize64
		z.names[i] = name
		z.changed = z.changed || name != file.Name
	}
	return nil
}

func (z *skillZip) readEntries() error {
	var expanded int64
	for i, file := range z.archive.File {
		directory := strings.HasSuffix(z.names[i], "/")
		limit := int64(z.maxContent) - expanded
		if directory {
			limit = 0
		}
		// 标准库对以 / 结尾的目录直接返回 EOF；去掉后缀以校验原始负载和描述符。
		original := *file
		original.Name = strings.TrimSuffix(original.Name, "/")
		reader, err := original.Open()
		if err != nil {
			return err
		}
		content, err := io.ReadAll(io.LimitReader(reader, limit+1))
		reader.Close()
		if err != nil {
			return err
		}
		if int64(len(content)) > limit {
			return errors.New("ZIP contents exceed the size limit")
		}
		// CRC 为 0 也必须校验；标准库在无数据描述符时会跳过该值。
		if crc32.ChecksumIEEE(content) != file.CRC32 {
			return zip.ErrChecksum
		}
		if !directory {
			expanded += int64(len(content))
			z.entries = append(z.entries, ZipEntry{Name: utf8Lossy([]byte(z.names[i])), Data: content})
		}
	}
	return nil
}

func (z *skillZip) packageBytes() ([]byte, error) {
	// 上传按全部条目（含目录）套本机上限；本机读取仅在 validateHeaders 中计算普通文件。服务端策略限额由服务端判定。
	if len(z.archive.File) > skillMaxFiles {
		return nil, errors.New("skill_package_too_many_entries")
	}
	if !z.changed {
		return z.data, nil
	}
	var buffer bytes.Buffer
	if err := z.writeTo(&buffer); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func (z *skillZip) writeTo(out io.Writer) error {
	w := zip.NewWriter(&skillZipWriter{out: out, remaining: skillMaxPackage})
	if err := w.SetComment(z.archive.Comment); err != nil {
		return err
	}
	for i, file := range z.archive.File {
		if z.names[i] == "" {
			continue
		}
		if strings.HasSuffix(z.names[i], "/") {
			// 目录负载已验证为空；允许空 deflate 流转换为标准目录条目。
			header := file.FileHeader
			header.Name = z.names[i]
			if _, err := w.CreateHeader(&header); err != nil {
				return err
			}
			continue
		}
		// 原始内容和描述符已校验；仅改名称，保留压缩数据、权限和 CRC。
		renamed := *file
		renamed.Name = z.names[i]
		if err := w.Copy(&renamed); err != nil {
			return err
		}
	}
	return w.Close()
}

type skillZipWriter struct {
	out       io.Writer
	remaining int
}

// Write 在分配输出缓冲区之前执行限额；文件数据和中央目录共用同一预算。
func (w *skillZipWriter) Write(data []byte) (int, error) {
	if len(data) > w.remaining {
		return 0, errors.New("Skill ZIP exceeds 20 MiB")
	}
	n, err := w.out.Write(data)
	w.remaining -= n
	return n, err
}
