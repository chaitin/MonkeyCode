#!/usr/bin/env python3
"""Convert supplied PPT content templates into narrative-only JSON.

Usage: python3 import_narratives.py PATH_TO_CONTENT_TEMPLATES
The source directory is an input only; the generated catalog contains no HTML/CSS.
"""
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'narratives' / 'index.json'
BLOCKS = {'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'figcaption', 'dt', 'dd'}
SKIP = {'script', 'style', 'svg', 'noscript'}


def normalize(text):
    return re.sub(r'\s+', ' ', text).strip()


class Node:
    def __init__(self, tag, attrs=None):
        self.tag = tag
        self.attrs = dict(attrs or [])
        self.children = []


class TemplateParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node('root')
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in {'img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'wbr'}:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if self.stack[-1].tag == tag:
            self.stack.pop()

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        if normalize(data) and self.stack[-1].tag not in SKIP:
            self.stack[-1].children.append(data)


def text_of(node):
    if isinstance(node, str):
        return node
    return ''.join(text_of(child) for child in node.children)


def is_heading(node):
    return node.tag in {'h1', 'h2', 'h3', 'h4', 'h5', 'h6'}


def content(node):
    """Keep DOM reading order and information groups; discard layout-only wrappers."""
    if isinstance(node, str) or node.tag in SKIP:
        return []
    if node.tag == 'img':
        alt = normalize(node.attrs.get('alt', ''))
        return [{'kind': 'visual', 'example': alt}] if alt else []
    text = normalize(text_of(node))
    if node.tag in BLOCKS:
        if not text:
            return []
        kind = 'heading' if is_heading(node) else 'item' if node.tag == 'li' else 'text'
        return [{'kind': kind, 'example': text}]
    # Inline elements or a leaf container may hold an entire metric/label.
    meaningful = [child for child in node.children if not isinstance(child, str) and child.tag not in SKIP]
    if not meaningful:
        return [{'kind': 'text', 'example': text}] if text else []
    parts = []
    for child in node.children:
        if isinstance(child, str):
            fragment = normalize(child)
            if fragment:
                parts.append({'kind': 'text', 'example': fragment})
        else:
            parts.extend(content(child))
    if not parts:
        return []
    # A wrapper with one child has no narrative grouping of its own.
    if len(parts) == 1:
        return parts
    if node.tag in {'ul', 'ol'}:
        return [{'kind': 'list', 'steps': parts}]
    if node.tag in {'div', 'section', 'article', 'figure', 'main', 'table', 'tr', 'td'}:
        return [{'kind': 'group', 'steps': parts}]
    return parts


def compact(steps):
    """Collapse groups that exist solely to contain one group, not substantive order."""
    result = []
    for step in steps:
        if step['kind'] in {'group', 'list'}:
            step['steps'] = compact(step['steps'])
            if step['kind'] == 'group' and len(step['steps']) == 1:
                result.extend(step['steps'])
                continue
        result.append(step)
    return result


def main(source):
    entries = []
    for path in sorted(source.glob('*/*.tpl')):
        parser = TemplateParser()
        parser.feed(path.read_text(encoding='utf-8'))
        steps = compact(content(parser.root))
        if not steps:
            raise ValueError(f'Empty content template: {path}')
        entries.append({
            'id': path.stem,
            'category': path.parent.name,
            'steps': steps,
        })
    if len(entries) != 190 or len({entry['id'] for entry in entries}) != 190:
        raise ValueError(f'Expected 190 unique templates, got {len(entries)}')
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'Wrote {len(entries)} narratives to {OUTPUT}')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('usage: import_narratives.py PATH_TO_CONTENT_TEMPLATES')
    main(Path(sys.argv[1]))
