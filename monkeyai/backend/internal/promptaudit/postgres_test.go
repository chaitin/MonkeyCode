package promptaudit

import (
	"context"
	"crypto/rand"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/promptaudit/sqlc"
	"github.com/jackc/pgx/v5"
	"os"
	"strings"
	"testing"
)

// Keep all DDL and writes in an isolated schema inside a rolled-back transaction.
func TestPostgresVerdictLifecycle(t *testing.T) {
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 验证真实数据库")
	}
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	exec := func(sql string) {
		t.Helper()
		if _, err := tx.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	schema := pgx.Identifier{"audit_test_" + strings.ToLower(rand.Text())}.Sanitize()
	exec("CREATE SCHEMA " + schema)
	exec("SET LOCAL search_path TO " + schema)
	exec("CREATE TABLE rules(id uuid primary key, revision bigint, name text, description text, content text, enabled boolean,deleted_at timestamptz);CREATE TABLE skills(LIKE rules INCLUDING ALL,package_sha256 text,package_s3_key text)")
	migrate := func(direction string) {
		b, e := os.ReadFile("../../migrations/000069_prompt_audit." + direction + ".sql")
		if e != nil {
			t.Fatal(e)
		}
		exec(string(b))
	}
	migrate("up")
	migrate("up")
	db := sqlc.New(tx)
	reason := "可能披露敏感信息"
	for _, table := range []string{"rules", "skills"} {
		exec("INSERT INTO " + table + "(id,revision) VALUES ('" + testID + "',1)")
		var n int64
		if table == "rules" {
			n, err = db.SaveRuleAudit(ctx, sqlc.SaveRuleAuditParams{ID: testID, Reason: &reason, Safe: false})
		} else {
			n, err = db.SaveSkillAudit(ctx, sqlc.SaveSkillAuditParams{ID: testID, Safe: true})
		}
		if err != nil || n != 1 {
			t.Fatal(n, err)
		}
		var safe *bool
		var why *string
		read := func() {
			t.Helper()
			if err := tx.QueryRow(ctx, "SELECT audit_safe,audit_reason FROM "+table).Scan(&safe, &why); err != nil {
				t.Fatal(err)
			}
		}
		read()
		if safe == nil || *safe != (table == "skills") || (table == "rules" && (why == nil || *why != reason)) {
			t.Fatal("结论未保存")
		}
		exec("UPDATE " + table + " SET revision=revision+1,description='修改'")
		read()
		if safe != nil || why != nil {
			t.Fatal("修改后仍有旧结论")
		}
	}
	migrate("down")
}
