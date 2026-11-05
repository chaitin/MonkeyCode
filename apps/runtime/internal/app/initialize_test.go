// [INPUT]: 真实本机及远程 ACP 连接和 App 测试夹具。
// [OUTPUT]: 验证两种连接均声明头像保存版本，ZIP 头像能力仅向本机声明。
// [POS]: runtime 能力握手回归；旧客户端可忽略新增字段。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
)

func TestInitializeAdvertisesExpertAvatarForLocalAndRemote(t *testing.T) {
	for _, remote := range []bool{false, true} {
		a, auth, _ := remoteAppFixture(t, access.SessionRead, access.ResourcesManage)
		wire := newRemoteTestTransport()
		if remote {
			conn, err := a.ConnectRemote(context.Background(), wire, auth)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(conn.Close)
		} else {
			conn := a.Connect(context.Background(), wire, true)
			t.Cleanup(conn.Close)
		}
		reply := wire.call(t, "initialize", map[string]any{"protocolVersion": 1})
		var response struct {
			Agent struct {
				Meta struct {
					Support struct {
						ExpertAvatar       int `json:"expertAvatar"`
						ExpertImportAvatar int `json:"expertImportAvatar"`
					} `json:"resourceSupport"`
				} `json:"_meta"`
			} `json:"agentCapabilities"`
		}
		if reply.Error != nil || json.Unmarshal(reply.Result, &response) != nil || response.Agent.Meta.Support.ExpertAvatar != 1 {
			t.Fatalf("remote=%v: %s %v", remote, reply.Result, reply.Error)
		}
		wantImport := 1
		if remote {
			wantImport = 0
		}
		if response.Agent.Meta.Support.ExpertImportAvatar != wantImport {
			t.Fatalf("remote=%v: import capability=%d", remote, response.Agent.Meta.Support.ExpertImportAvatar)
		}
	}
}
