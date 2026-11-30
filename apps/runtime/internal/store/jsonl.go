/**
 * [INPUT]: 依赖本机文件、UTF-8 校验和字节偏移。
 * [OUTPUT]: 向 store 提供 JSONL 顺读、倒读、尾部完整记录定位与边界校验。
 * [POS]: 回放查询只读指定的已提交区间，原始日志恢复可忽略未提交尾行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"unicode/utf8"
)

// Line 是 JSONL 文件里的一条记录：字节区间 [Start, End) 含换行，Raw 不含换行。
type Line struct {
	Start int64
	End   int64
	Raw   []byte
}

// readLines 从指定字节边界顺序读取；只忽略崩溃遗留的最后一条未换行记录。返回每条记录与最后一条完整记录的结束位置。
func readLines(path string, start int64, visit func(line Line) error) (int64, error) {
	return readLinesUntil(path, start, -1, visit)
}

// end 是读取时固定的已提交边界。负数表示恢复原始日志时一直读到文件末尾。
func readLinesUntil(path string, start, end int64, visit func(line Line) error) (int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return start, err
	}
	defer file.Close()
	if _, err := file.Seek(start, io.SeekStart); err != nil {
		return start, err
	}
	var reader io.Reader = file
	if end >= 0 {
		reader = io.LimitReader(file, end-start)
	}
	position := start
	lineStart := start
	var parts []byte
	chunk := make([]byte, 64*1024)
	for {
		n, readErr := reader.Read(chunk)
		if n > 0 {
			partStart := 0
			for i := 0; i < n; i++ {
				if chunk[i] != '\n' {
					continue
				}
				parts = append(parts, chunk[partStart:i]...)
				end := position + int64(i) + 1
				if len(parts) == 0 {
					return lineStart, badRecord("Empty JSONL record", lineStart, parts)
				}
				if !utf8.Valid(parts) {
					return lineStart, badRecord("Invalid UTF-8", lineStart, parts)
				}
				raw := make([]byte, len(parts))
				copy(raw, parts)
				if err := visit(Line{Start: lineStart, End: end, Raw: raw}); err != nil {
					return lineStart, err
				}
				parts = parts[:0]
				partStart = i + 1
				lineStart = end
			}
			if partStart < n {
				parts = append(parts, chunk[partStart:n]...)
			}
			position += int64(n)
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				if end >= 0 && lineStart != end {
					return lineStart, fmt.Errorf("Incomplete replay record at %d", lineStart)
				}
				return lineStart, nil
			}
			return lineStart, readErr
		}
	}
}

var errStop = errors.New("stop")

const reverseChunkBytes = 4096

// reverseOptions 限制倒读的总字节数；第一条可以超限（单条超大消息仍须可读，否则游标永远停在它上面）。
type reverseOptions struct {
	maxBytes            int64
	limited             bool
	allowOversizedFirst bool
	// skipPartialTail 仅供原始日志恢复：允许从文件末尾跳过尚未换行的记录；历史游标仍严格校验。
	skipPartialTail bool
}

// lastRecordEnd 从指定位置向前找换行，只读取未完成的尾行，不扫描整轮日志。
func lastRecordEnd(file io.ReaderAt, before int64) (int64, error) {
	chunk := make([]byte, reverseChunkBytes)
	for before > 0 {
		start := max(int64(0), before-int64(len(chunk)))
		n, err := file.ReadAt(chunk[:before-start], start)
		if err != nil {
			return 0, err
		}
		if newline := bytes.LastIndexByte(chunk[:n], '\n'); newline >= 0 {
			return start + int64(newline) + 1, nil
		}
		before = start
	}
	return 0, nil
}

// readLinesReverse 倒读最近记录，内存只占一条记录；除显式跳过尾行外，before 必须为换行后的字节位置。
func readLinesReverse(path string, before int64, options reverseOptions, visit func(line Line) error) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if before < 0 || before > info.Size() {
		return errors.New("Invalid history cursor offset")
	}
	if options.skipPartialTail {
		floor := int64(0)
		if options.limited {
			floor = max(0, before-options.maxBytes)
		}
		end, err := lastRecordEnd(io.NewSectionReader(file, floor, before-floor), before-floor)
		if err != nil {
			return err
		}
		if end == 0 {
			return nil
		}
		options.maxBytes -= before - (floor + end)
		before = floor + end
	}
	chunk := make([]byte, reverseChunkBytes)
	one := make([]byte, 1)
	end := before
	remaining := options.maxBytes
	count := 0
	for end > 0 {
		oversizedAllowed := count == 0 && options.allowOversizedFirst
		if options.limited && remaining <= 0 && !oversizedAllowed {
			return nil
		}
		if _, err := file.ReadAt(one, end-1); err != nil {
			return err
		}
		if one[0] != '\n' {
			return errors.New("History cursor is not a record boundary")
		}
		position := end - 1
		var parts [][]byte
		var start int64
		for position > 0 {
			base := position - int64(len(chunk))
			if base < 0 {
				base = 0
			}
			length := int(position - base)
			n, err := file.ReadAt(chunk[:length], base)
			if err != nil && !errors.Is(err, io.EOF) {
				return err
			}
			newline := bytes.LastIndexByte(chunk[:n], '\n')
			// 在复制、解码和解析之前停止，避免为一条本页装不下的记录分配完整内容
			if options.limited && end-(base+int64(newline)+1) > remaining && !oversizedAllowed {
				return nil
			}
			segment := make([]byte, n-(newline+1))
			copy(segment, chunk[newline+1:n])
			parts = append(parts, segment)
			if newline >= 0 {
				start = base + int64(newline) + 1
				break
			}
			position = base
		}
		var raw []byte
		for i := len(parts) - 1; i >= 0; i-- {
			raw = append(raw, parts[i]...)
		}
		if !utf8.Valid(raw) {
			return fmt.Errorf("Invalid UTF-8 at %d", start)
		}
		if err := visit(Line{Start: start, End: end, Raw: raw}); err != nil {
			if errors.Is(err, errStop) {
				return nil
			}
			return err
		}
		remaining -= end - start
		count++
		end = start
	}
	return nil
}

// isRecordBoundary 检查顺读的起点落在记录边界上：前一个字节是换行。
func isRecordBoundary(path string, offset int64) bool {
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	one := make([]byte, 1)
	n, err := file.ReadAt(one, offset-1)
	return err == nil && n == 1 && one[0] == '\n'
}
