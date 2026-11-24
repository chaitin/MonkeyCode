//go:build bundled

// [INPUT]: 依赖 package-runtime 生成的目标引擎、配对清单、许可及同架构设计资源。
// [OUTPUT]: 将完整安装资源嵌入同一个 runtime 可执行文件。
// [POS]: 只用于独立发行构建，不改变 Desktop 的资源打包。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package bundledengine

import "embed"

//go:embed payload/manifest.json
var metadata []byte

//go:embed payload/ohmyagent.gz
var compressedEngine []byte

//go:embed payload/LICENSES.txt
var licenses []byte

//go:embed payload/design-files.json payload/design/*.gz
var designFiles embed.FS
