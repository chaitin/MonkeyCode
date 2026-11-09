import {
  describeToolAction,
  displayToolPath,
  toolCallInformation,
  toolRowLabel,
} from '../src/lib/tool-presentation';
import type { ToolCallDetail } from '../src/types';

const edit = (
  input: unknown,
  status: ToolCallDetail['status'] = 'completed',
): ToolCallDetail => ({
  id: 'edit',
  name: 'Edit',
  title: 'Edit',
  kind: 'edit',
  status,
  input,
});

it('MCP 没有摘要时只显示实际工具名，有摘要时保留摘要', () => {
  const call = { ...edit({}), name: 'mcp__monkey_browser__browser_evaluate' };
  expect(toolRowLabel(call)).toBe('调用了 browser_evaluate 工具');
  expect(toolRowLabel({ ...call, summary: '测试棋子选择' })).toBe(
    '测试棋子选择',
  );
});

it('ExecuteCode 缺少参数仍有可读 fallback，任何摘要都不使它可展开', () => {
  const call = { ...edit(undefined), name: 'ExecuteCode' };
  expect(toolRowLabel(call)).toBe('执行了一些代码');
  expect(
    toolCallInformation({ ...call, input: { code: 'SECRET' } }, '修改棋盘'),
  ).toBeNull();
});

it.each([
  ['TaskList', '查看了任务列表'],
  ['TaskGet', '查看了任务详情'],
  ['TaskCreate', '创建了任务'],
  ['TaskUpdate', '更新了任务'],
  ['TodoWrite', '更新了计划'],
  ['Agent', '启动了子任务'],
  ['ToolSearch', '检索了工具'],
  ['ToolLoad', '加载了工具'],
  ['SkillLoad', '加载了技能'],
  ['CapabilitySearch', '检索了可用能力'],
])('%s 没有模型摘要时使用中文，但不会因此允许展开', (name, label) => {
  const call = { ...edit(undefined), name };
  expect(toolRowLabel(call)).toBe(label);
  expect(toolCallInformation(call, label)).toBeNull();
  expect(toolRowLabel({ ...call, summary: name })).toBe(label);
  expect(toolRowLabel({ ...call, summary: '整理周报待办' })).toBe(
    '整理周报待办',
  );
});
it('内置工具的中文 fallback 随状态变化，失败不声称已经完成', () => {
  const call = { ...edit(undefined), name: 'TaskCreate' };
  expect(toolRowLabel({ ...call, status: 'pending' })).toBe('准备创建任务');
  expect(toolRowLabel({ ...call, status: 'in_progress' })).toBe('正在创建任务');
  expect(toolRowLabel({ ...call, status: 'failed' })).toBe('创建任务失败');
});

it('编辑摘要统计实际增删，忽略替换块中没改变的行', () => {
  expect(
    describeToolAction(
      edit({
        file_path: '/project/src/a.ts',
        old_string: 'head\nremoved\nkeep\nend',
        new_string: 'head\nnew\nmore\nkeep\nend',
      }),
      '/project',
    ),
  ).toBe('编辑了 src/a.ts 文件 (+2 -1)');
});

it('批量编辑累计行数，replace_all 缺少匹配数时不编造统计', () => {
  expect(
    describeToolAction(
      edit({
        path: 'a.ts',
        edits: [
          { old_string: 'a', new_string: 'b' },
          { old_string: '', new_string: 'c\nd\n' },
        ],
      }),
    ),
  ).toBe('编辑了 a.ts 文件 (+3 -1)');
  expect(
    describeToolAction(
      edit({
        path: 'a.ts',
        old_string: 'a',
        new_string: 'b',
        replace_all: true,
      }),
    ),
  ).toBe('编辑了 a.ts 文件');
});

it('未结束或失败的编辑不声称文件已编辑或行数已改变', () => {
  expect(
    describeToolAction(
      edit({ path: 'a.ts', old_string: 'a', new_string: 'b' }, 'in_progress'),
    ),
  ).toBe('正在编辑 a.ts 文件');
  expect(describeToolAction(edit({ path: 'a.ts' }, 'failed'))).toBe(
    '编辑 a.ts 文件 失败',
  );
});

it('工作目录内显示相对路径，目录外显示文件名，Windows 路径忽略盘符大小写', () => {
  expect(displayToolPath('C:\\Project\\src\\a.ts', 'c:\\project')).toBe(
    'src/a.ts',
  );
  expect(displayToolPath('/project-other/a.ts', '/project')).toBe('a.ts');
});

describe('仅由原始 payload 生成调用信息', () => {
  const call = (name: string, input: unknown): ToolCallDetail => ({
    id: 'call',
    name,
    input,
    kind: 'other',
    status: 'completed',
    title: 'MODEL_TITLE',
    summary: 'MODEL_SUMMARY',
    description: 'MODEL_DESCRIPTION',
    output: 'RAW_OUTPUT',
  });
  it('命令优先原始 command，不采用模型总结或参数 description', () => {
    expect(
      describeToolAction(
        call('Bash', {
          command: 'adb devices -l',
          description: 'MODEL_INPUT_DESCRIPTION',
        }),
      ),
    ).toBe('执行了命令：adb devices -l');
  });
  it('代码模式只显示可读摘要，不重复工具名或回显代码、模型描述', () => {
    expect(
      describeToolAction(
        call('ExecuteCode', {
          code: 'SECRET_CODE',
          description: 'MODEL_INPUT_DESCRIPTION',
        }),
      ),
    ).toBe('执行了一些代码');
  });
  it.each([
    [
      'CustomTool',
      { path: '/project/a.ts', description: 'MODEL_INPUT_DESCRIPTION' },
    ],
    ['Bash', { description: 'MODEL_INPUT_DESCRIPTION' }],
    ['Read', { file_path: 123 }],
    ['Edit', null],
    ['ExecuteCode', { code: '   ' }],
    ['WebFetch', {}],
    ['Grep', { pattern: [] }],
  ])('%s 没有格式化规则或有效参数时返回空，不用模型文案兜底', (name, input) => {
    expect(describeToolAction(call(String(name), input))).toBeNull();
  });
  it('命令只预览有限内容，长命令和多行脚本不会完整展开', () => {
    const command = 'adb devices\n' + 'a'.repeat(300);
    const info = describeToolAction(call('Bash', { command }))!;
    expect(info).toContain('adb devices ');
    expect(info).not.toContain('\n');
    expect(info.endsWith('…')).toBe(true);
    expect(info.length).toBeLessThan(200);
  });
  it('识别补丁中的文件列表，不展示补丁正文', () => {
    const patch =
      '*** Begin Patch\n*** Update File: /project/a.ts\n@@\n-OLD_SOURCE\n+NEW_SOURCE\n*** Add File: /project/b.ts\n+SECRET_CODE\n*** End Patch';
    expect(describeToolAction(call('apply_patch', patch))).toBe(
      '修改了 a.ts、b.ts',
    );
  });
  it('浏览和检索信息包含原始目标', () => {
    expect(
      describeToolAction(call('WebFetch', { url: 'https://example.com/docs' })),
    ).toBe('读取了网页内容：https://example.com/docs');
    expect(
      describeToolAction(
        call('mcp__browser__browser_research', {
          queries: ['React Native', 'Hermes'],
        }),
      ),
    ).toBe('搜索了网页资料：React Native；Hermes');
  });

  it.each([
    '执行了一些代码',
    'ExecuteCode · 执行了一些代码',
    'ExecuteCode：执行了一些代码',
    '  执行了一些代码  ',
  ])('标题 %s 已包含相同调用信息时不提供详情', label => {
    expect(
      toolCallInformation(call('ExecuteCode', { code: 'SECRET_CODE' }), label),
    ).toBeNull();
  });

  it('真实命令不同于行标题时有详情，完全重复时没有', () => {
    const bash = call('Bash', { command: 'adb devices -l' });
    expect(toolCallInformation(bash, '查看连接设备')).toBe(
      '执行了命令：adb devices -l',
    );
    expect(toolCallInformation(bash, '执行了命令：adb devices -l')).toBeNull();
  });
});
