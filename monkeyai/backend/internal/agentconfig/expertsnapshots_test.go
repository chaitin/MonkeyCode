package agentconfig

import (
	"fmt"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/expert"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestExpertSnapshotIsolation(t *testing.T) {
	r, member, owner := catalogDatabase(t)
	ctx := t.Context()
	svc := expert.NewService(r.store).CRUD
	rule, skill, conn, book := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	catalogExec(t, r, "INSERT INTO rules(id,ownership_type,owner_user_id,name,content) VALUES($1,'user',$2,'规则','旧内容')", rule, owner)
	catalogExec(t, r, "INSERT INTO skills(id,ownership_type,owner_user_id,name,description,package_file_name,package_s3_key,package_size_bytes,package_sha256) VALUES($1,'user',$2,'技能','','s.zip','v1.zip',1,'v1')", skill, owner)
	catalogExec(t, r, "INSERT INTO connectors(id,ownership_type,owner_user_id,name,url,authorization_mode,authorization_method) VALUES($1,'user',$2,'连接','https://example.com/v1','independent','http_header')", conn, owner)
	catalogExec(t, r, "INSERT INTO connector_credentials(connector_id,user_id,config_revision) VALUES($1,$2,1)", conn, owner)
	catalogExec(t, r, "INSERT INTO knowledge_bases(id,name,ownership_type,owner_user_id,created_by_user_id) VALUES($1,'库','user',$2,$2)", book, owner)
	folder, doc := resource.ID(), resource.ID()
	image := strings.Repeat("a", 64) + ".png"
	catalogExec(t, r, "INSERT INTO knowledge_base_documents(id,kb_id,title,node_type,created_by_user_id) VALUES($1,$2,'目录','folder',$3)", folder, book, owner)
	catalogExec(t, r, "INSERT INTO knowledge_base_documents(id,kb_id,title,parent_id,content,status,created_by_user_id) VALUES($1,$2,'文档',$3,$4,'learned',$5)", doc, book, folder, "![](/api/kb/"+book+"/assets/"+image+")", owner)
	catalogExec(t, r, "INSERT INTO knowledge_base_chunks(kb_id,document_id,chunk_index,content) VALUES($1,$2,0,'已索引内容')", book, doc)
	// 旧专家只改名字也应在同一事务内转换全部引用。
	id := resource.ID()
	catalogExec(t, r, "INSERT INTO experts(id,ownership_type,owner_user_id,created_by_user_id,name,description,prompt) VALUES($1,'user',$2,$2,'专家','','prompt')", id, owner)
	catalogExec(t, r, "INSERT INTO expert_rules(expert_id,rule_id) VALUES($1,$2)", id, rule)
	catalogExec(t, r, "INSERT INTO expert_skills(expert_id,skill_id) VALUES($1,$2)", id, skill)
	catalogExec(t, r, "INSERT INTO expert_connectors(expert_id,connector_id,required,tool_allowlist) VALUES($1,$2,false,'{lookup}')", id, conn)
	catalogExec(t, r, "INSERT INTO expert_knowledge_bases(expert_id,kb_id) VALUES($1,$2)", id, book)
	e, err := svc.SaveUser(ctx, owner, id, `"1"`, resource.Object{"name": "新名称"})
	if err != nil {
		t.Fatal(err)
	}
	copies := map[string]string{"rule": resource.Strings(e["rule_ids"])[0], "skill": resource.Strings(e["skill_ids"])[0], "connector": e["connectors"].([]resource.Object)[0].String("connector_id"), "kb": resource.Strings(e["knowledge_base_ids"])[0]}
	sources := map[string]string{"rule": rule, "skill": skill, "connector": conn, "kb": book}
	catalogExec(t, r, "UPDATE rules SET content='新内容',deleted_at=now() WHERE id=$1", rule)
	catalogExec(t, r, "UPDATE skills SET package_s3_key='v2.zip',package_sha256='v2',enabled=false WHERE id=$1", skill)
	catalogExec(t, r, "UPDATE connectors SET url='https://example.com/v2',deleted_at=now() WHERE id=$1", conn)
	catalogExec(t, r, "DELETE FROM knowledge_base_chunks WHERE kb_id=$1", book)
	catalogExec(t, r, "DELETE FROM knowledge_base_documents WHERE kb_id=$1", book)
	catalogExec(t, r, "DELETE FROM knowledge_bases WHERE id=$1", book)
	share := resource.ShareInput{Resources: []resource.ShareResource{{Type: "expert", ID: id}}, UserIDs: []string{member}}
	kinds := map[string]resource.Shareable{"expert": svc}
	if err = r.store.Share(ctx, owner, share, false, kinds); err != nil {
		t.Fatal(err)
	}
	for k, copyID := range copies {
		if copyID == sources[k] {
			t.Fatalf("%s 没有生成新记录", k)
		}
		for _, check := range []struct {
			id   string
			want bool
		}{{copyID, true}, {sources[k], false}} {
			ok, err := resource.Allowed(ctx, r.store.Pool, k, check.id, member)
			if err != nil || ok != check.want {
				t.Fatal(k, ok, err)
			}
		}
	}
	again := share
	again.UserIDs = []string{owner}
	if err = r.store.Share(ctx, member, again, false, kinds); err == nil {
		t.Fatal("接收者不能转分享专家")
	}
	manifest, err := r.Resolve(ctx, member, resource.Object{"expert_id": id})
	if err != nil || !manifest.Bool("available") || manifest["rules"].([]resource.Object)[0].String("content") != "旧内容" || manifest["skills"].([]resource.Object)[0].String("package_sha256") != "v1" {
		t.Fatal(manifest, err)
	}
	var ok bool
	err = r.store.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM connector_credentials WHERE connector_id=$1)`, copies["connector"]).Scan(&ok)
	if err != nil || ok {
		t.Fatal("个人凭据不应被复制", err)
	}
	err = r.store.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM knowledge_base_documents d JOIN knowledge_base_documents p ON p.id=d.parent_id AND p.kb_id=d.kb_id JOIN knowledge_base_chunks c ON c.document_id=d.id AND c.kb_id=d.kb_id JOIN expert_snapshot_assets a ON a.kb_id=d.kb_id WHERE d.kb_id=$1 AND d.content=$2 AND p.title='目录' AND c.content='已索引内容' AND a.name=$3 AND a.object_namespace=$4)`, copies["kb"], "![](/api/kb/"+copies["kb"]+"/assets/"+image+")", image, book).Scan(&ok)
	if err != nil || !ok {
		t.Fatal("知识库正文、图片或索引未隔离", err)
	}
	e, err = svc.Get(ctx, r.store.Pool, id)
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.SaveUser(ctx, owner, id, fmt.Sprintf(`"%v"`, e["revision"]), resource.Object{"rule_ids": []string{}})
	if err != nil {
		t.Fatal(err)
	}
	if ok, err = resource.Allowed(ctx, r.store.Pool, "rule", copies["rule"], member); err != nil || ok {
		t.Fatal("已移除的规则仍然可读", err)
	}
	if err = r.store.Share(ctx, owner, share, true, kinds); err != nil {
		t.Fatal(err)
	}
	for k, v := range copies {
		if ok, err = resource.Allowed(ctx, r.store.Pool, k, v, member); err != nil || ok {
			t.Fatal("撤销分享后仍可读取快照", k, err)
		}
	}
}

func TestAdminExpertSnapshot(t *testing.T) {
	r, member, admin := catalogDatabase(t)
	ctx := t.Context()
	source, cred := resource.ID(), resource.ID()
	catalogExec(t, r, "INSERT INTO connectors(id,ownership_type,owner_user_id,name,url,authorization_mode,authorization_method) VALUES($1,'system',$2,'系统连接','https://example.com','centralized','http_header')", source, admin)
	catalogExec(t, r, `INSERT INTO connector_credentials(id,connector_id,http_headers,config_revision) VALUES($1,$2,'{"X-Test":"v1"}',1)`, cred, source)
	catalogExec(t, r, `INSERT INTO mcp_tools(connector_id,credential_id,name,config_revision,enabled) VALUES($1,$2,'lookup',1,true)`, source, cred)
	svc := expert.NewService(r.store).CRUD
	e, err := svc.Save(ctx, admin, "", "", resource.Object{"name": "系统专家", "description": "测试", "prompt": "prompt", "enabled": true,
		"connectors": []resource.Object{{"connector_id": source, "required": true, "tool_allowlist": []string{"lookup"}, "tool_denylist": []string{}}}, "grants": []resource.Object{{"user_id": member}}})
	if err != nil {
		t.Fatal(err)
	}
	copyID := e["connectors"].([]resource.Object)[0].String("connector_id")
	if copyID == source {
		t.Fatal("系统专家仍然引用原连接器")
	}
	catalogExec(t, r, `UPDATE connector_credentials SET revoked_at=now() WHERE id=$1`, cred)
	catalogExec(t, r, `UPDATE connectors SET enabled=false WHERE id=$1`, source)
	if _, err = r.mcp.Connector(ctx, r.store.Pool, copyID, member, false); err != nil {
		t.Fatal(err)
	}
	var ok bool
	err = r.store.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM mcp_tools t JOIN connector_credentials c ON c.id=t.credential_id AND c.connector_id=t.connector_id WHERE c.connector_id=$1 AND c.id<>$2 AND c.user_id IS NULL AND c.revoked_at IS NULL AND c.http_headers->>'X-Test'='v1' AND t.name='lookup')`, copyID, cred).Scan(&ok)
	if err != nil || !ok {
		t.Fatal("集中凭据与工具未独立保存", err)
	}
}
