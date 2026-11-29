//go:build !windows && !darwin && !linux

package app

import (
	"errors"
	"os"
)

func renameDraftExclusive(_ *os.File, _, _ string) error {
	return errors.New("当前系统不支持不覆盖原件的草稿归档")
}
