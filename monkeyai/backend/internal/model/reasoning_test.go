package model

import (
	"reflect"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model/sqlc"
)

func TestReadModelReasoningDefaults(t *testing.T) {
	defaults := &ReasoningConfig{[]string{"minimal", "low", "medium", "high", "xhigh", "max"}, "medium"}
	for _, tc := range []struct {
		name, kind, config string
		enabled            bool
		depth              *ReasoningConfig
	}{
		{"旧文本模型", "text", "{}", true, defaults},
		{"显式关闭", "text", `{"supports_reasoning":false}`, false, nil},
		{"显式开启", "text", `{"supports_reasoning":true}`, true, defaults},
		{"保留自定义档位", "text", `{"reasoning":{"supported_efforts":["low"],"default_effort":"low"}}`, true, &ReasoningConfig{[]string{"low"}, "low"}},
		{"生图", "image", "{}", false, nil}, {"视频", "video", "{}", false, nil}, {"向量", "embedding", "{}", false, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, err := readModel(sqlc.Model{Kind: tc.kind, AdvancedConfig: []byte(tc.config)}, nil)
			if err != nil || m.AdvancedConfig.SupportsReasoning != tc.enabled || !reflect.DeepEqual(m.AdvancedConfig.Reasoning, tc.depth) {
				t.Fatalf("读取结果：%+v，错误：%v", m.AdvancedConfig, err)
			}
		})
	}
}

func TestReasoningDepthLifecycle(t *testing.T) {
	repo := &repositoryStub{}
	s := NewService(repo)
	in := validInput()
	in.AdvancedConfig.SupportsReasoning = true
	m, err := s.Create(t.Context(), "admin", in)
	if err != nil {
		t.Fatal(err)
	}
	want := &ReasoningConfig{[]string{"minimal", "low", "medium", "high", "xhigh", "max"}, "medium"}
	if !reflect.DeepEqual(m.AdvancedConfig.Reasoning, want) {
		t.Fatal(m.AdvancedConfig)
	}
	onlyOff := &ReasoningConfig{[]string{}, "none"}
	in.AdvancedConfig.Reasoning = onlyOff
	m, err = s.Update(t.Context(), m.ID, "admin", in)
	if err != nil {
		t.Fatal(err)
	}
	repo.models[0] = m
	in.AdvancedConfig.Reasoning = nil
	m, err = s.Update(t.Context(), m.ID, "admin", in)
	if err != nil || !reflect.DeepEqual(m.AdvancedConfig.Reasoning, onlyOff) {
		t.Fatal(m, err)
	}
	catalog, err := s.AgentModels(t.Context(), "user")
	if err != nil || len(catalog) != 1 || !reflect.DeepEqual(catalog[0].Reasoning, onlyOff) {
		t.Fatal(catalog, err)
	}
	in.AdvancedConfig.SupportsReasoning = false
	m, err = s.Update(t.Context(), m.ID, "admin", in)
	if err != nil || m.AdvancedConfig.Reasoning != nil {
		t.Fatal(m, err)
	}
}

func TestInvalidReasoningDepth(t *testing.T) {
	for _, r := range []ReasoningConfig{{nil, "none"}, {[]string{"none"}, "none"}, {[]string{"auto"}, "auto"}, {[]string{"low", "low"}, "low"}, {[]string{"low"}, "high"}, {[]string{}, ""}} {
		in := validInput()
		in.AdvancedConfig.SupportsReasoning = true
		in.AdvancedConfig.Reasoning = &r
		if _, err := modelFromInput(in); err == nil {
			t.Fatal(r)
		}
	}
	in := validInput()
	in.AdvancedConfig.Reasoning = &ReasoningConfig{[]string{}, "none"}
	if _, err := modelFromInput(in); err == nil {
		t.Fatal("关闭推理时不应接受档位配置")
	}
}
