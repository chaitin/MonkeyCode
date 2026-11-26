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
