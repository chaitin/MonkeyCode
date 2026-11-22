//go:build !bundled

// [INPUT]: 普通构建不依赖内嵌引擎及设计文件。
// [OUTPUT]: 提供空的内嵌资源，Current 返回 ErrMissing。
// [POS]: Desktop 与源码测试保留原引擎供给方式。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package bundledengine

import "embed"

var designFiles embed.FS

var metadata, compressedEngine, licenses []byte
