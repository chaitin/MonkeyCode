// [INPUT]: 依赖内置 CA、标准输入中的主机名与 PEM 证书链。
// [OUTPUT]: 提供 verify-certificate 离线验链子命令，仅内置 CA 可兼容名称不匹配。
// [POS]: 登录前可用的宿主证书边界；不启动账号、引擎或网络服务。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"

	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
)

func verifyCertificate() int {
	var request struct {
		Hostname     string   `json:"hostname"`
		Certificates []string `json:"certificates"`
	}
	decoder := json.NewDecoder(io.LimitReader(os.Stdin, 256*1024))
	if err := decoder.Decode(&request); err != nil {
		return 2
	}
	if err := serverhttp.VerifyCertificate(request.Hostname, request.Certificates); err != nil {
		return 1
	}
	fmt.Fprintln(os.Stdout, "verified")
	return 0
}
