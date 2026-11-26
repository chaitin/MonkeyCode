// [INPUT]: 依赖资源客户端、共享校验与隔离 HTTP 服务。
// [OUTPUT]: 验证含知识库的用户及分组授权查询、追加、撤销、所有权限制、完整分组列表、限量搜索和旧服务端兼容。
// [POS]: 控制面共享契约回归；不连接真实账号。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

const sharingOwner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const sharingUser = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const sharingGroup = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const sharingResourceID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"

func TestShareTargetsValidateCombinedLimitAndKeepSubjectsSeparate(t *testing.T) {
	for _, test := range []struct {
		name          string
		users, groups []string
		remove        bool
		valid         bool
	}{
		{"group only", nil, []string{sharingGroup}, false, true},
		{"mixed same ID", []string{sharingUser}, []string{sharingUser}, false, true},
		{"empty", nil, nil, false, false},
		{"self", []string{strings.ToUpper(sharingOwner)}, nil, false, false},
		{"remove self", []string{sharingOwner}, nil, true, true},
		{"root means everyone", nil, []string{rootGroupID}, false, true},
		{"bad group", nil, []string{"not-uuid"}, false, false},
		{"combined limit", append(make([]string, 100), sharingUser), []string{sharingGroup}, false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := ValidateShareTargets(test.users, test.groups, sharingOwner, test.remove)
			if (err == nil) != test.valid {
				t.Fatalf("err=%v, valid=%v", err, test.valid)
			}
		})
	}
	users := make([]string, 99)
	for i := range users {
		users[i] = sharingUser
	}
	if _, err := ValidateShareTargets(users, []string{sharingGroup}, sharingOwner, false); err != nil {
		t.Fatalf("100 targets: %v", err)
	}
	if _, err := ValidateShareTargets(append(users, sharingUser), []string{sharingGroup}, sharingOwner, false); err == nil {
		t.Fatal("accepted 101 raw targets before deduplication")
	}
	targets, err := ValidateShareTargets([]string{sharingUser, strings.ToUpper(sharingUser)}, []string{sharingGroup, strings.ToUpper(sharingGroup)}, sharingOwner, false)
	if err != nil || !reflect.DeepEqual(targets, ShareTargets{UserIDs: []string{sharingUser}, GroupIDs: []string{sharingGroup}}) {
		t.Fatalf("%+v %v", targets, err)
	}
}

func TestResourceSharingReadsAndMutatesDirectUsersAndGroups(t *testing.T) {
	for kind, path := range map[string]string{"rule": "rules", "skill": "skills", "connector": "connectors", "expert": "experts", "kb": "kb"} {
		t.Run(kind, func(t *testing.T) {
			owned := true
			ownership := "user"
			var writes []map[string]any
			var methods []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/v1/"+path+"/"+sharingResourceID {
					owner := sharingOwner
					if !owned {
						owner = sharingUser
					}
					_ = json.NewEncoder(w).Encode(map[string]any{
						"id": sharingResourceID, "ownership_type": ownership, "user": UserSummary{ID: owner},
						"grants":        []any{map[string]any{"user_id": sharingUser}, map[string]any{"group_id": sharingGroup}, map[string]any{"group_id": strings.ToUpper(sharingGroup)}, map[string]any{"group_id": sharingUser}},
						"shared_users":  []UserSummary{{ID: sharingUser, Name: "Alice", Email: "alice@example.test"}},
						"shared_groups": []GroupSummary{{ID: sharingGroup, Name: "Engineering", ParentID: rootGroupID}},
					})
					return
				}
				if r.URL.Path == "/api/v1/resources/shares" {
					var body map[string]any
					_ = json.NewDecoder(r.Body).Decode(&body)
					writes = append(writes, body)
					methods = append(methods, r.Method)
					if kind == "expert" && len(writes) == 1 {
						_ = json.NewEncoder(w).Encode(map[string]any{"unshared_knowledge_bases": []any{map[string]any{"id": sharingResourceID, "name": "团队手册", "reason": "cannot_manage_visibility"}}})
						return
					}
					w.WriteHeader(204)
					return
				}
				w.WriteHeader(404)
			}))
			defer server.Close()
			client := NewResourceClient(New(server.URL, func(context.Context) (string, error) { return "token", nil }), sharingOwner)
			ctx := context.Background()
			recipients, err := client.Recipients(ctx, kind, sharingResourceID)
			if err != nil {
				t.Fatal(err)
			}
			if len(recipients.Users) != 1 || recipients.Users[0].Name != "Alice" || !reflect.DeepEqual(recipients.Groups, []GroupSummary{{ID: sharingGroup, Name: "Engineering", ParentID: rootGroupID}, {ID: sharingUser, Name: sharingUser}}) {
				t.Fatalf("%+v", recipients)
			}
			result, err := client.Share(ctx, kind, sharingResourceID, []string{sharingUser}, nil, false)
			if kind == "expert" && (result == nil || len(result.UnsharedKnowledgeBases) != 1 || result.UnsharedKnowledgeBases[0].Name != "团队手册") {
				t.Fatalf("缺少分享提示：%+v", result)
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, err := client.Share(ctx, kind, sharingResourceID, nil, []string{sharingGroup}, false); err != nil {
				t.Fatal(err)
			}
			if _, err := client.Share(ctx, kind, sharingResourceID, nil, []string{sharingGroup}, true); err != nil {
				t.Fatal(err)
			}
			if _, err := client.Share(ctx, kind, sharingResourceID, []string{sharingUser}, nil, true); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(methods, []string{"POST", "POST", "DELETE", "DELETE"}) {
				t.Fatal(methods)
			}
			for _, body := range writes {
				if !reflect.DeepEqual(body["resources"], []any{map[string]any{"type": kind, "id": sharingResourceID}}) {
					t.Fatalf("wrong resource: %+v", body)
				}
			}
			if writes[0]["group_ids"] != nil || writes[1]["user_ids"] != nil || writes[2]["user_ids"] != nil || writes[3]["group_ids"] != nil {
				t.Fatalf("cross-subject mutation: %+v", writes)
			}
			if !reflect.DeepEqual(writes[0]["user_ids"], []any{sharingUser}) || !reflect.DeepEqual(writes[1]["group_ids"], []any{sharingGroup}) || !reflect.DeepEqual(writes[2]["group_ids"], []any{sharingGroup}) || !reflect.DeepEqual(writes[3]["user_ids"], []any{sharingUser}) {
				t.Fatal(writes)
			}
			owned = false
			for _, ownershipType := range []string{"user", "system"} {
				ownership = ownershipType
				if _, err := client.Recipients(ctx, kind, sharingResourceID); err == nil {
					t.Fatal("non-owner could read grants")
				}
				for _, remove := range []bool{false, true} {
					if _, err := client.Share(ctx, kind, sharingResourceID, nil, []string{sharingGroup}, remove); err == nil {
						t.Fatal("non-owner could change grants")
					}
				}
				owned = true
			}
			if len(writes) != 4 {
				t.Fatal("non-owner wrote a share")
			}
		})
	}
}

func TestGroupSearchValidatesResponseAndKeepsRoot(t *testing.T) {
	response := map[string]any{"groups": []GroupSummary{{ID: rootGroupID, Name: "Root"}, {ID: sharingGroup, Name: "R&D", ParentID: rootGroupID}, {ID: strings.ToUpper(sharingGroup), Name: "duplicate", ParentID: rootGroupID}}}
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.URL.Path != "/api/v1/groups" || r.URL.Query().Get("q") != "R&D" || r.URL.Query().Get("limit") != "20" {
			t.Errorf("bad URL: %s", r.URL)
		}
		_ = json.NewEncoder(w).Encode(response)
	}))
	defer server.Close()
	client := NewResourceClient(New(server.URL, func(context.Context) (string, error) { return "token", nil }), sharingOwner)
	ctx := context.Background()
	groups, err := client.SearchGroups(ctx, " R&D ", 20)
	if err != nil || !reflect.DeepEqual(groups, []GroupSummary{{ID: rootGroupID, Name: "Root"}, {ID: sharingGroup, Name: "R&D", ParentID: rootGroupID}}) {
		t.Fatalf("%+v %v", groups, err)
	}
	if _, err := client.SearchGroups(ctx, strings.Repeat("组", 67), 20); err == nil {
		t.Fatal("accepted invalid query")
	}
	if _, err := client.SearchGroups(ctx, "R&D", 101); err == nil {
		t.Fatal("accepted invalid limit")
	}
	if requests != 1 {
		t.Fatal("invalid query reached server")
	}
	response = map[string]any{"groups": []any{map[string]any{"id": sharingGroup, "name": "Bad parent", "parent_id": "not-a-uuid"}}}
	if _, err := client.SearchGroups(ctx, "R&D", 20); err == nil {
		t.Fatal("accepted malformed response")
	}
}

func TestGroupListToleratesRootWithNullParent(t *testing.T) {
	// 真实服务端不带关键词列出时的响应：虚拟根组 parent_id 为 null，顶层分组挂在根组下
	body := `{"groups":[{"id":"00000000-0000-0000-0000-000000000000","name":"Monkey AI","parent_id":null},{"id":"` + sharingGroup + `","name":"Monkey King","parent_id":"00000000-0000-0000-0000-000000000000"},{"id":"` + sharingUser + `","name":"Orphan"}]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	client := NewResourceClient(New(server.URL, func(context.Context) (string, error) { return "token", nil }), sharingOwner)
	groups, err := client.SearchGroups(context.Background(), "", 100)
	want := []GroupSummary{{ID: rootGroupID, Name: "Monkey AI"}, {ID: sharingGroup, Name: "Monkey King", ParentID: rootGroupID}, {ID: sharingUser, Name: "Orphan"}}
	if err != nil || !reflect.DeepEqual(groups, want) {
		t.Fatalf("%+v %v", groups, err)
	}
}

func TestGroupListOmitsQueryAndReportsUnsupportedServers(t *testing.T) {
	status := http.StatusOK
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.URL.RequestURI() != "/api/v1/groups" {
			t.Errorf("bad URL: %s", r.URL)
		}
		if status != http.StatusOK {
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "invalid_request", "message": "q 必须为 1—200 字节"}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"groups": []GroupSummary{{ID: rootGroupID, Name: "Root", ParentID: rootGroupID}, {ID: sharingGroup, Name: "R&D", ParentID: rootGroupID}}})
	}))
	defer server.Close()
	client := NewResourceClient(New(server.URL, func(context.Context) (string, error) { return "token", nil }), sharingOwner)
	ctx := context.Background()
	groups, err := client.SearchGroups(ctx, " ", 100)
	if err != nil || !reflect.DeepEqual(groups, []GroupSummary{{ID: rootGroupID, Name: "Root", ParentID: rootGroupID}, {ID: sharingGroup, Name: "R&D", ParentID: rootGroupID}}) {
		t.Fatalf("%+v %v", groups, err)
	}
	status = http.StatusBadRequest
	if _, err := client.SearchGroups(ctx, "", 100); !errors.Is(err, ErrGroupListUnsupported) {
		t.Fatalf("expected unsupported listing, got %v", err)
	}
	status = http.StatusInternalServerError
	if _, err := client.SearchGroups(ctx, "", 100); err == nil || errors.Is(err, ErrGroupListUnsupported) {
		t.Fatalf("server failure must not be reported as unsupported: %v", err)
	}
	if requests != 3 {
		t.Fatalf("expected 3 requests, got %d", requests)
	}
}

func TestGroupLimitOnlyAppliesToKeywordSearch(t *testing.T) {
	groups := []GroupSummary{{ID: sharingGroup, Name: "Group child", ParentID: sharingResourceID}}
	for i := 1; i < 100; i++ {
		groups = append(groups, GroupSummary{ID: fmt.Sprintf("00000000-0000-4000-8000-%012d", i), Name: fmt.Sprintf("Group %d", i)})
	}
	groups = append(groups, GroupSummary{ID: sharingResourceID, Name: "Group parent"})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"groups": groups})
	}))
	defer server.Close()
	client := NewResourceClient(New(server.URL, func(context.Context) (string, error) { return "token", nil }), sharingOwner)
	for _, test := range []struct {
		query string
		limit int
		want  []GroupSummary
	}{
		{"", 0, groups},
		{"", 100, groups},
		{"Group", 20, groups[:20]},
	} {
		got, err := client.SearchGroups(context.Background(), test.query, test.limit)
		if err != nil || !reflect.DeepEqual(got, test.want) {
			t.Errorf("query=%q limit=%d: got %d groups, want %d in order, err=%v", test.query, test.limit, len(got), len(test.want), err)
		}
	}
}
