// [INPUT]: 用户选择的一个或多个会话目录，以及 store 的离线检查点恢复入口。
// [OUTPUT]: 提供旧客户端可运行的通用会话恢复命令，每个目录单独报告结果。
// [POS]: 支持工具只选择目录和显示结果，校验与写入由运行时存储层承担。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func recoverDir(dir string) error {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	sessions := filepath.Dir(abs)
	runtimeDir := filepath.Dir(sessions)
	if !strings.EqualFold(filepath.Base(sessions), "sessions") || !strings.EqualFold(filepath.Base(runtimeDir), "runtime") {
		return fmt.Errorf("请选择 runtime/sessions 里面以会话编号命名的文件夹")
	}
	if _, err := os.Stat(filepath.Join(abs, "meta.json")); err != nil {
		return err
	}
	recovered, err := store.RecoverCheckpointOffline(filepath.Dir(runtimeDir), filepath.Base(abs))
	if err != nil {
		return err
	}
	if recovered {
		fmt.Println("已备份元数据并恢复检查点，可以重新打开 MonkeyAI。")
	} else {
		fmt.Println("这条会话无需此项修复。")
	}
	return nil
}

func main() {
	args := os.Args[1:]
	input := bufio.NewReader(os.Stdin)
	interactive := len(args) == 0 || args[0] != "--apply"
	if !interactive {
		args = args[1:]
	}
	if len(args) == 0 && interactive {
		fmt.Println("请先从系统托盘退出 MonkeyAI。将出问题的会话文件夹拖到此窗口，按回车开始检查和恢复。")
		dir, _ := input.ReadString('\n')
		if dir = strings.Trim(strings.TrimSpace(dir), "\""); dir != "" {
			args = []string{dir}
		}
	}
	failed := len(args) == 0
	if failed {
		fmt.Fprintln(os.Stderr, "需要指定会话目录。命令行用法为 monkeyai-session-recover.exe --apply 会话目录 [会话目录…]")
	}
	for _, dir := range args {
		fmt.Println("检查会话", filepath.Base(dir))
		if err := recoverDir(dir); err != nil {
			fmt.Fprintln(os.Stderr, "恢复未完成。", err)
			failed = true
		}
	}
	if interactive {
		fmt.Print("按回车关闭窗口。")
		_, _ = input.ReadString('\n')
	}
	if failed {
		os.Exit(1)
	}
}
