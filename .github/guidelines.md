# .github/

> L2 | 父级: [guidelines.md](../guidelines.md)

子模块：

- [workflows/guidelines.md](workflows/guidelines.md)：日常校验、CI 镜像发布与 tag 发行工作流。
- `ci-image/Dockerfile`：Linux CI 容器的编译、图形运行与打包依赖；内置 Go 与 Node（取自官方 golang/node 发行镜像），workflow 不再用 setup-node/setup-go 下载。
- `ci-image/Dockerfile.hap-builder`：鸿蒙构建镜像；预置 DevEco command-line-tools 与 Electron OHOS 运行时，以 ci(1001) 运行，构建期校验 vendor 归档权限。
- `ci-image/pack-hap-builder-vendor.sh`：重打 `vendor.hap-builder` 下两个归档，用 tar 参数一次性写对属主与权限（Dockerfile 不做 chmod，避免 copy-up 让镜像翻倍）。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
