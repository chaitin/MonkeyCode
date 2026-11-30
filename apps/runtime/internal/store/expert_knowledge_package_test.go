// [INPUT]: 使用专家包与知识库依赖的测试数据。
// [OUTPUT]: 验证导入预览保留知识库依赖，并拒绝重复引用和空值。
// [POS]: 专家包知识库依赖的存储回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"slices"
	"strings"
	"testing"
)

func TestExpertPackageKnowledgeDependencies(t *testing.T) {
	for _, tc := range []struct {
		refs  string
		valid bool
	}{{`["office"]`, true}, {`["office","office"]`, false}, {`null`, false}} {
		f := expertTestFiles("agent/expert.md", false)
		f[0].content = strings.Replace(f[0].content, `"connectors":`, `"knowledge_bases":`+tc.refs+`,"connectors":`, 1)
		pkg, err := ReadExpertPackage(importZipPath(t, importZip(t, f)))
		if (err == nil) != tc.valid {
			t.Fatal(tc, err)
		}
		if err == nil && !slices.Equal(pkg.Preview().KnowledgeBases, []string{"office"}) {
			t.Fatal(pkg.Preview())
		}
	}
}
