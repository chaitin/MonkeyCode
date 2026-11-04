//go:build !windows

// [INPUT]: 依赖升级元数据核验、当前 Go 架构与隔离目录中的 shell 替身。
// [OUTPUT]: 验证同架构 bundle-info 可交接，跨架构、错版本和错源码标识必须拒绝。
// [POS]: 升级下载后的第二道核验回归；不下载、不安装、不调用真实提权命令。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/distribution"
)

func TestUpgradeProgramMatchesRunningArchitecture(t *testing.T) {
	candidate := distribution.Candidate{Version: "26.1104.1", RuntimeRevision: "runtime", EngineRevision: "engine"}
	for _, change := range []string{"valid", "architecture", "version", "runtime", "engine", "os"} {
		t.Run(change, func(t *testing.T) {
			info := bundledengine.Info{Version: candidate.Version, RuntimeRevision: candidate.RuntimeRevision, EngineRevision: candidate.EngineRevision, OS: "linux", Arch: runtime.GOARCH}
			switch change {
			case "architecture":
				info.Arch = "amd64"
				if runtime.GOARCH == "amd64" {
					info.Arch = "arm64"
				}
			case "version":
				info.Version = "26.1104.2"
			case "runtime":
				info.RuntimeRevision = "other"
			case "engine":
				info.EngineRevision = "other"
			case "os":
				info.OS = "darwin"
			}
			data, err := json.Marshal(info)
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "installer")
			if err := os.WriteFile(path, []byte("#!/bin/sh\n[ \"$1\" = bundle-info ] || exit 1\nprintf '%s' '"+string(data)+"'\n"), 0700); err != nil {
				t.Fatal(err)
			}
			err = verifyUpgradeProgram(context.Background(), path, candidate)
			if change == "valid" && err != nil {
				t.Fatal(err)
			}
			if change != "valid" && !errors.Is(err, distribution.ErrInvalid) {
				t.Fatal("accepted mismatched metadata", err)
			}
		})
	}
}
