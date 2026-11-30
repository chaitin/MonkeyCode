package model

import (
	"errors"
	"slices"
)

type ReasoningConfig struct {
	SupportedEfforts []string `json:"supported_efforts"`
	DefaultEffort    string   `json:"default_effort"`
}

func (c *AdvancedConfig) normalizeReasoning() error {
	if !c.SupportsReasoning {
		if c.Reasoning != nil {
			return errors.New("未启用推理能力，不能配置思考深度")
		}
		return nil
	}
	levels := []string{"minimal", "low", "medium", "high", "xhigh", "max"}
	if c.Reasoning == nil {
		c.Reasoning = &ReasoningConfig{SupportedEfforts: levels, DefaultEffort: "medium"}
		return nil
	}
	r := c.Reasoning
	if r.SupportedEfforts == nil {
		return errors.New("supported_efforts 必须为数组")
	}
	for i, level := range r.SupportedEfforts {
		if !slices.Contains(levels, level) || slices.Contains(r.SupportedEfforts[:i], level) {
			return errors.New("支持的思考深度无效或重复")
		}
	}
	if r.DefaultEffort != "none" && !slices.Contains(r.SupportedEfforts, r.DefaultEffort) {
		return errors.New("默认思考深度必须为关闭或已支持的档位")
	}
	return nil
}

func (c *AdvancedConfig) preserveReasoning(existing AdvancedConfig) {
	if c.SupportsReasoning && c.Reasoning == nil {
		c.Reasoning = existing.Reasoning
	}
}
