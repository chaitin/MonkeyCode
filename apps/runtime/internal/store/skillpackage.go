/**
 * [INPUT]: 依赖本机文件系统、skillzip 路径规范化和 YAML 元信息。
 * [OUTPUT]: 提供技能包读取、创建、发现、预检和指纹，内存预检供专家拆包复用。
 * [POS]: store 的技能导入边界，供资源上传和本机技能配置共用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"syscall"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"gopkg.in/yaml.v3"
)

// 技能包：读取本机 ZIP 或目录、打包上传、发现来源并校验元信息。
// 本机 ZIP 由 skillzip.go 规范化路径；ReadZip 支持 stored / deflate，不处理 zip64 和加密。

// 体积类限额保护本机内存并防 zip bomb；文件数只是本机资源上限，不镜像服务端的策略限额。
// 服务端拒绝时由控制面以 ErrSkillPackageRejected 回报，界面按原因码提示，正文不透传。
const (
	skillMaxPackage  = 20 * 1024 * 1024
	skillMaxContent  = 50 * 1024 * 1024
	skillMaxFiles    = 5000
	skillMaxMarkdown = 512 * 1024
)

// ZipEntry 是包里的一个文件。
type ZipEntry struct {
	Name string
	Data []byte
}

// ReadZip 解出 ZIP 里的全部文件；maxFiles <= 0 或 maxBytes <= 0 表示不限。
func ReadZip(data []byte, maxFiles int, maxBytes int64) ([]ZipEntry, error) {
	// 找 End of Central Directory
	eocd := -1
	lower := len(data) - 65557
	if lower < 0 {
		lower = 0
	}
	for i := len(data) - 22; i >= lower; i-- {
		if binary.LittleEndian.Uint32(data[i:]) == 0x06054b50 {
			eocd = i
			break
		}
	}
	if eocd < 0 {
		return nil, errors.New("not a zip file")
	}
	count := int(binary.LittleEndian.Uint16(data[eocd+10:]))
	p := int(binary.LittleEndian.Uint32(data[eocd+16:]))
	out := []ZipEntry{}
	files := 0
	var total int64
	for n := 0; n < count; n++ {
		if p+46 > len(data) || binary.LittleEndian.Uint32(data[p:]) != 0x02014b50 {
			return nil, errors.New("bad central directory")
		}
		method := binary.LittleEndian.Uint16(data[p+10:])
		compSize := int(binary.LittleEndian.Uint32(data[p+20:]))
		nameLen := int(binary.LittleEndian.Uint16(data[p+28:]))
		extraLen := int(binary.LittleEndian.Uint16(data[p+30:]))
		commentLen := int(binary.LittleEndian.Uint16(data[p+32:]))
		localOffset := int(binary.LittleEndian.Uint32(data[p+42:]))
		if p+46+nameLen > len(data) {
			return nil, errors.New("bad central directory")
		}
		name := string(data[p+46 : p+46+nameLen])
		p += 46 + nameLen + extraLen + commentLen
		if strings.HasSuffix(name, "/") {
			continue
		}
		files++
		if maxFiles > 0 && files > maxFiles {
			return nil, errors.New("Too many files in ZIP")
		}
		if localOffset+30 > len(data) {
			return nil, errors.New("bad local header")
		}
		if binary.LittleEndian.Uint16(data[localOffset+6:])&1 != 0 {
			return nil, errors.New("Encrypted ZIP packages are not supported")
		}
		if binary.LittleEndian.Uint32(data[localOffset:]) != 0x04034b50 {
			return nil, errors.New("bad local header")
		}
		lNameLen := int(binary.LittleEndian.Uint16(data[localOffset+26:]))
		lExtraLen := int(binary.LittleEndian.Uint16(data[localOffset+28:]))
		start := localOffset + 30 + lNameLen + lExtraLen
		if start+compSize > len(data) || start < 0 {
			return nil, errors.New("Truncated ZIP")
		}
		raw := data[start : start+compSize]
		remaining := int64(-1)
		if maxBytes > 0 {
			remaining = maxBytes - total
			if remaining < 0 || (method == 0 && int64(len(raw)) > remaining) {
				return nil, errors.New("ZIP contents exceed the size limit")
			}
		}
		var content []byte
		switch method {
		case 0:
			content = append([]byte{}, raw...)
		case 8:
			reader := flate.NewReader(bytes.NewReader(raw))
			limit := int64(-1)
			if remaining >= 0 {
				limit = remaining
				if limit < 1 {
					limit = 1
				}
			}
			var inflated []byte
			var err error
			if limit >= 0 {
				inflated, err = io.ReadAll(io.LimitReader(reader, limit+1))
			} else {
				inflated, err = io.ReadAll(reader)
			}
			reader.Close()
			if err != nil {
				return nil, fmt.Errorf("invalid deflate stream for %s", name)
			}
			if limit >= 0 && int64(len(inflated)) > limit {
				return nil, errors.New("ZIP contents exceed the size limit")
			}
			content = inflated
		default:
			return nil, fmt.Errorf("unsupported zip method %d for %s", method, name)
		}
		if remaining >= 0 && int64(len(content)) > remaining {
			return nil, errors.New("ZIP contents exceed the size limit")
		}
		total += int64(len(content))
		// 文件名按 WHATWG 的 UTF-8 解码：坏字节换成 U+FFFD，与 Buffer#toString('utf8') 一致
		out = append(out, ZipEntry{Name: utf8Lossy([]byte(name)), Data: content})
	}
	return out, nil
}

// writeZip 与 TS 的 zip() 一致：deflate、UTF-8 文件名标志、固定属性。
func writeZip(entries []ZipEntry) ([]byte, error) {
	var files, directory bytes.Buffer
	offset := 0
	for _, entry := range entries {
		name := []byte(entry.Name)
		var compressed bytes.Buffer
		writer, err := flate.NewWriter(&compressed, flate.DefaultCompression)
		if err != nil {
			return nil, err
		}
		if _, err := writer.Write(entry.Data); err != nil {
			return nil, err
		}
		if err := writer.Close(); err != nil {
			return nil, err
		}
		checksum := crc32.ChecksumIEEE(entry.Data)
		local := make([]byte, 30)
		binary.LittleEndian.PutUint32(local[0:], 0x04034b50)
		binary.LittleEndian.PutUint16(local[4:], 20)
		binary.LittleEndian.PutUint16(local[6:], 0x800)
		binary.LittleEndian.PutUint16(local[8:], 8)
		binary.LittleEndian.PutUint16(local[12:], 33)
		binary.LittleEndian.PutUint32(local[14:], checksum)
		binary.LittleEndian.PutUint32(local[18:], uint32(compressed.Len()))
		binary.LittleEndian.PutUint32(local[22:], uint32(len(entry.Data)))
		binary.LittleEndian.PutUint16(local[26:], uint16(len(name)))
		central := make([]byte, 46)
		binary.LittleEndian.PutUint32(central[0:], 0x02014b50)
		binary.LittleEndian.PutUint16(central[4:], 20)
		binary.LittleEndian.PutUint16(central[6:], 20)
		binary.LittleEndian.PutUint16(central[8:], 0x800)
		binary.LittleEndian.PutUint16(central[10:], 8)
		binary.LittleEndian.PutUint16(central[14:], 33)
		binary.LittleEndian.PutUint32(central[16:], checksum)
		binary.LittleEndian.PutUint32(central[20:], uint32(compressed.Len()))
		binary.LittleEndian.PutUint32(central[24:], uint32(len(entry.Data)))
		binary.LittleEndian.PutUint16(central[28:], uint16(len(name)))
		binary.LittleEndian.PutUint32(central[42:], uint32(offset))
		files.Write(local)
		files.Write(name)
		files.Write(compressed.Bytes())
		directory.Write(central)
		directory.Write(name)
		offset += len(local) + len(name) + compressed.Len()
	}
	end := make([]byte, 22)
	binary.LittleEndian.PutUint32(end[0:], 0x06054b50)
	binary.LittleEndian.PutUint16(end[8:], uint16(len(entries)))
	binary.LittleEndian.PutUint16(end[10:], uint16(len(entries)))
	binary.LittleEndian.PutUint32(end[12:], uint32(directory.Len()))
	binary.LittleEndian.PutUint32(end[16:], uint32(offset))
	out := append(append(files.Bytes(), directory.Bytes()...), end...)
	if len(out) > skillMaxPackage {
		return nil, errors.New("Skill ZIP exceeds 20 MiB")
	}
	return out, nil
}

var skillPackageName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

// CreateSkillPackage 把名称、说明与正文装成只含 SKILL.md 的 ZIP。
func CreateSkillPackage(name, description, content string) ([]byte, error) {
	trimmed := text.Trim(name)
	if !skillPackageName.MatchString(trimmed) || text.Trim(description) == "" {
		return nil, errors.New("Invalid skill name or description")
	}
	data := []byte(fmt.Sprintf("---\nname: %s\ndescription: %s\n---\n\n%s\n", jsonString(trimmed), jsonString(description), content))
	if len(data) > skillMaxMarkdown {
		return nil, errors.New("SKILL.md exceeds 512 KiB")
	}
	return writeZip([]ZipEntry{{Name: "SKILL.md", Data: data}})
}

// fileURLToPath 与 Node 的 fileURLToPath 一致地处理 file: URL（含错误文字）；不是 file: 的原样返回。
func fileURLToPath(value string) (string, error) { return FileURLToPath(value) }

// FileURLToPath 把 file: URL 转成本机路径：POSIX 只认空主机或 localhost，Windows 把主机当 UNC；编码过的分隔符一律拒绝。
func FileURLToPath(value string) (string, error) {
	if !strings.HasPrefix(value, "file:") {
		return value, nil
	}
	parsed, err := url.Parse(value)
	if err != nil {
		return "", errors.New("Invalid URL")
	}
	escaped := strings.ToLower(parsed.EscapedPath())
	if runtime.GOOS == "windows" {
		if strings.Contains(escaped, "%2f") || strings.Contains(escaped, "%5c") {
			return "", errors.New("File URL path must not include encoded \\ or / characters")
		}
		path := strings.ReplaceAll(parsed.Path, "/", "\\")
		if parsed.Host != "" {
			return "\\\\" + parsed.Host + path, nil
		}
		if len(path) < 3 || path[0] != '\\' || !isDriveLetter(path[1]) || path[2] != ':' {
			return "", errors.New("File URL path must be absolute")
		}
		return path[1:], nil
	}
	if parsed.Host != "" && parsed.Host != "localhost" {
		return "", fmt.Errorf("File URL host must be \"localhost\" or empty on %s", runtime.GOOS)
	}
	if strings.Contains(escaped, "%2f") {
		return "", errors.New("File URL path must not include encoded / characters")
	}
	if parsed.Path == "" {
		return "", errors.New("File URL path must be absolute")
	}
	return parsed.Path, nil
}

func isDriveLetter(b byte) bool { return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') }

// jsonString 与 JSON.stringify 一样不转义 HTML 字符。
func jsonString(value string) string {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(value)
	return strings.TrimRight(buffer.String(), "\n")
}

// utf8Lossy 按 WHATWG 的 UTF-8 解码：每个最长的坏序列换成一个 U+FFFD。
func utf8Lossy(data []byte) string {
	if utf8.Valid(data) {
		return string(data)
	}
	var out strings.Builder
	for i := 0; i < len(data); {
		r, size := utf8.DecodeRune(data[i:])
		if r != utf8.RuneError || size == 3 {
			out.WriteRune(r)
			i += size
			continue
		}
		out.WriteRune(utf8.RuneError)
		i += maximalSubpart(data[i:])
	}
	return out.String()
}

// maximalSubpart 是一段坏序列里"本来可能成为合法字符"的最长前缀长度（至少 1）。
func maximalSubpart(data []byte) int {
	lead := data[0]
	var need int
	lower, upper := byte(0x80), byte(0xBF)
	switch {
	case lead >= 0xC2 && lead <= 0xDF:
		need = 1
	case lead == 0xE0:
		need, lower = 2, 0xA0
	case lead >= 0xE1 && lead <= 0xEC, lead == 0xEE, lead == 0xEF:
		need = 2
	case lead == 0xED:
		need, upper = 2, 0x9F
	case lead == 0xF0:
		need, lower = 3, 0x90
	case lead >= 0xF1 && lead <= 0xF3:
		need = 3
	case lead == 0xF4:
		need, upper = 3, 0x8F
	default:
		return 1
	}
	n := 1
	for n <= need && n < len(data) {
		b := data[n]
		if b < lower || b > upper {
			break
		}
		lower, upper = 0x80, 0xBF
		n++
	}
	return n
}

func skillPath(value string) (string, error) {
	resolved, err := fileURLToPath(value)
	if err != nil {
		return "", errors.New("Select a skill ZIP or folder")
	}
	if !filepath.IsAbs(resolved) {
		return "", errors.New("Select a skill ZIP or folder")
	}
	return resolved, nil
}

func hasManifestEntry(entries []ZipEntry) bool {
	for _, entry := range entries {
		if entry.Name == "SKILL.md" || strings.HasSuffix(entry.Name, "/SKILL.md") {
			return true
		}
	}
	return false
}

// readSkillFolder 读目录里的全部普通文件（相对路径用 /）。
func readSkillFolder(root string) ([]ZipEntry, error) {
	entries := []ZipEntry{}
	var total int64
	var visit func(directory string) error
	visit = func(directory string) error {
		children, err := os.ReadDir(directory)
		if err != nil {
			return err
		}
		for _, child := range children {
			file := filepath.Join(directory, child.Name())
			info, err := os.Lstat(file)
			if err != nil {
				return err
			}
			if info.Mode()&os.ModeSymlink != 0 {
				return errors.New("Skill packages cannot include symbolic links")
			}
			if info.IsDir() {
				if err := visit(file); err != nil {
					return err
				}
				continue
			}
			if !info.Mode().IsRegular() {
				return errors.New("Skill packages can only include regular files")
			}
			total += info.Size()
			if total > skillMaxContent || len(entries) >= skillMaxFiles {
				return errors.New("Skill packages allow at most 5000 files and 50 MiB of contents")
			}
			data, err := os.ReadFile(file)
			if err != nil {
				return err
			}
			relative, _ := filepath.Rel(root, file)
			entries = append(entries, ZipEntry{Name: filepath.ToSlash(relative), Data: data})
		}
		return nil
	}
	if err := visit(root); err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if entry.Name == "SKILL.md" {
			return entries, nil
		}
	}
	return nil, errors.New("Select a folder containing SKILL.md")
}

// ReadSkillEntries 校验原包并返回规范化路径的普通文件；本机读取不重写 ZIP。
func ReadSkillEntries(value string) ([]ZipEntry, error) {
	resolved, err := skillPath(value)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(resolved)
	if err != nil {
		return nil, err
	}
	if info.Mode().IsRegular() {
		if info.Size() > skillMaxPackage {
			return nil, errors.New("Skill ZIP exceeds 20 MiB")
		}
		archive, err := readSkillZip(resolved)
		if err != nil {
			return nil, err
		}
		return archive.entries, nil
	}
	if !info.IsDir() {
		return nil, errors.New("Select a skill ZIP or folder")
	}
	return readSkillFolder(resolved)
}

// ReadSkillPackage 给出可上传的 ZIP 字节；规范化反斜杠路径，标准 ZIP 原样，目录打包。
func ReadSkillPackage(value string) ([]byte, error) {
	resolved, err := skillPath(value)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(resolved)
	if err != nil {
		return nil, err
	}
	if info.Mode().IsRegular() {
		if info.Size() > skillMaxPackage {
			return nil, errors.New("Skill ZIP exceeds 20 MiB")
		}
		archive, err := readSkillZip(resolved)
		if err != nil {
			return nil, err
		}
		return archive.packageBytes()
	}
	if !info.IsDir() {
		return nil, errors.New("Select a skill ZIP or folder")
	}
	entries, err := readSkillFolder(resolved)
	if err != nil {
		return nil, err
	}
	return writeZip(entries)
}

// SkillFingerprint 是目录里每个文件的名字、大小与修改时间；内容没变时不必重新读取和哈希。
func SkillFingerprint(value string) (string, error) {
	resolved, err := skillPath(value)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(resolved)
	if err != nil {
		return "", err
	}
	mtime := func(info os.FileInfo) string {
		return fmt.Sprintf("%d", info.ModTime().UnixNano())
	}
	if info.Mode().IsRegular() {
		return fmt.Sprintf("file:%d:%s", info.Size(), mtime(info)), nil
	}
	var lines []string
	var visit func(directory string) error
	visit = func(directory string) error {
		children, err := os.ReadDir(directory)
		if err != nil {
			return err
		}
		for _, child := range children {
			file := filepath.Join(directory, child.Name())
			stat, err := os.Lstat(file)
			if err != nil {
				return err
			}
			if stat.IsDir() {
				if err := visit(file); err != nil {
					return err
				}
				continue
			}
			kind := "o"
			switch {
			case stat.Mode()&os.ModeSymlink != 0:
				kind = "l"
			case stat.Mode().IsRegular():
				kind = "f"
			}
			relative, _ := filepath.Rel(resolved, file)
			lines = append(lines, fmt.Sprintf("%s:%d:%s:%s", filepath.ToSlash(relative), stat.Size(), mtime(stat), kind))
		}
		return nil
	}
	if err := visit(resolved); err != nil {
		return "", err
	}
	sort.Slice(lines, func(i, j int) bool { return text.CompareCodePoints(lines[i], lines[j]) < 0 })
	return strings.Join(lines, "\n"), nil
}

// SkillImportSource 是一个待导入的技能来源。
type SkillImportSource struct {
	Path        string `json:"path"`
	Name        string `json:"name"`
	Error       string `json:"error,omitempty"`
	SkillName   string `json:"skillName,omitempty"`
	Description string `json:"description,omitempty"`
	FileCount   int    `json:"fileCount,omitempty"`
}

// DiscoverSkillImports 只展开父目录的直接子目录；技能内部的 references 等目录仍属于原技能包。
func DiscoverSkillImports(values []string) []SkillImportSource {
	var out []SkillImportSource
	seen := map[string]bool{}
	add := func(target, problem string) {
		if seen[target] {
			return
		}
		seen[target] = true
		name := filepath.Base(target)
		if name == "" || name == "." || name == string(filepath.Separator) {
			name = target
		}
		out = append(out, SkillImportSource{Path: target, Name: name, Error: problem})
	}
	hasManifest := func(directory string) (bool, error) {
		info, err := os.Lstat(filepath.Join(directory, "SKILL.md"))
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return false, nil
			}
			return false, err
		}
		if !info.Mode().IsRegular() {
			return false, errors.New("SKILL.md must be a regular file")
		}
		return true, nil
	}
	for _, value := range values {
		current := value
		err := func() error {
			resolved, err := fileURLToPath(value)
			if err != nil {
				return errors.New("Select skill ZIPs or folders")
			}
			current = resolved
			if !filepath.IsAbs(current) {
				return errors.New("Select skill ZIPs or folders")
			}
			current = filepath.Clean(current)
			info, err := os.Lstat(current)
			if err != nil {
				return err
			}
			if info.Mode()&os.ModeSymlink != 0 {
				return errors.New("Skill packages cannot include symbolic links")
			}
			real, err := filepath.EvalSymlinks(current)
			if err != nil {
				return err
			}
			current = real
			if info.Mode().IsRegular() {
				add(current, "")
				return nil
			}
			if info.IsDir() {
				manifest, err := hasManifest(current)
				if err != nil {
					return err
				}
				if manifest {
					add(current, "")
					return nil
				}
			}
			if !info.IsDir() {
				return errors.New("Select skill ZIPs or folders")
			}
			children, err := os.ReadDir(current)
			if err != nil {
				return err
			}
			sort.Slice(children, func(i, j int) bool { return text.CompareCodePoints(children[i].Name(), children[j].Name()) < 0 })
			found := false
			for _, child := range children {
				isLink := child.Type()&os.ModeSymlink != 0
				if !child.IsDir() && !isLink {
					continue
				}
				directory := filepath.Join(current, child.Name())
				childErr := func() error {
					if isLink {
						return errors.New("Skill packages cannot include symbolic links")
					}
					manifest, err := hasManifest(directory)
					if err != nil {
						return err
					}
					if !manifest {
						return nil
					}
					real, err := filepath.EvalSymlinks(directory)
					if err != nil {
						return err
					}
					add(real, "")
					found = true
					return nil
				}()
				if childErr != nil {
					add(directory, childErr.Error())
					found = true
				}
			}
			if !found {
				add(current, "skill_import_no_skills")
			}
			return nil
		}()
		if err != nil {
			add(current, errorText(err))
		}
	}
	if out == nil {
		out = []SkillImportSource{}
	}
	return out
}

// errorText 与 Node 的 error.message 对齐：系统调用错误写成 "ENOENT: no such file or directory, lstat '/path'"。
func errorText(err error) string {
	var pathErr *os.PathError
	if errors.As(err, &pathErr) {
		var errno syscall.Errno
		if errors.As(pathErr.Err, &errno) {
			if name, ok := errnoNames[errno]; ok {
				op := pathErr.Op
				if op == "readdirent" {
					op = "scandir"
				}
				return fmt.Sprintf("%s: %s, %s '%s'", name, errno.Error(), op, pathErr.Path)
			}
		}
		return pathErr.Err.Error()
	}
	return err.Error()
}

var errnoNames = map[syscall.Errno]string{syscall.ENOENT: "ENOENT", syscall.EACCES: "EACCES", syscall.EPERM: "EPERM", syscall.ENOTDIR: "ENOTDIR", syscall.EISDIR: "EISDIR", syscall.ELOOP: "ELOOP", syscall.ENAMETOOLONG: "ENAMETOOLONG", syscall.EEXIST: "EEXIST", syscall.EMFILE: "EMFILE", syscall.EIO: "EIO"}

var skillFrontmatterBlock = regexp.MustCompile(`(?s)^---\r?\n(.*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)`)

// parseFrontmatter 用 YAML 解析 frontmatter；不是映射（列表、标量、空）报错。与 TS 的 js-yaml load 一致。
func parseFrontmatter(block string) (map[string]any, error) {
	var value any
	if err := yaml.Unmarshal([]byte(block), &value); err != nil {
		return nil, err
	}
	fields, ok := value.(map[string]any)
	if !ok {
		return nil, errors.New("Invalid metadata")
	}
	return fields, nil
}

// skillInvokable：名字里有空白或路径分隔符的技能不能当斜杠命令，visibility 为 internal 的也不行。
func skillInvokable(fields map[string]any, name string) bool {
	return fields["visibility"] != "internal" && strings.IndexFunc(name, func(r rune) bool { return text.IsWhitespace(r) || r == '/' || r == '\\' }) < 0
}

// SkillFrontmatter 读 SKILL.md 的 name / description / visibility；读不到 name 或 description 报错。
func SkillFrontmatter(markdown string) (name, description string, invokable bool, err error) {
	markdown = strings.TrimPrefix(markdown, "\uFEFF")
	match := skillFrontmatterBlock.FindStringSubmatch(markdown)
	if match == nil {
		return "", "", false, errors.New("Invalid SKILL.md metadata")
	}
	fields, err := parseFrontmatter(match[1])
	if err != nil {
		return "", "", false, errors.New("Invalid SKILL.md metadata")
	}
	name, hasName := fields["name"].(string)
	description, hasDescription := fields["description"].(string)
	if !hasName || text.Trim(name) == "" || !hasDescription {
		return "", "", false, errors.New("Invalid SKILL.md metadata")
	}
	return name, description, skillInvokable(fields, name), nil
}

var skillImportFrontmatter = regexp.MustCompile(`(?s)^---\r?\n(.*?)\r?\n---\r?\n`)

// InspectSkillImports 解析与校验只读取本地包；用户确认后才调用服务端导入接口。
func InspectSkillImports(values []string) []SkillImportSource {
	sources := DiscoverSkillImports(values)
	for index := range sources {
		source := &sources[index]
		if source.Error != "" {
			continue
		}
		if err := inspectSkillImport(source); err != nil {
			source.Error = errorText(err)
		}
	}
	return sources
}

func inspectSkillImport(source *SkillImportSource) error {
	data, err := ReadSkillPackage(source.Path)
	if err != nil {
		return err
	}
	entries, err := ReadZip(data, skillMaxFiles, skillMaxContent)
	if err != nil {
		return err
	}
	return inspectSkillEntries(source, entries)
}

func inspectSkillEntries(source *SkillImportSource, entries []ZipEntry) error {
	var manifests []ZipEntry
	for _, entry := range entries {
		if entry.Name == "SKILL.md" || strings.HasSuffix(entry.Name, "/SKILL.md") {
			manifests = append(manifests, entry)
		}
	}
	if len(manifests) == 0 {
		return errors.New("skill_import_invalid_manifest")
	}
	if len(manifests) != 1 {
		return errors.New("skill_import_multiple_manifests")
	}
	manifest := manifests[0]
	if len(manifest.Data) > skillMaxMarkdown {
		return errors.New("SKILL.md exceeds 512 KiB")
	}
	if !utf8.Valid(manifest.Data) {
		return errors.New("skill_import_invalid_manifest")
	}
	markdown := string(manifest.Data)
	// 与 TS 的 ignoreBOM 一致：BOM 保留在正文里，所以带 BOM 的文件匹配不上 frontmatter
	block := skillImportFrontmatter.FindStringSubmatch(markdown)
	if block == nil {
		return errors.New("skill_import_invalid_manifest")
	}
	fields, err := parseFrontmatter(block[1])
	if err != nil {
		return errors.New("skill_import_invalid_manifest")
	}
	name, hasName := fields["name"].(string)
	if !hasName || !skillPackageName.MatchString(name) {
		return errors.New("skill_import_invalid_name")
	}
	description, hasDescription := fields["description"].(string)
	if !hasDescription || text.Trim(description) == "" {
		return errors.New("skill_import_missing_description")
	}
	root := strings.TrimSuffix(manifest.Name, "SKILL.md")
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name, root) {
			return errors.New("skill_import_invalid_manifest")
		}
	}
	source.SkillName = name
	source.Description = text.Trim(description)
	source.FileCount = len(entries)
	return nil
}
