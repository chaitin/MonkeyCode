package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// A renamed development/test helper gets a separate per-user endpoint. Native
// Messaging starts the same executable as Desktop, so no environment variable
// or writable endpoint-discovery file is needed.
func bridgeName() string {
	executable, _ := os.Executable()
	base := strings.TrimSuffix(filepath.Base(executable), ".exe")
	suffix := strings.TrimPrefix(base, "monkeyai-browser-host")
	if suffix != base && regexp.MustCompile(`^-(dev|test[-a-z0-9]{1,32})$`).MatchString(suffix) {
		return "monkeyai-browser" + suffix
	}
	return "monkeyai-browser"
}
