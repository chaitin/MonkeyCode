module github.com/chaitin/MonkeyAI/browser-native-host

go 1.24.0

// 与 apps/runtime/go.mod 保持同一版本（scripts/toolchains.test.mjs 核对）
toolchain go1.26.11

require (
	github.com/Microsoft/go-winio v0.6.2
	golang.org/x/sys v0.35.0
)
