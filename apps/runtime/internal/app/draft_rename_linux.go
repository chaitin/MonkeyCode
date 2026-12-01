package app

import (
	"golang.org/x/sys/unix"
	"os"
)

func renameDraftExclusive(parent *os.File, from, to string) error {
	fd := int(parent.Fd())
	return unix.Renameat2(fd, from, fd, to, unix.RENAME_NOREPLACE)
}
