// [INPUT]: 依赖真实远程 ACP、会话存储与配置版本校验。
// [OUTPUT]: 验证媒体模型写入、清除、观察端同步、权限和持久恢复；仅成功修改的用途更新账号默认值。
// [POS]: 普通远程会话媒体选择的跨层回归，不调用媒体生成服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type mediaModelsCatalog struct {
	operationCatalog
	offline bool
}

func (c mediaModelsCatalog) Models() []models.AgentModel {
	return append(c.operationCatalog.Models(),
		models.AgentModel{ID: "image-first", Kind: "image"}, models.AgentModel{ID: "image-last", Kind: "image"},
		models.AgentModel{ID: "video-first", Kind: "video"}, models.AgentModel{ID: "video-last", Kind: "video"})
}

func (c mediaModelsCatalog) Key() *identity.GatewayKey {
	if c.offline {
		return nil
	}
	return c.operationCatalog.Key()
}

func TestConfigViewResolvesRememberedMediaModels(t *testing.T) {
	a, _, _ := operationApp(t)
	for _, tc := range []struct {
		image, video, wantImage, wantVideo string
		offline                            bool
	}{
		{"image-last", "video-last", "image-last", "video-last", false},
		{"removed", "image-last", "image-first", "video-first", false},
		{"", "", "image-first", "video-first", false},
		{"image-last", "video-last", "", "", true},
	} {
		a.models = models.NewRegistry(a.local, mediaModelsCatalog{offline: tc.offline})
		for kind, id := range map[string]string{"image": tc.image, "video": tc.video} {
			if err := a.local.SetDefaultMediaModel(kind, id); err != nil {
				t.Fatal(err)
			}
		}
		view := a.configView()["models"].(map[string]any)
		if view["default_model_id"] != "fixture" || view["default_image_model_id"] != tc.wantImage || view["default_video_model_id"] != tc.wantVideo {
			t.Fatalf("incorrect model defaults for %+v: %v", tc, view)
		}
		if a.local.DefaultMediaModel("image") != tc.image || a.local.DefaultMediaModel("video") != tc.video {
			t.Fatal("reading config must not replace remembered choices with fallbacks")
		}
	}
}

func TestRemoteMediaModelsAreVersionedBroadcastAndDurable(t *testing.T) {
	a, auth, _ := operationApp(t)
	const id = "media-model-session"
	if _, err := a.store.Create(&store.SessionInfo{ID: id, Cwd: t.TempDir(), Mode: "auto", Status: "idle", CreatedAt: "2026-10-17T00:00:00Z", UpdatedAt: "2026-10-17T00:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	first, second := newRemoteTestTransport(), newRemoteTestTransport()
	for _, wire := range []*remoteTestTransport{first, second} {
		conn, err := a.ConnectRemote(context.Background(), wire, auth)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(conn.Close)
		// 仅观察存储中的会话，不为媒体偏好测试启动对话引擎。
		a.clients.Watch(id, conn)
	}
	call := func(wire *remoteTestTransport, params map[string]any) jsonrpc.Message {
		t.Helper()
		params["sessionId"] = id
		data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "_monkeyai/session/media-models/set", "params": params})
		wire.in <- data
		return operationReply(t, wire)
	}
	checkError := func(reply jsonrpc.Message, reason string) {
		t.Helper()
		if reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != reason {
			t.Fatalf("want %s: %+v", reason, reply)
		}
	}
	checkError(call(first, map[string]any{"image": "first"}), "configuration_version_required")
	reply := call(first, map[string]any{"image": "image-model", "video": "video-model", "_meta": map[string]any{"expectedRevision": 0}})
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var result struct {
		Image string `json:"mediaImageModelId"`
		Video string `json:"mediaVideoModelId"`
		Meta  struct {
			Revision uint64 `json:"configurationRevision"`
		} `json:"_meta"`
	}
	if json.Unmarshal(reply.Result, &result) != nil || result.Image != "image-model" || result.Video != "video-model" || result.Meta.Revision != 1 {
		t.Fatalf("invalid receipt: %s", reply.Result)
	}
	readChange := func(wire *remoteTestTransport, image string, revision float64) {
		t.Helper()
		frame := interactionFrame(t, wire, "_monkeyai/session/state")
		var change struct {
			State map[string]any `json:"state"`
		}
		if json.Unmarshal(frame.Params, &change) != nil || change.State["mediaImageModelId"] != image || change.State["configurationRevision"] != revision {
			t.Fatalf("missing media projection: %s", frame.Params)
		}
	}
	readChange(second, "image-model", 1)
	interactionFrame(t, second, "_monkeyai/config/changed")
	if a.local.DefaultMediaModel("image") != "image-model" || a.local.DefaultMediaModel("video") != "video-model" {
		t.Fatal("successful selection did not update media defaults")
	}
	checkError(call(second, map[string]any{"image": "stale", "_meta": map[string]any{"expectedRevision": 0}}), "configuration_conflict")
	if a.local.DefaultMediaModel("image") != "image-model" {
		t.Fatal("rejected selection changed the default image model")
	}
	// 模拟另一个会话刚更新视频偏好；本会话只改图片，不能用旧视频覆盖。
	if err := a.local.SetDefaultMediaModel("video", "other-session-video"); err != nil {
		t.Fatal(err)
	}
	cleared := call(first, map[string]any{"image": nil, "_meta": map[string]any{"expectedRevision": 1}})
	if cleared.Error != nil {
		t.Fatal(cleared.Error)
	}
	readChange(second, "", 2)
	defaults := store.NewLocalConfig(a.opts.ProfileDir, nil, true)
	if defaults.DefaultMediaModel("image") != "" || defaults.DefaultMediaModel("video") != "other-session-video" {
		t.Fatal("clearing image did not preserve the latest video preference")
	}
	reopened, err := store.NewStore(a.opts.ProfileDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reopened.FlushAll)
	info, err := reopened.Get(id)
	if err != nil || info.MediaImageModelID != "" || info.MediaVideoModelID != "video-model" || info.ConfigurationRevision != 2 {
		t.Fatalf("media settings not persisted: %+v %v", info, err)
	}
}

func TestReadOnlyRemoteCannotChangeMediaModels(t *testing.T) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	reply := wire.call(t, "_monkeyai/session/media-models/set", map[string]any{"sessionId": "any", "image": nil, "_meta": map[string]any{"expectedRevision": 0}})
	if reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "permission_denied" {
		t.Fatalf("read-only controller admitted: %+v", reply)
	}
}
