package kb

import (
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
	"golang.org/x/net/html"
)

// Only the returned learning copy is transformed; document content stays intact.
func describeDocumentImages(content, kind string, describe func([]byte, string) (string, error)) (string, error) {
	return transformDocumentImages(content, kind, describe, false)
}

func transformDocumentImages(content, kind string, describe func([]byte, string) (string, error), tolerateInvalid bool) (string, error) {
	cache := map[string]string{}
	resolve := func(source string) (value string, resultErr error) {
		defer func() {
			if tolerateInvalid && resultErr != nil {
				value = "图片解析失败：图片数据无效，未生成描述"
				resultErr = nil
				cache[source] = value
			}
		}()
		source = strings.TrimSpace(source)
		if value, ok := cache[source]; ok {
			return value, nil
		}
		header, encoded, ok := strings.Cut(source, ",")
		if !ok || !strings.HasSuffix(strings.ToLower(header), ";base64") {
			return "", resource.Invalid("内嵌图片必须使用 Base64 编码")
		}
		if len(encoded) > (imageUploadLimit+2)/3*4 {
			return "", resource.Invalid("内嵌图片过大")
		}
		data, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if err != nil {
			return "", resource.Invalid("内嵌图片 Base64 无效")
		}
		_, mime, err := readContentImage(data)
		if err != nil {
			return "", err
		}
		value, err = describe(data, mime)
		if err != nil {
			return "", fmt.Errorf("第 %d 张内嵌图片识别失败: %w", len(cache)+1, err)
		}
		value, err = validateImportText([]byte(value))
		if err != nil {
			return "", err
		}
		if strings.Contains(strings.ToLower(value), "data:image/") {
			return "", resource.Invalid("图片描述不能包含内嵌图片数据")
		}
		cache[source] = value
		return value, nil
	}
	var result string
	var err error
	switch kind {
	case "svg":
		result, err = replaceSVGImages(content, resolve)
	case "md":
		result, err = replaceAllMarkdownImages(content, embeddedImage, resolve)
	default:
		result, err = replaceHTMLImages(content, resolve)
	}
	if err != nil {
		return "", err
	}
	if len(result) > importContentLimit {
		return "", resource.Invalid("转换后的学习文本超过 16 MiB")
	}
	// Clean reference definitions only after both Markdown and HTML image use
	// sites were replaced; a shared source must not erase a later HTML image.
	if kind == "md" {
		return cleanMarkdownImageReferences(result, cache)
	}
	if strings.Contains(strings.ToLower(result), "data:image/") {
		return "", resource.Invalid("文档存在不支持的内嵌图片位置")
	}
	return result, nil
}

func embeddedImage(source string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(source)), "data:image/")
}

var markdownImageDefinition = regexp.MustCompile(`(?m)^(?: {0,3}>[ \t]?)* {0,3}\[[^\]\n]+\]:[ \t]*(?:\r?\n[ \t]*(?:>[ \t]*)*)?(?:<([^<>\r\n]*)>|([^\s<>]+))`)
var embeddedImagePayload = regexp.MustCompile(`(?i)data:image/[a-z0-9.+-]+(?:;[^,\s<>"']*)?,`)

func cleanMarkdownImageReferences(content string, cache map[string]string) (string, error) {
	if !strings.Contains(strings.ToLower(content), "data:image/") {
		return content, nil
	}
	source := importLinkSource(content)
	var out strings.Builder
	last := 0
	for _, m := range markdownImageDefinition.FindAllStringSubmatchIndex(source, -1) {
		start, end := m[2], m[3]
		if start < 0 {
			start, end = m[4], m[5]
		}
		target := content[start:end]
		if !embeddedImage(target) {
			continue
		}
		if embeddedImagePayload.MatchString(source[last:start]) {
			return "", resource.Invalid("文档存在不支持的内嵌图片位置")
		}
		if _, ok := cache[target]; !ok {
			return "", resource.Invalid("文档存在不支持的内嵌图片位置")
		}
		out.WriteString(content[last:start])
		out.WriteString("#embedded-image")
		last = end
	}
	if embeddedImagePayload.MatchString(source[last:]) {
		return "", resource.Invalid("文档存在不支持的内嵌图片位置")
	}
	if last == 0 {
		return content, nil
	}
	out.WriteString(content[last:])
	return out.String(), nil
}

func replaceSVGImages(content string, describe func(string) (string, error)) (string, error) {
	decoder := xml.NewDecoder(strings.NewReader(content))
	var out strings.Builder
	last := 0
	for {
		start := int(decoder.InputOffset())
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", resource.Invalid("SVG 文档格式无效")
		}
		element, ok := token.(xml.StartElement)
		if !ok || element.Name.Local != "image" {
			continue
		}
		for _, attr := range element.Attr {
			if attr.Name.Local != "href" || !embeddedImage(attr.Value) {
				continue
			}
			value, err := describe(attr.Value)
			if err != nil {
				return "", err
			}
			if err = decoder.Skip(); err != nil {
				return "", resource.Invalid("SVG 图片元素格式无效")
			}
			out.WriteString(content[last:start])
			out.WriteString("<text>" + html.EscapeString("[图片描述："+value+"]") + "</text>")
			last = int(decoder.InputOffset())
			break
		}
	}
	out.WriteString(content[last:])
	return out.String(), nil
}

func replaceMarkdownImages(content string, describe func(string) (string, error)) (string, error) {
	return replaceMarkdownImagesMatching(content, embeddedImage, describe)
}

func replaceMarkdownImagesMatching(content string, matches func(string) bool, describe func(string) (string, error)) (string, error) {
	return replaceMarkdownImageNodes(content, matches, describe, false)
}

// Locate both syntaxes in the original source. Generated descriptions must never
// influence code/comment detection or become input to another image scan.
func replaceAllMarkdownImages(content string, matches func(string) bool, describe func(string) (string, error)) (string, error) {
	return replaceMarkdownImageNodes(content, matches, describe, true)
}

func replaceMarkdownImageNodes(content string, matches func(string) bool, describe func(string) (string, error), includeHTML bool) (string, error) {
	tracker := &importImageParser{InlineParser: parser.NewLinkParser(), labels: map[ast.Node]int{}, images: map[*ast.Image]imageSpan{}}
	inline := parser.DefaultInlineParsers()
	for i, entry := range inline {
		if entry.Value == parser.NewLinkParser() {
			inline[i].Value = tracker
		}
	}
	md := goldmark.New(goldmark.WithParser(parser.NewParser(parser.WithBlockParsers(parser.DefaultBlockParsers()...), parser.WithInlineParsers(inline...), parser.WithParagraphTransformers(parser.DefaultParagraphTransformers()...))))
	root := md.Parser().Parse(text.NewReader([]byte(content)))
	type edit struct {
		start, end int
		value      string
	}
	var edits []edit
	err := ast.Walk(root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		image, ok := n.(*ast.Image)
		if !entering || !ok {
			return ast.WalkContinue, nil
		}
		source := string(util.UnescapePunctuations(image.Destination))
		if !matches(source) {
			return ast.WalkContinue, nil
		}
		value, err := describe(source)
		if err != nil {
			return ast.WalkStop, err
		}
		span, ok := tracker.images[image]
		if !ok {
			return ast.WalkStop, resource.Invalid("无法定位 Markdown 图片")
		}
		// Preserve model output as escaped text in the replacement.
		edits = append(edits, edit{span.start, span.end, "<span>" + html.EscapeString("[图片描述："+value+"]") + "</span>"})
		return ast.WalkSkipChildren, nil
	})
	if err != nil {
		return "", err
	}
	if includeHTML {
		for _, span := range importHTMLImage.FindAllStringIndex(importLinkSource(content), -1) {
			if importEscaped(content, span[0]) {
				continue
			}
			// An image's alt text or title can contain an img tag; the outer
			// Markdown replacement already owns that source range.
			overlaps := false
			for _, e := range edits {
				if span[0] < e.end && span[1] > e.start {
					overlaps = true
					break
				}
			}
			if overlaps {
				continue
			}
			replacement, err := replaceHTMLImagesMatching(content[span[0]:span[1]], matches, describe)
			if err != nil {
				return "", err
			}
			edits = append(edits, edit{span[0], span[1], replacement})
		}
	}
	if len(edits) == 0 {
		return content, nil
	}
	slices.SortFunc(edits, func(a, b edit) int { return a.start - b.start })
	var out strings.Builder
	last := 0
	for _, e := range edits {
		out.WriteString(content[last:e.start])
		out.WriteString(e.value)
		last = e.end
	}
	out.WriteString(content[last:])
	return out.String(), nil
}
