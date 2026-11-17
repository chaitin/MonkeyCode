// [INPUT]: 依赖已验证设备身份和工作区文件引用投影。
// [OUTPUT]: 交付历史与实时通知使用同一执行设备文件引用。
// [POS]: 只复制出站数据，不将授权引用写入交付事实。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type clientDeliverable struct {
	store.Deliverable
	FileRef *device.FileRef `json:"fileRef,omitempty"`
}
type clientDeliveryRecord struct {
	store.Delivery
	Items []clientDeliverable `json:"items"`
}

func (p *fileProjection) delivery(d store.Delivery) clientDeliveryRecord {
	out := clientDeliveryRecord{Delivery: d, Items: make([]clientDeliverable, len(d.Items))}
	for i, item := range d.Items {
		out.Items[i].Deliverable = item
		if item.Kind == "file" {
			out.Items[i].FileRef = p.ref(item.Target)
		}
	}
	return out
}
func (p *fileProjection) deliveries(ds []store.Delivery) []clientDeliveryRecord {
	out := make([]clientDeliveryRecord, len(ds))
	for i, d := range ds {
		out[i] = p.delivery(d)
	}
	return out
}
func clientDelivery(ctx context.Context, id, cwd string, d store.Delivery) any {
	if p := remoteFiles(ctx, id, cwd); p != nil {
		return p.delivery(d)
	}
	return d
}
