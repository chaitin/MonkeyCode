module github.com/chaitin/MonkeyAI/runtime

go 1.26.0

// 固定编译器版本：本机与 CI 都用它出包（scripts/toolchains.mjs 读这一行，GOTOOLCHAIN 让引擎子模块也跟着用）
toolchain go1.26.11

require (
	github.com/coder/websocket v1.8.15
	github.com/google/uuid v1.6.0
)

require gopkg.in/yaml.v3 v3.0.1

require (
	github.com/creack/pty v1.1.24
	github.com/dop251/goja v0.0.0-20261016120441-313b6b662e53
	github.com/hashicorp/yamux v0.1.2
	golang.org/x/image v0.47.0
	golang.org/x/sys v0.49.0
	modernc.org/sqlite v1.46.2
)

require (
	github.com/dlclark/regexp2/v2 v2.8.1 // indirect
	github.com/dustin/go-humanize v1.0.1 // indirect
	github.com/go-sourcemap/sourcemap v2.1.3+incompatible // indirect
	github.com/google/pprof v0.0.0-20250317173921-a4b03ec1a45e // indirect
	github.com/mattn/go-isatty v0.0.20 // indirect
	github.com/ncruces/go-strftime v1.0.0 // indirect
	github.com/remyoudompheng/bigfft v0.0.0-20230129092748-24d4a6f8daec // indirect
	golang.org/x/text v0.43.0 // indirect
	modernc.org/libc v1.70.0 // indirect
	modernc.org/mathutil v1.7.1 // indirect
	modernc.org/memory v1.11.0 // indirect
)
