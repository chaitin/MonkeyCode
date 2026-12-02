package kb

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type knowledgeModelInput struct {
	ActorID         string `json:"-"`
	Kind            string `json:"kind"`
	ModelID         string `json:"model_id"`
	BaseURL         string `json:"base_url"`
	APIKey          string `json:"api_key"`
	Protocol        string `json:"protocol"`
	ProxyID         string `json:"proxy_id"`
	MaxOutputTokens int64  `json:"max_output_tokens"`
	Concurrency     *int   `json:"concurrency,omitempty"`
	Enabled         *bool  `json:"enabled"`
}

func knowledgeModel(raw []byte) (model.Model, resource.Object, error) {
	var m model.Model
	var object resource.Object
	if err := json.Unmarshal(raw, &m); err != nil {
		return m, nil, err
	}
	if err := json.Unmarshal(raw, &object); err != nil {
		return m, nil, err
	}
	m.APIKey = object.String("api_key")
	m.DisplayName = m.ModelID
	m.OwnershipType = "system"
	m.Provider = model.ProviderPassthrough
	if object.String("kind") == "vision" {
		m.Kind = model.KindText
		m.AdvancedConfig.SupportsVision = true
	}
	return m, object, nil
}

func publicKnowledgeModel(object resource.Object) resource.Object {
	if object.String("kind") == "vision" {
		config, _ := object["advanced_config"].(map[string]any)
		if config == nil {
			config = map[string]any{}
			object["advanced_config"] = config
		}
		if _, ok := config["concurrency"]; !ok {
			config["concurrency"] = 1
		}
	}
	object["api_key_configured"] = object.String("api_key") != ""
	delete(object, "api_key")
	return object
}

// ConfiguredModel is server-internal: its secret must never be serialized to a client.
func (s *Service) ConfiguredModel(ctx context.Context, kind string) (model.Model, error) {
	raw, err := sqlc.New(s.store.Pool).GetKnowledgeModel(ctx, kind)
	if errors.Is(err, pgx.ErrNoRows) {
		if kind == "vision" {
			return model.Model{}, resource.Invalid("知识库视觉模型未配置")
		}
		return model.Model{}, resource.Invalid("知识库向量模型未配置")
	}
	if err != nil {
		return model.Model{}, err
	}
	m, _, err := knowledgeModel(raw)
	if err != nil {
		return m, err
	}
	if !m.Enabled {
		if kind == "vision" {
			return m, resource.Invalid("知识库视觉模型已停用")
		}
		return m, resource.Invalid("知识库向量模型已停用")
	}
	return m, nil
}

func (s *Service) registerModelConfig(r chi.Router) {
	r.Get("/kb-models", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		rows, err := sqlc.New(s.store.Pool).ListKnowledgeModels(r.Context())
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		items := []resource.Object{}
		for _, raw := range rows {
			_, obj, err := knowledgeModel(raw)
			if err != nil {
				resource.Fail(r.Context(), w, err)
				return
			}
			items = append(items, publicKnowledgeModel(obj))
		}
		resource.JSON(r.Context(), w, 200, resource.Object{"items": items})
	})
	r.Put("/kb-models/{kind}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		var input knowledgeModelInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		input.Kind = chi.URLParam(r, "kind")
		user, _ := identity.UserFromContext(r.Context())
		input.ActorID = user.ID
		out, err := s.saveKnowledgeModel(r.Context(), input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, 200, out)
	})
}

func validateKnowledgeModel(in *knowledgeModelInput) error {
	if in.Enabled == nil {
		return resource.Invalid("enabled 必须为布尔值")
	}
	in.ModelID = strings.TrimSpace(in.ModelID)
	in.BaseURL = strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	if in.Kind != "embedding" && in.Kind != "vision" {
		return resource.Invalid("模型类型必须为 embedding 或 vision")
	}
	base, err := url.Parse(in.BaseURL)
	if err != nil || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || (base.Scheme != "https" && base.Scheme != "http") {
		return resource.Invalid("模型地址无效")
	}
	if in.ModelID == "" || len(in.BaseURL) > 4096 || len(in.ProxyID) > 256 || len(in.ModelID) > 1024 || len(in.APIKey) > 16384 || strings.ContainsAny(in.APIKey, "\r\n") {
		return resource.Invalid("模型名称或密钥无效")
	}
	if in.Kind == "embedding" {
		in.Protocol = string(model.ProtocolEmbedding)
		in.MaxOutputTokens = 0
	} else {
		switch model.Protocol(in.Protocol) {
		case model.ProtocolOpenAIChat, model.ProtocolOpenAIResponses, model.ProtocolAnthropic:
		default:
			return resource.Invalid("视觉模型协议无效")
		}
		if in.Concurrency != nil && (*in.Concurrency < 1 || *in.Concurrency > 10) {
			return resource.Invalid("视觉模型并发数必须为1至10的整数")
		}
		if in.MaxOutputTokens < 1 || in.MaxOutputTokens > 65536 {
			return resource.Invalid("视觉模型输出上限必须为1至65536")
		}
	}
	return nil
}

func (s *Service) saveKnowledgeModel(ctx context.Context, in knowledgeModelInput) (resource.Object, error) {
	if err := validateKnowledgeModel(&in); err != nil {
		return nil, err
	}
	enabled := *in.Enabled
	tx, err := s.store.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	tq := sqlc.New(tx)
	if err = tq.LockKnowledgeModel(ctx, in.Kind); err != nil {
		return nil, err
	}
	raw, err := tq.GetKnowledgeModel(ctx, in.Kind)
	exists := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	var previous model.Model
	concurrency := 1
	if exists {
		var previousObject resource.Object
		previous, previousObject, err = knowledgeModel(raw)
		concurrency = knowledgeVisionConcurrency(previousObject)
		if err != nil {
			return nil, err
		}
	}
	if in.APIKey == "" {
		in.APIKey = previous.APIKey
	}
	if in.APIKey == "" {
		return nil, resource.Invalid("模型密钥不能为空")
	}
	m := model.Model{ID: previous.ID, ModelID: in.ModelID, BaseURL: in.BaseURL, APIKey: in.APIKey, ProxyID: in.ProxyID, Protocol: model.Protocol(in.Protocol), Kind: model.KindEmbedding, Enabled: true}
	if s.modelClient != nil {
		if err := s.modelClient.ValidateConfiguredProxy(ctx, in.ProxyID); err != nil {
			return nil, resource.Invalid(err.Error())
		}
	}
	dimension := 0
	if in.Kind == "embedding" {
		if s.modelClient == nil {
			return nil, resource.Invalid("向量模型探测不可用")
		}
		if !enabled && exists && previous.ModelID == in.ModelID && previous.BaseURL == in.BaseURL && previous.EmbeddingConfig != nil {
			dimension = previous.EmbeddingConfig.Dimension
		} else {
			dimension, err = s.modelClient.ProbeConfiguredEmbedding(ctx, m)
		}
		if err != nil {
			return nil, resource.Invalid("向量维度探测失败: " + err.Error())
		}
	}
	oldDimension := 0
	if previous.EmbeddingConfig != nil {
		oldDimension = previous.EmbeddingConfig.Dimension
	}
	changed := !exists || previous.ModelID != in.ModelID || previous.BaseURL != in.BaseURL || previous.Protocol != m.Protocol || oldDimension != dimension
	id := previous.ID
	if !exists || (changed && in.Kind == "vision") {
		id = resource.ID()
	}
	object := resource.Object{"id": id, "kind": in.Kind, "model_id": in.ModelID, "base_url": in.BaseURL, "api_key": in.APIKey, "protocol": in.Protocol, "proxy_id": in.ProxyID, "enabled": enabled, "embedding_config": resource.Object{}, "advanced_config": resource.Object{}}
	if in.Kind == "embedding" {
		// Used on insert only; the conflict update preserves the existing owner.
		object["owner_user_id"] = in.ActorID
		object["embedding_config"] = resource.Object{"dimension": dimension}
	} else {
		if in.Concurrency != nil {
			concurrency = *in.Concurrency
		}
		object["advanced_config"] = resource.Object{"supports_vision": true, "max_output_tokens": in.MaxOutputTokens, "concurrency": concurrency}
	}
	payload, err := json.Marshal(object)
	if err != nil {
		return nil, err
	}
	var saved []byte
	if in.Kind == "embedding" {
		saved, err = tq.SaveKnowledgeEmbeddingModel(ctx, payload)
	} else {
		saved, err = tq.SaveKnowledgeModel(ctx, payload)
	}
	if err != nil {
		return nil, err
	}
	if in.Kind == "embedding" && (changed || previous.Enabled != enabled) {
		ids, err := tq.ListKnowledgeModelAffectedBases(ctx, id)
		if err != nil {
			return nil, err
		}
		for _, kbID := range ids {
			if _, err = tq.LockKbResource(ctx, kbID); err != nil {
				return nil, err
			}
			if err = tq.CancelKbLearningJobs(ctx, kbID); err != nil {
				return nil, err
			}
			if err = tq.ClearKbVectors(ctx, kbID); err != nil {
				return nil, err
			}
			var dim *int32
			target := ""
			if enabled {
				d := int32(dimension)
				dim = &d
				target = id
			}
			if err = tq.SetKbEmbeddingModel(ctx, sqlc.SetKbEmbeddingModelParams{ID: kbID, EmbeddingModelID: id, EmbeddingDimension: dim}); err != nil {
				return nil, err
			}
			if err = scheduleKbDocumentJobs(ctx, tq, kbID, target, knowledgeDimension(dim), enabled); err != nil {
				return nil, err
			}
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	_, out, err := knowledgeModel(saved)
	if err != nil {
		return nil, err
	}
	return publicKnowledgeModel(out), nil
}
func knowledgeDimension(value *int32) int {
	if value == nil {
		return 0
	}
	return int(*value)
}
