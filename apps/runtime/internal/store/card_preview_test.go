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
