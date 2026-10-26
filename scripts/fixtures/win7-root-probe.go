// [INPUT]: 依赖目标系统的 Root、资源目录遍历、目录联接与重命名语义。
// [OUTPUT]: 验证专家资源读写与摘要、访问和删除边界、并发替换并输出 JSON。
// [POS]: Win7 文件边界探针；所有写入仅在自建临时夹具内。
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

func main() {
	allowModern := flag.Bool("allow-modern", false, "validate the fixture on another OS; does not certify Windows 7")
	flag.Parse()
	version := runtime.GOOS
	if runtime.GOOS == "windows" {
		output, err := exec.Command("cmd.exe", "/d", "/c", "ver").CombinedOutput()
		must(err)
		version = strings.TrimSpace(string(output))
	}
	isWin7 := runtime.GOOS == "windows" && runtime.GOARCH == "amd64" && strings.Contains(version, "6.1.7601")
	assert(isWin7 || *allowModern, "Run on Win7 SP1 x64, or use --allow-modern only to check the fixture")
	base, err := os.MkdirTemp("", "monkeyai-root-probe-")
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
	result := map[string]any{"ok": true, "win7": isWin7, "os": version, "arch": runtime.GOARCH, "go": runtime.Version(), "resourceDigest": true, "rootStat": true, "junctionReadRejected": true, "junctionTruncateRejected": true, "nestedDeletion": true, "parentEscapeRejected": true, "junctionEscapeRejected": true, "junctionLeafRemoved": true, "concurrentReplacements": swaps.Load(), "rootRename": renameResult}
	must(json.NewEncoder(os.Stdout).Encode(result))
}
