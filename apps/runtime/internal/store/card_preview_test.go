// [INPUT]: 使用会话列表、首次输入和附件的磁盘投影。
// [OUTPUT]: 验证空会话、首个回复前和重开后的卡片正文及附件名。
// [POS]: 会话列表首条用户输入的回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import "testing"

func TestCardPreviewAfterEmptyListAndBeforeFirstReply(t *testing.T) {
	f := newHistoryFixture(t)
	if card := f.store.List()[0].Card; card != nil {
		t.Fatalf("empty: %#v", card)
	}
	f.start("检查排版\n[文件] .monkeyai/uploads/attachment-1/brief.pdf\t\"需求.pdf\"")
	check := func(card *CardPreview) {
		t.Helper()
		if card == nil || card.Text != "检查排版" || len(card.Attachments) != 1 || card.Attachments[0] != "需求.pdf" {
			t.Fatalf("card: %#v", card)
		}
	}
	check(f.store.List()[0].Card)
	f.finish()
	f.turn("第二次输入不能替换卡片")
	f.store.Release("session")
	check(f.open().List()[0].Card)
}
