package session

import (
	"context"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type noticeCatalog struct{ creationCatalog }

func (noticeCatalog) Models() []models.AgentModel {
	ds := creationCatalog{}.Models()[0]
	ds.DisplayName = "DeepSeek"
	glm := ds
	glm.ID, glm.Model, glm.DisplayName = "glm", "glm-flash", "GLM 5.3 Flash"
	return []models.AgentModel{ds, glm}
}

func TestConfirmedModelSwitchNotice(t *testing.T) {
	m, _ := resourcesManagerWith(t, &connectorSource{}, noticeCatalog{})
	s := storedSession(t, m, nil)
	set := func(id string) error {
		_, err := m.SetModel(context.Background(), s.stored.ID, id, nil, false, nil, nil)
		return err
	}
	if err := set("glm"); err != nil {
		t.Fatal(err)
	}
	if err := set("glm"); err != nil {
		t.Fatal(err)
	}
	if err := set("missing"); err == nil {
		t.Fatal("不存在的模型不应切换成功")
	}
	if err := set("fixture"); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.NewStore(m.deps.ProfileDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := reopened.Page(s.stored.ID, store.PageOptions{})
	if err != nil {
		t.Fatal(err)
	}
	changes := page.Session.ModelSwitches
	if len(changes) != 2 || changes[0].At <= 0 || changes[0].From != "DeepSeek" || changes[0].To != "GLM 5.3 Flash" || changes[1].From != changes[0].To || changes[1].To != changes[0].From || len(page.Messages) != 0 {
		t.Fatalf("切换记录不正确，或产生了多余的助手回复：%+v, %+v", changes, page.Messages)
	}
}
