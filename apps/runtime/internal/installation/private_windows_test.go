// [INPUT]: 依赖 Windows 临时目录、安全描述符和真实安装密钥文件。
// [OUTPUT]: 验证新目录 ACL 可重读，给 Everyone 授权后拒绝读取秘密。
// [POS]: Windows 原生 CI 的受限文件密钥回归；交叉编译不能替代本测试执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"errors"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsInstallationRejectsPublicACL(t *testing.T) {
	i := newInstallation(t)
	i.Close()
	if _, err := Read(i.Root); err != nil {
		t.Fatalf("cannot read inherited private ACL: %v", err)
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;WD)")
	if err != nil {
		t.Fatal(err)
	}
	acl, _, err := sd.DACL()
	if err != nil {
		t.Fatal(err)
	}
	if err := windows.SetNamedSecurityInfo(filepath.Join(i.Root, secretsFile), windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := Read(i.Root); !errors.Is(err, ErrPermissions) {
		t.Fatalf("public ACL accepted: %v", err)
	}
}
