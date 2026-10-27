// [INPUT]: 依赖账号目录、权限模式、额外目录列表与 atomicfile 的原子替换。
// [OUTPUT]: 提供 MaterializeSettings 和 EngineDir，生成引擎启动配置并定位引擎数据目录。
// [POS]: engine 的启动配置文件边界；OhMyAgent 适配器在创建和启动时调用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"encoding/json"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/atomicfile"
)

// MaterializeSettings 写 <engineDir>/settings.json（只有权限模式和额外目录）。模型不写进来：每个会话内联传 model_config。
func MaterializeSettings(profileDir, permissionMode string, additionalDirectories []string) error {
	engineDir := filepath.Join(profileDir, "runtime", "ohmyagent")
	settings := map[string]any{"permission_mode": permissionMode}
	if len(additionalDirectories) > 0 {
		settings["additional_directories"] = additionalDirectories
	}
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return atomicfile.Write(filepath.Join(engineDir, "settings.json"), data)
}

// EngineDir 是引擎数据目录。
func EngineDir(profileDir string) string { return filepath.Join(profileDir, "runtime", "ohmyagent") }
