package skill

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"testing"
)

func TestClientSkillDraftKeepsLatestBody(t *testing.T) {
	ctx := t.Context()
	pkg, err := Parse(archive(map[string]string{"SKILL.md": manifest, "notes.txt": "keep"}))
	if err != nil {
		t.Fatal(err)
	}
	store := memoryStorage{"published": pkg.Bytes}
	svc := NewService(nil, store)
	live := resource.Object{"id": "owned", "package_s3_key": "published", "package_sha256": pkg.SHA, "package_size_bytes": float64(len(pkg.Bytes))}
	in := resource.Object{"name": pkg.Name, "content": "B"}
	if err = svc.validate(ctx, nil, in, live); err != nil {
		t.Fatal(err)
	}
	draft := resource.Object{}
	svc.CRUD.Def.PackDraft(in, draft)
	if err = svc.CRUD.Def.UnpackDraft(ctx, draft); err != nil {
		t.Fatal(err)
	}
	draft["description"] = "只改描述"
	if err = svc.validate(ctx, nil, draft, live); err != nil {
		t.Fatal(err)
	}
	next := resource.Object{}
	svc.CRUD.Def.PackDraft(draft, next)
	edit := resource.Object{}
	if err = svc.CRUD.Def.EditDraft(ctx, next, edit); err != nil {
		t.Fatal(err)
	}
	if edit["content"] != "B" || len(edit) != 1 {
		t.Fatal(edit)
	}
	original, err := svc.read(ctx, live)
	if err != nil || original.Content != pkg.Content {
		t.Fatal("正式包被待审改动替换", err)
	}
}
