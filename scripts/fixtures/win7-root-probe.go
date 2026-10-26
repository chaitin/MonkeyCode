// [INPUT]: 依赖目标系统的 Root、资源目录遍历、目录联接与重命名语义。
// [OUTPUT]: 验证资源摘要、跨缓冲区目录枚举、访问与删除边界；可单独验证指定卷的目录。
// [POS]: Win7 文件系统探针；所有写入仅在自建临时夹具内，目录模式不要求支持联接。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func assert(ok bool, message string) {
	if !ok {
		panic(message)
	}
}

func junction(link, target string) {
	if runtime.GOOS != "windows" {
		must(os.Symlink(target, link))
		return
	}
	// 仅把生成的夹具路径传给 cmd；TEMP 含 shell 元字符时拒绝运行。
	assert(!strings.ContainsAny(link+target, "%&|<>^!\"\r\n"), "Use a test TEMP directory without cmd metacharacters")
	output, err := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", link, target).CombinedOutput()
	if err != nil {
		panic(fmt.Sprintf("create fixture junction: %v: %s", err, output))
	}
}

// --- 专家资源：覆盖 PackageDigest 的 Stat、WalkDir、Open 和读取路径 ---
func checkResources(root *os.Root) {
	info, err := root.Stat(".")
	must(err)
	assert(info.IsDir(), "Root.Stat(.) did not return a directory")
	info, err = root.Lstat(".")
	must(err)
	assert(info.IsDir(), "Root.Lstat(.) did not return a directory")
	must(root.MkdirAll("公文专家/skills/写作", 0700))
	resource, err := root.OpenRoot("公文专家")
	must(err)
	defer resource.Close()
	files := []struct{ name, content string }{
		{"expert.json", `{"schema_version":1,"id":"document","name":"公文专家","prompt_file":"prompt.md"}`},
		{"prompt.md", "协助撰写公文。"},
		{"skills/写作/SKILL.md", "# 公文写作\n保持措辞准确。"},
	}
	want := sha256.New()
	for _, file := range files {
		must(resource.WriteFile(file.name, []byte(file.content), 0600))
		fmt.Fprintf(want, "%d:%s\x00%d\x00%s", len(file.name), file.name, len(file.content), file.content)
	}
	got := sha256.New()
	count := 0
	must(fs.WalkDir(resource.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		file, err := resource.Open(path)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			return err
		}
		assert(info.Mode().IsRegular(), "resource file is not regular")
		fmt.Fprintf(got, "%d:%s\x00%d\x00", len(path), path, info.Size())
		size, err := io.Copy(got, file)
		assert(size == info.Size(), "resource file size changed while reading")
		count++
		return err
	}))
	assert(count == len(files), "resource walk omitted files")
	assert(string(got.Sum(nil)) == string(want.Sum(nil)), "resource digest mismatch")
}

// --- 目录枚举：超过 Windows 64 KiB 缓冲区，检查续读、元数据与空目录 ---
func checkDirectoryEnumeration(root *os.Root) int {
	const directory = "目录枚举"
	must(root.MkdirAll(directory+"/子目录", 0700))
	want := map[string]int64{"子目录": -1}
	const fileCount = 640
	for i := 0; i < fileCount; i++ {
		name := fmt.Sprintf("条目 %04d %s.txt", i, strings.Repeat("中文", 24))
		data := []byte(fmt.Sprintf("content-%04d", i))
		must(root.WriteFile(filepath.Join(directory, name), data, 0600))
		want[name] = int64(len(data))
	}
	for _, mode := range []string{"ReadDir", "Readdir", "Readdirnames"} {
		file, err := root.Open(directory)
		must(err)
		seen := make(map[string]bool)
		for {
			var infos []os.FileInfo
			var readErr error
			switch mode {
			case "ReadDir":
				var entries []os.DirEntry
				entries, readErr = file.ReadDir(37)
				for _, entry := range entries {
					info, err := entry.Info()
					must(err)
					assert(entry.Type() == info.Mode().Type(), "directory entry type mismatch")
					infos = append(infos, info)
				}
			case "Readdir":
				infos, readErr = file.Readdir(37)
			case "Readdirnames":
				var names []string
				names, readErr = file.Readdirnames(37)
				for _, name := range names {
					info, err := root.Stat(filepath.Join(directory, name))
					must(err)
					infos = append(infos, info)
				}
			}
			if readErr != nil && readErr != io.EOF {
				panic(fmt.Sprintf("%s: %v", mode, readErr))
			}
			for _, info := range infos {
				size, exists := want[info.Name()]
				assert(exists && !seen[info.Name()], "directory entry is unexpected or duplicated")
				assert(info.IsDir() == (size < 0), "directory entry kind mismatch")
				if size >= 0 {
					assert(info.Mode().IsRegular() && info.Size() == size, "directory file metadata mismatch")
				}
				seen[info.Name()] = true
			}
			if readErr == io.EOF {
				break
			}
			assert(len(infos) > 0, "directory enumeration made no progress")
		}
		must(file.Close())
		assert(len(seen) == len(want), "directory enumeration omitted entries")
	}
	entries, err := os.ReadDir(filepath.Join(root.Name(), directory))
	must(err)
	assert(len(entries) == len(want), "os.ReadDir omitted entries")
	must(root.Mkdir("空目录", 0700))
	empty, err := root.Open("空目录")
	must(err)
	entries, err = empty.ReadDir(1)
	assert(err == io.EOF && len(entries) == 0, "empty directory did not return EOF")
	must(empty.Close())
	entries, err = fs.ReadDir(root.FS(), "空目录")
	must(err)
	assert(len(entries) == 0, "empty directory contained entries")
	return len(want)
}

func main() {
	allowModern := flag.Bool("allow-modern", false, "validate the fixture on another OS; does not certify Windows 7")
	baseDirectory := flag.String("base-dir", "", "create the temporary fixture under this existing directory or share")
	directoryOnly := flag.Bool("directory-only", false, "validate enumeration without requiring junction support")
	flag.Parse()
	version := runtime.GOOS
	if runtime.GOOS == "windows" {
		output, err := exec.Command("cmd.exe", "/d", "/c", "ver").CombinedOutput()
		must(err)
		version = strings.TrimSpace(string(output))
	}
	isWin7 := runtime.GOOS == "windows" && runtime.GOARCH == "amd64" && strings.Contains(version, "6.1.7601")
	assert(isWin7 || *allowModern, "Run on Win7 SP1 x64, or use --allow-modern only to check the fixture")
	base, err := os.MkdirTemp(*baseDirectory, "monkeyai-root-probe-")
	must(err)
	defer os.RemoveAll(base)
	inside, outside := filepath.Join(base, "inside"), filepath.Join(base, "outside")
	for _, directory := range []string{inside, filepath.Join(outside, "victim"), filepath.Join(inside, "ordinary", "nested")} {
		must(os.MkdirAll(directory, 0700))
	}
	sentinel := filepath.Join(outside, "victim", "keep.txt")
	must(os.WriteFile(sentinel, []byte("outside sentinel"), 0600))
	must(os.WriteFile(filepath.Join(inside, "ordinary", "nested", "中文 file.txt"), []byte("inside"), 0600))
	root, err := os.OpenRoot(inside)
	must(err)
	defer root.Close()
	checkResources(root)
	entries := checkDirectoryEnumeration(root)
	result := map[string]any{"ok": true, "scope": "root-filesystem", "win7": isWin7, "os": version, "arch": runtime.GOARCH, "go": runtime.Version(), "resourceDigest": true, "rootStat": true, "directoryEnumeration": true, "directoryEntries": entries}
	if *directoryOnly {
		result["scope"] = "directory-enumeration"
		must(json.NewEncoder(os.Stdout).Encode(result))
		return
	}
	must(root.RemoveAll("ordinary"))
	_, err = os.Stat(filepath.Join(inside, "ordinary"))
	assert(os.IsNotExist(err), "ordinary nested deletion failed")
	assert(root.RemoveAll(filepath.Join("..", "outside", "victim")) != nil, "parent escape was accepted")
	junction(filepath.Join(inside, "bridge"), outside)
	escape := filepath.Join("bridge", "victim", "keep.txt")
	_, err = root.Stat(escape)
	assert(err != nil, "stat escaped through a junction")
	_, err = root.ReadFile(escape)
	assert(err != nil, "read escaped through a junction")
	if file, err := root.OpenFile(escape, os.O_WRONLY|os.O_TRUNC, 0600); err == nil {
		file.Close()
		panic("truncate escaped through a junction")
	}
	assert(root.RemoveAll(filepath.Join("bridge", "victim")) != nil, "junction escape was accepted")
	content, err := os.ReadFile(sentinel)
	must(err)
	assert(string(content) == "outside sentinel", "outside file changed through a junction")
	must(root.RemoveAll("bridge"))
	_, err = os.Stat(sentinel)
	must(err)
	changing, parked, link := filepath.Join(inside, "changing"), filepath.Join(inside, "parked"), filepath.Join(inside, "outside-link")
	must(os.MkdirAll(filepath.Join(changing, "victim"), 0700))
	junction(link, outside)
	stop := make(chan struct{})
	var worker sync.WaitGroup
	var swaps atomic.Int64
	worker.Add(1)
	go func() {
		defer worker.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			if os.Rename(changing, parked) == nil {
				if os.Rename(link, changing) == nil {
					swaps.Add(1)
					runtime.Gosched()
					_ = os.Rename(changing, link)
				}
				_ = os.Rename(parked, changing)
			}
			runtime.Gosched()
		}
	}()
	for i := 0; i < 200; i++ {
		// 竞争重命名可以使访问失败，但不能读取或修改边界外的哨兵文件。
		escape := filepath.Join("changing", "victim", "keep.txt")
		_, err := root.ReadFile(escape)
		assert(err != nil, "read escaped during concurrent replacement")
		if file, err := root.OpenFile(escape, os.O_WRONLY|os.O_TRUNC, 0600); err == nil {
			file.Close()
			panic("truncate escaped during concurrent replacement")
		}
		_ = root.RemoveAll(filepath.Join("changing", "victim"))
		runtime.Gosched()
	}
	close(stop)
	worker.Wait()
	assert(swaps.Load() > 0, "fixture could not exercise concurrent junction replacement")
	content, err = os.ReadFile(sentinel)
	must(err)
	assert(string(content) == "outside sentinel", "outside file changed during concurrent replacement")
	// 路径被替换后 Root 必须仍绑定已打开目录；系统禁止重命名时记录该约束。
	must(os.Mkdir(filepath.Join(inside, "victim"), 0700))
	must(os.WriteFile(filepath.Join(inside, "victim", "remove.txt"), []byte("inside"), 0600))
	moved := filepath.Join(base, "moved")
	renameResult := "root retained after rename"
	if err := os.Rename(inside, moved); err != nil {
		renameResult = "OS denied renaming the open root"
	} else {
		junction(inside, outside)
		content, err := root.ReadFile("公文专家/prompt.md")
		must(err)
		assert(string(content) == "协助撰写公文。", "read did not act on the opened root")
		must(root.RemoveAll("victim"))
		_, err = os.Stat(filepath.Join(moved, "victim"))
		assert(os.IsNotExist(err), "delete did not act on the opened root")
		content, err = os.ReadFile(sentinel)
		must(err)
		assert(string(content) == "outside sentinel", "outside file changed after root replacement")
	}
	for key, value := range map[string]any{"junctionReadRejected": true, "junctionTruncateRejected": true, "nestedDeletion": true, "parentEscapeRejected": true, "junctionEscapeRejected": true, "junctionLeafRemoved": true, "concurrentReplacements": swaps.Load(), "rootRename": renameResult} {
		result[key] = value
	}
	must(json.NewEncoder(os.Stdout).Encode(result))
}
