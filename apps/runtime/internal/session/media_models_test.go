// [INPUT]: 依赖真实会话创建入口、隔离引擎替身与账号模型偏好。
// [OUTPUT]: 验证新会话继承、显式覆盖与失效回退；只有有效显式选择更新偏好，创建失败及既有会话保持隔离。
// [POS]: 媒体模型跨会话记忆的回归，不调用媒体生成服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type mediaCreationCatalog struct{ creationCatalog }

func TestScheduledMediaChoicesDoNotChangeDefaults(t *testing.T) {
	m, gate := operationCreationManager(t)
	m.deps.Models = models.NewRegistry(m.deps.Local, mediaCreationCatalog{})
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for kind, id := range map[string]string{"image": "image-first", "video": "video-last"} {
		if err := m.deps.Local.SetDefaultMediaModel(kind, id); err != nil {
			t.Fatal(err)
		}
	}
	config, err := m.ResolveScheduledConfig("fixture", "default")
	if err != nil {
		t.Fatal(err)
	}
	result, err := m.NewScheduledSession(t.Context(), t.TempDir(), "", "", "", "image-last", "", config, func(string) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	info, err := m.deps.Store.Get(result["sessionId"].(string))
	if err != nil || info == nil || info.MediaImageModelID != "image-last" || info.MediaVideoModelID != "video-last" {
		t.Fatalf("执行会话未采用任务选项和视频默认值: %+v %v", info, err)
	}
	if m.deps.Local.DefaultMediaModel("image") != "image-first" {
		t.Fatal("后台运行改写了账号的默认生图模型")
	}
}

func (c mediaCreationCatalog) Models() []models.AgentModel {
	return append(c.creationCatalog.Models(),
		models.AgentModel{ID: "image-first", Kind: "image"}, models.AgentModel{ID: "image-last", Kind: "image"},
		models.AgentModel{ID: "video-first", Kind: "video"}, models.AgentModel{ID: "video-last", Kind: "video"})
}

func TestNewSessionRemembersMediaModels(t *testing.T) {
	for _, tc := range []struct {
		name, rememberedImage, rememberedVideo string
		media                                  map[string]any
		image, video                           string
		fail                                   bool
	}{
		{name: "first available", image: "image-first", video: "video-first"},
		{name: "inherit", rememberedImage: "image-last", rememberedVideo: "video-last", image: "image-last", video: "video-last"},
		{name: "explicit image", rememberedImage: "image-last", rememberedVideo: "video-last", media: map[string]any{"image": "image-first"}, image: "image-first", video: "video-last"},
		{name: "explicit video", rememberedImage: "image-last", rememberedVideo: "video-last", media: map[string]any{"video": "video-first"}, image: "image-last", video: "video-first"},
		{name: "removed and wrong kind", rememberedImage: "removed", rememberedVideo: "image-last", image: "image-first", video: "video-first"},
		{name: "explicit removed and wrong kind", rememberedImage: "image-last", rememberedVideo: "video-last", media: map[string]any{"image": "removed", "video": "image-last"}, image: "image-first", video: "video-first"},
		{name: "failed creation", rememberedImage: "image-last", rememberedVideo: "video-last", media: map[string]any{"image": "image-first", "video": "video-first"}, fail: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, gate := operationCreationManager(t)
			m.deps.Models = models.NewRegistry(m.deps.Local, mediaCreationCatalog{})
			for kind, id := range map[string]string{"image": tc.rememberedImage, "video": tc.rememberedVideo} {
				if err := m.deps.Local.SetDefaultMediaModel(kind, id); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := m.deps.Store.Create(&store.SessionInfo{ID: "old", Cwd: t.TempDir(), Mode: "auto", Status: "idle", CreatedAt: "2026-11-17T00:00:00Z", UpdatedAt: "2026-11-17T00:00:00Z", MediaImageModelID: "old-image", MediaVideoModelID: "old-video"}); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(gate, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			failure := errors.New("creation failed")
			if tc.fail {
				m.deps.EnsureEngine = func(context.Context) error { return failure }
			}
			result, err := m.NewSessionForOperation(context.Background(), t.TempDir(), map[string]any{"model": "fixture", "mediaModels": tc.media}, nil, func(string) error { return nil })
			remembered := store.NewLocalConfig(m.deps.ProfileDir, nil, true)
			if tc.fail {
				if !errors.Is(err, failure) || remembered.DefaultMediaModel("image") != tc.rememberedImage || remembered.DefaultMediaModel("video") != tc.rememberedVideo {
					t.Fatalf("failed creation changed defaults: result=%v err=%v", result, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			meta := result["_meta"].(map[string]any)
			if meta["mediaImageModelId"] != tc.image || meta["mediaVideoModelId"] != tc.video {
				t.Fatalf("wrong creation receipt: %v", meta)
			}
			wantImage, wantVideo := tc.rememberedImage, tc.rememberedVideo
			if chosen, _ := tc.media["image"].(string); chosen != "" && chosen == tc.image {
				wantImage = chosen
			}
			if chosen, _ := tc.media["video"].(string); chosen != "" && chosen == tc.video {
				wantVideo = chosen
			}
			if remembered.DefaultMediaModel("image") != wantImage || remembered.DefaultMediaModel("video") != wantVideo {
				t.Fatal("creation must only remember valid explicit choices")
			}
			if err := m.deps.Local.SetDefaultMediaModel("image", "later-choice"); err != nil {
				t.Fatal(err)
			}
			reopened, err := store.NewStore(m.deps.ProfileDir, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(reopened.FlushAll)
			created, err := reopened.Get(result["sessionId"].(string))
			if err != nil || created.MediaImageModelID != tc.image || created.MediaVideoModelID != tc.video {
				t.Fatalf("new session did not retain its snapshot: %+v %v", created, err)
			}
			old, err := reopened.Get("old")
			if err != nil || old.MediaImageModelID != "old-image" || old.MediaVideoModelID != "old-video" {
				t.Fatalf("defaults changed an existing session: %+v %v", old, err)
			}
		})
	}
}
