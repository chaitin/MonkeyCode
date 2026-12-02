//go:build linux

package vmnet

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func recoveryFixture(t *testing.T) (*Manager, string) {
	t.Helper()
	if os.Getenv("MONKEYAI_NET_TEST") != "1" {
		t.Skip("需显式启用 Linux 网络验收")
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		t.Fatal(err)
	}
	return networkFixture(t), hex.EncodeToString(raw[:])
}
func TestPrepareAfterInterruption(t *testing.T) {
	for _, point := range []string{"unshare --net", "nft -f", "ip link add", "ip link set dev", "ip addr add", "ip -n", "ip route add", "sysctl -q", "ip -j link show"} {
		t.Run(point, func(t *testing.T) {
			m, id := recoveryFixture(t)
			cut := errors.New("模拟 Engine 中断")
			m.run = func(ctx context.Context, name string, args []string, input string) ([]byte, error) {
				if strings.Contains(name+" "+strings.Join(args, " "), point) {
					return nil, cut
				}
				return command(ctx, name, args, input)
			}
			if _, err := m.Prepare(t.Context(), id); !errors.Is(err, cut) {
				t.Fatal(err)
			}
			next, err := New(m.config)
			if err != nil {
				t.Fatal(err)
			}
			lease, err := next.Prepare(t.Context(), id)
			if err != nil {
				t.Fatal(err)
			}
			if err := next.Remove(t.Context(), id, lease); err != nil {
				t.Fatal(err)
			}
		})
	}
}
func TestCleanupInterruptedAgain(t *testing.T) {
	m, id := recoveryFixture(t)
	ctx := t.Context()
	lease, err := m.Prepare(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	cut := errors.New("模拟回收中断")
	m.run = func(ctx context.Context, name string, args []string, input string) ([]byte, error) {
		if name == "nft" && args[0] == "delete" {
			return nil, cut
		}
		return command(ctx, name, args, input)
	}
	if err := m.Remove(ctx, id, lease); !errors.Is(err, cut) {
		t.Fatal(err)
	}
	m.run = command
	if err := m.Remove(ctx, id, lease); err != nil {
		t.Fatal(err)
	}
	if present, err := m.HasAllocation(id); err != nil || present {
		t.Fatal(present, err)
	}
}
func TestRecoveryRefusesForeignOrBusy(t *testing.T) {
	m, id := recoveryFixture(t)
	ctx := t.Context()
	lease, err := m.Prepare(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	ns := filepath.Base(lease.Namespace)
	all, err := m.load()
	if err != nil {
		t.Fatal(err)
	}
	r := all[id]
	r.Ready = false
	all[id] = r
	if err = m.save(all); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, "ip", "netns", "exec", ns, "sh", "-c", "echo ready; exec cat")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var mark [6]byte
	if _, err = io.ReadFull(out, mark[:]); err != nil {
		t.Fatal(err)
	}
	_, err = m.Prepare(ctx, id)
	stdin.Close()
	if e := cmd.Wait(); e != nil {
		t.Fatal(e)
	}
	if err == nil {
		t.Fatal("接管了正在使用的网络")
	}
	host := "mfh" + id[:10]
	if _, err = command(ctx, "ip", []string{"link", "set", host, "alias", "foreign"}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err = m.Prepare(ctx, id); err == nil {
		t.Fatal("接管了外部接口")
	}
	if _, err = command(ctx, "ip", []string{"link", "set", host, "alias", "monkeyai:" + id}, ""); err != nil {
		t.Fatal(err)
	}
	if err = m.Remove(ctx, id, lease); err != nil {
		t.Fatal(err)
	}
}
func TestPendingForeignFirewall(t *testing.T) {
	m, id := recoveryFixture(t)
	ctx := t.Context()
	table := "mafc_" + id[:16]
	input := "create table inet " + table + " { comment \"foreign\"; }"
	if _, err := command(ctx, "nft", []string{"-f", "-"}, input); err != nil {
		t.Fatal(err)
	}
	defer command(ctx, "nft", []string{"delete", "table", "inet", table}, "")
	if _, err := m.Prepare(ctx, id); err == nil {
		t.Fatal("覆盖了宿主现有防火墙表")
	}
	if err := m.RemovePending(ctx, id); err == nil {
		t.Fatal("删除了未知防火墙表")
	}
	present, err := m.HasAllocation(id)
	if err != nil || !present {
		t.Fatal(present, err)
	}
}

func TestLegacyNamespaceRequiresEvidence(t *testing.T) {
	m, id := recoveryFixture(t)
	ctx := t.Context()
	lease, err := m.Prepare(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	ns := filepath.Base(lease.Namespace)
	if _, err := command(ctx, "ip", []string{"-n", ns, "link", "set", "dev", "lo", "alias", ""}, ""); err != nil {
		t.Fatal(err)
	}
	// 旧版仅给宿主的 veth 打标；通过内核的对端关系确认命名空间。
	if err := m.Remove(ctx, id, lease); err != nil {
		t.Fatal(err)
	}
	if _, err := command(ctx, "ip", []string{"netns", "add", ns}, ""); err != nil {
		t.Fatal(err)
	}
	defer command(ctx, "ip", []string{"netns", "delete", ns}, "")
	if _, err := m.Prepare(ctx, id); err == nil {
		t.Fatal("复用了同名外部命名空间")
	}
	if err := m.RemovePending(ctx, id); err == nil {
		t.Fatal("删除了仅名称相同的命名空间")
	}
}
