/**
 * [INPUT]: 依赖 src/components/markdown/parse。
 * [OUTPUT]: 用真实助手回复验证块序列、代码块语言名与表格结构。
 * [POS]: 解析器的端到端回归；样本取自 LIFERAY-PC 上的实测回复。
 * [PROTOCOL]: 断言字段名与 BlockToken 定义一致（code 用 lang，不是 language）。
 */

/**
 * 用真实助手回复验证 Markdown 解析，确认渲染路径不崩且结构正确。
 * 内容取自 LIFERAY-PC 会话里的实测回复（含代码块、表格、列表、行内代码）。
 */
import { parseMarkdown } from '../src/components/markdown/parse';

const realReply = `如果你使用的是官网的 \`combined-ext4.img.gz\`，操作相对简单。

## 五、你现在先执行这三条

\`\`\`Bash
fdisk -l
df -hT
\`\`\`

| 项目 | 说明 |
| --- | --- |
| 虚拟机磁盘 | 先扩大虚拟磁盘 |
| Docker 容器 | 从宿主机存储层扩容 |

- 第一项
- 第二项

**加粗内容** 和普通文字。`;

test('真实回复解析出预期块类型', () => {
  const blocks = parseMarkdown(realReply);
  const kinds = blocks.map(b => b.type);
  console.log('块序列:', kinds.join(' → '));
  // 每种结构至少出现一次
  expect(kinds).toContain('paragraph');
  expect(kinds).toContain('heading');
  expect(kinds).toContain('code');
  expect(kinds).toContain('table');
  expect(kinds).toContain('list');

  const code = blocks.find(b => b.type === 'code') as { lang?: string; code?: string };
  console.log('代码块语言:', code.lang);
  expect(code.lang).toBe('Bash');

  const table = blocks.find(b => b.type === 'table') as unknown as {
    header: string[]; rows: string[][];
  };
  console.log('表格 header:', table.header, 'rows:', table.rows.length);
  expect(table.header.length).toBe(2);
  expect(table.rows.length).toBe(2);
});
