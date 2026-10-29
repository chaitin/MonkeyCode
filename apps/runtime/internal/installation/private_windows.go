// [INPUT]: 依赖 Windows 当前用户、目录安全描述符和 DACL 继承。
// [OUTPUT]: 创建仅当前用户及 SYSTEM 可访问的目录，重读创建结果，拒绝对其他主体开放的现有 ACL。
// [POS]: 安装密钥文件的 Windows 访问边界；不把 chmod 当作 ACL。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"errors"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

func currentSID() (*windows.SID, error) {
	// Win7 不支持 GetCurrentProcessToken 的伪句柄，显式打开仅查询权限的 token。
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token); err != nil {
		return nil, err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return nil, err
	}
	return user.User.Sid, nil
}

func privateDirectory(path string, create bool) error {
	info, statErr := os.Lstat(path)
	if create && errors.Is(statErr, os.ErrNotExist) {
		// 父目录不存秘密；目标目录从创建时即带受保护的继承 ACL。
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return err
		}
		sid, err := currentSID()
		if err != nil {
			return ErrPermissions
		}
		sd, err := windows.SecurityDescriptorFromString("O:" + sid.String() + "D:P(A;OICI;FA;;;" + sid.String() + ")(A;OICI;FA;;;SY)")
		if err != nil {
			return ErrPermissions
		}
		name, err := windows.UTF16PtrFromString(path)
		if err != nil {
			return ErrPermissions
		}
		attributes := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
		if err := windows.CreateDirectory(name, &attributes); err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
			return err
		}
		info, statErr = os.Lstat(path)
	}
	if statErr != nil {
		return statErr
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return ErrPermissions
	}
	return checkPrivate(path, info)
}

func checkPrivate(path string, _ os.FileInfo) error {
	sid, err := currentSID()
	if err != nil {
		return ErrPermissions
	}
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return ErrPermissions
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || (!windows.EqualSid(owner, sid) && !owner.IsWellKnown(windows.WinBuiltinAdministratorsSid) && !owner.IsWellKnown(windows.WinLocalSystemSid)) {
		return ErrPermissions
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil || acl.AceCount == 0 {
		return ErrPermissions
	}
	for index := uint32(0); index < uint32(acl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(acl, index, &ace); err != nil || ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return ErrPermissions
		}
		allowed := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if !windows.EqualSid(allowed, sid) && !allowed.IsWellKnown(windows.WinLocalSystemSid) {
			return ErrPermissions
		}
	}
	return nil
}
