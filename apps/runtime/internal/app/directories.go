// [INPUT]: 依赖设备访问身份与执行端目录浏览、创建。
// [OUTPUT]: 注册目录浏览、单层创建接口及其能力声明。
// [POS]: 会话创建前的目录访问边界；浏览要求控制与读取权限，创建额外要求写入权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"math"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

func (a *App) directoryTarget(ctx context.Context) (device.Identity, error) {
	if auth := access.FromContext(ctx); auth != nil && (!auth.Allows(access.SessionControl) || !auth.Allows(access.FilesRead)) {
		return device.Identity{}, denied()
	}
	return a.operationTarget(ctx)
}
func (a *App) directoryCapabilities(ctx context.Context) map[string]any {
	if a.directories == nil {
		return nil
	}
	if _, err := a.directoryTarget(ctx); err != nil {
		return nil
	}
	auth := access.FromContext(ctx)
	return map[string]any{"version": 1, "maxPageEntries": workspace.DirectoryPageEntries, "canCreate": auth == nil || auth.Allows(access.FilesWrite)}
}
func (a *App) registerDirectories() {
	a.directories = workspace.NewDirectoryBrowser()
	a.withParams("_monkeyai/directories/create", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		target, err := a.directoryTarget(ctx)
		if err != nil {
			return nil, err
		}
		if auth := access.FromContext(ctx); auth != nil && !auth.Allows(access.FilesWrite) {
			return nil, denied()
		}
		created, err := a.directories.Create(ctx, workspace.DirectoryCreateRequest{Path: p["path"].(string), Name: p["name"].(string)})
		if err != nil {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		return struct {
			*workspace.DirectoryCreated
			Target device.Identity `json:"target"`
		}{created, target}, nil
	})
	a.withParams("_monkeyai/directories/list", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		target, err := a.directoryTarget(ctx)
		if err != nil {
			return nil, err
		}
		path, _ := p["path"].(string)
		revision, _ := p["revision"].(string)
		offset, _ := p["offset"].(float64)
		if offset < 0 || offset > 1<<53-1 || math.Trunc(offset) != offset {
			return nil, jsonrpc.InvalidParams("invalid_offset")
		}
		page, err := a.directories.Browse(ctx, workspace.DirectoryRequest{Path: path, Offset: int64(offset), Revision: revision})
		if err != nil {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		return struct {
			*workspace.DirectoryPage
			Target device.Identity `json:"target"`
		}{page, target}, nil
	})
}
