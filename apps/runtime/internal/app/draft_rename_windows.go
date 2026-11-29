package app

import (
	"io/fs"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

// 名称都在已打开的草稿根目录下解析，不跟随最后一级重解析点。ReplaceIfExists 保持为零。
func renameDraftExclusive(parent *os.File, from, to string) error {
	name, err := windows.NewNTUnicodeString(from)
	if err != nil {
		return err
	}
	root := windows.Handle(parent.Fd())
	attrs := windows.OBJECT_ATTRIBUTES{RootDirectory: root, ObjectName: name, Attributes: windows.OBJ_CASE_INSENSITIVE}
	attrs.Length = uint32(unsafe.Sizeof(attrs))
	var h windows.Handle
	var status windows.IO_STATUS_BLOCK
	err = windows.NtCreateFile(&h, windows.DELETE|windows.SYNCHRONIZE, &attrs, &status, nil, 0,
		windows.FILE_SHARE_DELETE|windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, windows.FILE_OPEN,
		windows.FILE_OPEN_REPARSE_POINT|windows.FILE_OPEN_FOR_BACKUP_INTENT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	var info struct {
		ReplaceIfExists uint32
		RootDirectory   windows.Handle
		FileNameLength  uint32
		FileName        [256]uint16
	}
	target, err := windows.UTF16FromString(to)
	if err != nil {
		return err
	}
	if len(target) > len(info.FileName) {
		return fs.ErrInvalid
	}
	info.RootDirectory = root
	info.FileNameLength = uint32(len(target)-1) * 2
	copy(info.FileName[:], target)
	return windows.NtSetInformationFile(h, &status, (*byte)(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), windows.FileRenameInformation)
}
