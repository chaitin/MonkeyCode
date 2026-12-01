package firecracker

import (
	"slices"
	"strings"
	"testing"
)

func TestDeviceMountIsPerJail(t *testing.T) {
	h := systemFixture(t)
	for _, self := range []bool{true, false} {
		id := strings.Repeat("a", 64)
		args := h.launchCommand(Launch{ID: id, SelfTest: self}, NetworkLease{})
		want := "--property=TemporaryFileSystem=" + h.jail(id) + "/dev:rw,dev,nosuid,noexec,size=1M,nr_inodes=32,mode=0700"
		if !slices.Contains(args, want) {
			t.Fatal(args)
		}
	}
}
