package model

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

type EmbeddingResult struct {
	Vector       []float64 `json:"vector"`
	PromptTokens int       `json:"prompt_tokens"`
	TotalTokens  int       `json:"total_tokens"`
}

func (s *Service) EmbedText(ctx context.Context, modelID, input string) (EmbeddingResult, error) {
	item, err := s.repository.Get(ctx, modelID)
	if err != nil {
		return EmbeddingResult{}, err
	}
	return s.EmbedConfiguredText(ctx, item, input)
}

// EmbedConfiguredText reuses the configured network policy without resolving a general model.
func (s *Service) EmbedConfiguredText(ctx context.Context, item Model, input string) (result EmbeddingResult, resultErr error) {
	defer func() {
		if resultErr != nil {
			resultErr = fmt.Errorf("向量模型（%s）调用失败：%w", item.ModelID, resultErr)
		}
	}()
	if !item.Enabled {
		return EmbeddingResult{}, errors.New("向量模型已禁用")
	}
	if item.Kind != KindEmbedding {
		return EmbeddingResult{}, errors.New("所选模型不是向量模型")
	}
	input = strings.TrimSpace(input)
	if input == "" {
		return EmbeddingResult{}, errors.New("向量输入不能为空")
	}
	payload, err := s.requestEmbedding(ctx, item, input, 30*time.Second)
	if err != nil {
		return EmbeddingResult{}, err
	}
	return EmbeddingResult{
		Vector:       append([]float64(nil), payload.Data[0].Embedding...),
		PromptTokens: payload.Usage.PromptTokens,
		TotalTokens:  payload.Usage.TotalTokens,
	}, nil
}

// ProbeConfiguredEmbedding detects the actual vector dimension before saving KB configuration.
func (s *Service) ProbeConfiguredEmbedding(ctx context.Context, item Model) (int, error) {
	if err := s.validateProxy(ctx, item.ProxyID); err != nil {
		return 0, err
	}
	return s.resolveEmbeddingDimension(ctx, item)
}

// ValidateConfiguredProxy validates a server-managed configuration's network proxy.
func (s *Service) ValidateConfiguredProxy(ctx context.Context, id string) error {
	return s.validateProxy(ctx, id)
}
