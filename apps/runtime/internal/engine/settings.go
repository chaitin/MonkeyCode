package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// MaterializeSettings 写 <engineDir>/settings.json（只有权限模式和额外目录）。模型不写进来：每个会话内联传 model_config。
func MaterializeSettings(profileDir, permissionMode string, additionalDirectories []string) error {
	engineDir := filepath.Join(profileDir, "runtime", "ohmyagent")
	if err := os.MkdirAll(engineDir, 0o700); err != nil {
		return err
	}
	settings := map[string]any{"permission_mode": permissionMode}
	if len(additionalDirectories) > 0 {
		settings["additional_directories"] = additionalDirectories
	}
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(engineDir, "settings.json"), data, 0o600)
}

// EngineDir 是引擎数据目录。
func EngineDir(profileDir string) string { return filepath.Join(profileDir, "runtime", "ohmyagent") }
