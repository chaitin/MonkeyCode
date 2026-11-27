# apps/runtime/internal/models/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `tls_test.go`：验证模型配置保留网关地址，默认不关闭引擎 TLS 校验。

- `models_test.go`：验证文本类型与聊天协议配对，以及模型声明和默认思考档位。

- `models.go`：从内嵌能力表读取随包引擎版本供模型试调用使用。向调度器区分未同步、等待凭据和已同步的空目录。将服务端模型目录转成引擎配置；显式与默认媒体选择共用用途、就绪校验，失效时回退同类首个就绪项，查询不改写偏好；统一模型身份、归属与思考设置校验，保留网关原始地址；已通过产品 CA 验证的 HTTPS 源自动下发 insecure。
- `engine-models.json`：随锁定引擎生成的能力表；包含源码版本、容量、图像支持与思考档位，与 protocol 副本同步。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
