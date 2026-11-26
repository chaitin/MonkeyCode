/**
 * [INPUT]: 依赖 Composer / InteractionSheet 组件与主题。
 * [OUTPUT]: 验证输入、发送、停止、禁用态与弹层选项交互。
 * [POS]: M7 交互层回归；按钮状态写错会让用户以为功能坏了。
 * [PROTOCOL]: 组件规格见 docs/IMPLEMENTATION-PLAN.md 13.3。
 */

import React from 'react';
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
import { SettingsScope } from '../src/ui/settings/controls';
import { Dimensions, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import { Composer } from '../src/components/Composer';
import { AttachmentSourceSheet } from '../src/components/AttachmentButton';
import { closeSheet, sheetRequest } from '../src/store/sheets';
import { coveredHeight } from '../src/ui/keyboard';
import { ModelPicker, shortModelName } from '../src/components/ModelPicker';
import {
  AnsweredCard,
  PermissionCard,
  QuestionCard,
} from '../src/components/InteractionSheet';
import type { PermissionRequest, QuestionRequest } from '../src/types';

/**
 * 按 testID 找**可点击**的节点。
 *
 * Pressable 包了一层宿主 View，testID 落在 View 上而 onPress 在组件的 props 里，
 * 所以要同时按 testID 与 onPress 匹配。
 */
function tappable(
  tree: ReactTestRenderer.ReactTestRenderer,
  id: string,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      node.props.testID === id && typeof node.props.onPress === 'function',
  );
}

/** 按 testID 找任意节点（含不可点击的容器与输入框）。 */
function byTestId(
  tree: ReactTestRenderer.ReactTestRenderer,
  id: string,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node => node.props.testID === id && typeof node.type === 'string',
  );
}

async function render(element: React.ReactElement) {
  let tree: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<SettingsScope>{element}</SettingsScope>);
  });
  return tree!;
}

describe('Composer', () => {
  it('交互卡片期间隐藏输入但不丢草稿，恢复时不自动聚焦', async () => {
    const props = { sending: false, onSend: jest.fn(), onCancel: jest.fn() };
    const tree = await render(<Composer {...props} />);
    await ReactTestRenderer.act(async () => {
      byTestId(tree, 'chat-composer-input').props.onChangeText('卡片前的草稿');
      byTestId(tree, 'chat-composer-input').props.onFocus({ nativeEvent: {} });
      tree.update(
        <SettingsScope>
          <Composer {...props} hidden />
        </SettingsScope>,
      );
    });
    expect(byTestId(tree, 'chat-composer-input').props.value).toBe(
      '卡片前的草稿',
    );
    expect(byTestId(tree, 'chat-composer-input').props.editable).toBe(false);
    expect(
      StyleSheet.flatten(byTestId(tree, 'chat-composer').props.style).display,
    ).toBe('none');
    await ReactTestRenderer.act(async () =>
      tree.update(
        <SettingsScope>
          <Composer {...props} />
        </SettingsScope>,
      ),
    );
    expect(byTestId(tree, 'chat-composer-input').props.value).toBe(
      '卡片前的草稿',
    );
    expect(
      StyleSheet.flatten(
        byTestId(tree, 'composer-expanded-actions').props.style,
      ).display,
    ).toBe('none');
    await ReactTestRenderer.act(async () => tree.unmount());
  });
  it('失焦后收起，聚焦不重挂输入框，草稿保留且再次展开可发送', async () => {
    const tree = await render(
      <Composer
        sending={false}
        onSend={jest.fn()}
        onCancel={jest.fn()}
        onOpenActions={jest.fn()}
      />,
    );
    const input = () => byTestId(tree, 'chat-composer-input');
    const actions = () =>
      StyleSheet.flatten(
        byTestId(tree, 'composer-expanded-actions').props.style,
      );
    const nativeInput = input().instance;
    expect(actions().display).toBe('none');
    expect(input().props.placeholder).toBe('继续追问…');
    await ReactTestRenderer.act(async () =>
      input().props.onFocus({ nativeEvent: {} }),
    );
    expect(actions().display).not.toBe('none');
    expect(input().instance).toBe(nativeInput);
    await ReactTestRenderer.act(async () =>
      input().props.onBlur({ nativeEvent: {} }),
    );
    expect(actions().display).toBe('none');
    await ReactTestRenderer.act(async () => {
      input().props.onFocus({ nativeEvent: {} });
      input().props.onChangeText('保留草稿');
    });
    await ReactTestRenderer.act(async () =>
      input().props.onBlur({ nativeEvent: {} }),
    );
    expect(input().props.value).toBe('保留草稿');
    expect(actions().display).toBe('none');
    await ReactTestRenderer.act(async () =>
      input().props.onFocus({ nativeEvent: {} }),
    );
    expect(actions().display).not.toBe('none');
    expect(byTestId(tree, 'chat-send').props.accessibilityState.disabled).toBe(
      false,
    );
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('收起时模型显示品牌图标，展开显示名称，切换布局不重新加载目录', async () => {
    const onLoad = jest.fn();
    const tree = await render(
      <Composer
        sending={false}
        onSend={jest.fn()}
        onCancel={jest.fn()}
        modelControl={
          <ModelPicker
            variant="bar"
            current="model-1"
            loading={false}
            onLoad={onLoad}
            onSelect={jest.fn()}
            models={[
              {
                id: 'model-1',
                displayName: 'GPT-4o',
                upstreamModelId: 'gpt-4o',
                contextWindow: 128000,
                supportsVision: true,
                ownership: 'system',
                source: 'system',
              },
            ]}
          />
        }
      />,
    );
    expect(
      tree.root.findAllByProps({ testID: 'model-icon-openai' }).length,
    ).toBeGreaterThan(0);
    expect(
      tappable(tree, 'model-picker-trigger').props.accessibilityLabel,
    ).toContain('GPT-4o');
    await ReactTestRenderer.act(async () =>
      byTestId(tree, 'chat-composer-input').props.onFocus({ nativeEvent: {} }),
    );
    expect(
      tree.root.findAllByProps({ children: 'GPT-4o' }).length,
    ).toBeGreaterThan(0);
    expect(
      tree.root.findAllByProps({ testID: 'model-icon-openai' }).length,
    ).toBeGreaterThan(0);
    expect(onLoad).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('未聚焦时折叠待发送内容，再次聚焦后恢复完整操作', async () => {
    const tree = await render(
      <Composer
        sending={false}
        hasPendingContent
        onSend={jest.fn()}
        onCancel={jest.fn()}
        attachments={<Text>待发送附件</Text>}
      />,
    );
    expect(
      StyleSheet.flatten(
        byTestId(tree, 'composer-expanded-actions').props.style,
      ).display,
    ).toBe('none');
    await ReactTestRenderer.act(async () =>
      byTestId(tree, 'chat-composer-input').props.onFocus({ nativeEvent: {} }),
    );
    expect(
      StyleSheet.flatten(
        byTestId(tree, 'composer-expanded-actions').props.style,
      ).display,
    ).not.toBe('none');
    expect(
      tree.root.findAllByProps({ children: '待发送附件' }).length,
    ).toBeGreaterThan(0);
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('输入文字后发送回调收到去空白内容', async () => {
    const onSend = jest.fn();
    const tree = await render(
      <Composer sending={false} onSend={onSend} onCancel={jest.fn()} />,
    );

    await ReactTestRenderer.act(async () => {
      byTestId(tree, 'chat-composer-input').props.onChangeText('  你好  ');
    });
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'chat-send').props.onPress();
    });

    expect(onSend).toHaveBeenCalledWith('你好');
  });

  it('发送后清空输入框', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    await ReactTestRenderer.act(async () => {
      byTestId(tree, 'chat-composer-input').props.onChangeText('abc');
    });
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'chat-send').props.onPress();
    });
    expect(byTestId(tree, 'chat-composer-input').props.value).toBe('');
  });

  it('空白内容不触发发送', async () => {
    const onSend = jest.fn();
    const tree = await render(
      <Composer sending={false} onSend={onSend} onCancel={jest.fn()} />,
    );
    await ReactTestRenderer.act(async () => {
      byTestId(tree, 'chat-composer-input').props.onChangeText('   ');
    });
    const send = byTestId(tree, 'chat-send');
    expect(send.props.accessibilityState.disabled).toBe(true);
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'chat-send').props.onPress();
    });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sending 时按钮变成停止，点击调用 onCancel', async () => {
    const onCancel = jest.fn();
    const tree = await render(
      <Composer sending onSend={jest.fn()} onCancel={onCancel} />,
    );

    expect(() => tappable(tree, 'chat-send')).toThrow();
    expect(byTestId(tree, 'chat-stop')).toBeTruthy();
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'chat-stop').props.onPress();
    });
    expect(onCancel).toHaveBeenCalled();
  });

  it('disabled 时输入框不可编辑且显示提示', async () => {
    const tree = await render(
      <Composer
        sending={false}
        disabled
        disabledHint="连接已断开"
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const input = byTestId(tree, 'chat-composer-input');
    expect(input.props.editable).toBe(false);
    expect(input.props.placeholder).toBe('连接已断开');
  });

  it('sending 且输入了内容时出现排队按钮，走同一个发送回调', async () => {
    const onSend = jest.fn();
    const tree = await render(
      <Composer sending onSend={onSend} onCancel={jest.fn()} />,
    );
    // 空白时没有排队按钮：没什么可排的
    expect(() => tappable(tree, 'chat-queue')).toThrow();

    await ReactTestRenderer.act(async () => {
      byTestId(tree, 'chat-composer-input').props.onChangeText('接着改');
    });
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'chat-queue').props.onPress();
    });
    expect(onSend).toHaveBeenCalledWith('接着改');
    // 排队不等于停止：停止按钮仍在
    expect(byTestId(tree, 'chat-stop')).toBeTruthy();
  });

  it('sending 时输入框提示「会排队发送」', async () => {
    const tree = await render(
      <Composer sending onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    expect(byTestId(tree, 'chat-composer-input').props.placeholder).toContain(
      '排队',
    );
  });

  it('收起且有排队消息时，placeholder 说明还有几条在等', async () => {
    const tree = await render(
      <Composer
        sending
        queuedCount={3}
        hasPendingContent
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(byTestId(tree, 'chat-composer-input').props.placeholder).toBe(
      '处理中，3 条消息正在排队，可继续追加',
    );

    // 展开后换成「输入的内容会排队发送」：这时候要讲的是按下去会发生什么
    await ReactTestRenderer.act(async () => {
      byTestId(tree, 'chat-composer-input').props.onFocus();
    });
    expect(byTestId(tree, 'chat-composer-input').props.placeholder).toBe(
      '本轮进行中，输入的内容会排队发送',
    );
  });

  it('只有附件没有排队消息时仍是「查看待发送内容」', async () => {
    const tree = await render(
      <Composer
        sending={false}
        hasPendingContent
        queuedCount={0}
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(byTestId(tree, 'chat-composer-input').props.placeholder).toBe(
      '查看待发送内容…',
    );
  });

  it('模型与权限模式控件内联在工具条里', async () => {
    const tree = await render(
      <Composer
        sending={false}
        modelControl={<Text testID="model-stub">Sonnet 4.5</Text>}
        modeControl={<Text testID="mode-stub">自动</Text>}
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(byTestId(tree, 'composer-model-slot')).toBeTruthy();
    expect(byTestId(tree, 'composer-mode-slot')).toBeTruthy();
    expect(byTestId(tree, 'model-stub').props.children).toBe('Sonnet 4.5');
    expect(byTestId(tree, 'mode-stub').props.children).toBe('自动');
  });

  it('附件按钮回调；引用文件入口已移除', async () => {
    const onOpenActions = jest.fn();
    const tree = await render(
      <Composer
        sending={false}
        onOpenActions={onOpenActions}
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'chat-actions').props.onPress();
    });
    expect(onOpenActions).not.toHaveBeenCalled();
    const request = sheetRequest();
    if (request?.kind !== 'attachment-source') throw new Error('未打开附件面板');
    const close = jest.fn();
    const panel = await render(<AttachmentSourceSheet onChoose={request.onChoose} onClose={close} />);
    await ReactTestRenderer.act(async () => {
      tappable(panel, 'attachment-source-image').props.onPress();
      tappable(panel, 'attachment-source-file').props.onPress();
    });
    expect(onOpenActions).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => panel.unmount());
    expect(onOpenActions).toHaveBeenCalledTimes(1);
    closeSheet();
    expect(onOpenActions).toHaveBeenCalledWith('image');
    // 左下角此前有两个按钮（附件 + 引用），引用那一个已按设计撤掉
    expect(
      tree.root.findAll(node => node.props.testID === 'chat-reference'),
    ).toHaveLength(0);
  });

  it('未传回调时不渲染对应的工具条按钮', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    expect(
      tree.root.findAll(node => node.props.testID === 'chat-actions'),
    ).toHaveLength(0);
    expect(
      tree.root.findAll(node => node.props.testID === 'chat-reference'),
    ).toHaveLength(0);
  });

  it('输入内容后发送按钮才从禁用变为可用', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    expect(byTestId(tree, 'chat-send').props.accessibilityState.disabled).toBe(
      true,
    );
    await ReactTestRenderer.act(async () => {
      byTestId(tree, 'chat-composer-input').props.onChangeText('继续');
    });
    expect(byTestId(tree, 'chat-send').props.accessibilityState.disabled).toBe(
      false,
    );
  });
});

describe('PermissionCard', () => {
  const request: PermissionRequest = {
    rpcId: 1,
    sessionId: 's1',
    requestId: 'r1',
    interactionVersion: 'v1',
    toolCall: { toolCallId: 'tc1', title: '写入 config.json' },
    options: [
      { optionId: 'allow', name: '允许', kind: 'allow_once' },
      { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
    ],
  };

  it('展示标题与全部选项', async () => {
    const tree = await render(
      <PermissionCard
        request={request}
        onAnswer={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(byTestId(tree, 'permission-card')).toBeTruthy();
    expect(byTestId(tree, 'permission-option-allow')).toBeTruthy();
    expect(byTestId(tree, 'permission-option-deny')).toBeTruthy();
  });

  it('点击选项回传 optionId', async () => {
    const onAnswer = jest.fn();
    const tree = await render(
      <PermissionCard
        request={request}
        onAnswer={onAnswer}
        onCancel={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'permission-option-allow').props.onPress();
    });
    expect(onAnswer).toHaveBeenCalledWith('allow');
  });

  it('没有标题时回落到 toolCallId', async () => {
    const tree = await render(
      <PermissionCard
        request={{
          ...request,
          toolCall: { toolCallId: 'tc-fallback', title: undefined },
        }}
        onAnswer={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const texts = tree.root
      .findAllByType('Text' as never)
      .map(node => JSON.stringify(node.props.children));
    expect(texts.join('')).toContain('tc-fallback');
  });
});

describe('QuestionCard', () => {
  const request: QuestionRequest = {
    rpcId: 2,
    sessionId: 's1',
    requestId: 'r2',
    interactionVersion: 'v2',
    questions: [
      {
        header: '范围',
        question: '要改哪些文件？',
        options: [{ label: '全部' }, { label: '仅当前' }],
        multiSelect: false,
      },
    ],
  };

  it('其他回答不能为空，去空白后作为当前问题答案提交', async () => {
    const onAnswer = jest.fn();
    const tree = await render(
      <QuestionCard
        request={request}
        onAnswer={onAnswer}
        onCancel={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () =>
      tappable(tree, 'question-other-0').props.onPress(),
    );
    expect(onAnswer).not.toHaveBeenCalled();
    expect(
      byTestId(tree, 'question-submit').props.accessibilityState.disabled,
    ).toBe(true);
    await ReactTestRenderer.act(async () =>
      byTestId(tree, 'question-other-input-0').props.onChangeText(
        '  只改测试文件  ',
      ),
    );
    await ReactTestRenderer.act(async () =>
      tappable(tree, 'question-submit').props.onPress(),
    );
    expect(onAnswer).toHaveBeenCalledWith([
      {
        header: '范围',
        question: '要改哪些文件？',
        selected: ['只改测试文件'],
      },
    ]);
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('多选支持现有选项和其他回答一起提交，新请求不继承答案', async () => {
    const multi = {
      ...request,
      questions: [{ ...request.questions[0], multiSelect: true }],
    };
    const onAnswer = jest.fn();
    const tree = await render(
      <QuestionCard request={multi} onAnswer={onAnswer} onCancel={jest.fn()} />,
    );
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-0-全部').props.onPress();
      tappable(tree, 'question-other-0').props.onPress();
    });
    await ReactTestRenderer.act(async () =>
      byTestId(tree, 'question-other-input-0').props.onChangeText('新增用例'),
    );
    await ReactTestRenderer.act(async () =>
      tappable(tree, 'question-submit').props.onPress(),
    );
    expect(onAnswer.mock.calls[0][0][0].selected).toEqual(['全部', '新增用例']);
    await ReactTestRenderer.act(async () =>
      tree.update(
        <SettingsScope>
          <QuestionCard
            request={{ ...multi, requestId: '新请求' }}
            onAnswer={onAnswer}
            onCancel={jest.fn()}
          />
        </SettingsScope>,
      ),
    );
    expect(
      tree.root.findAllByProps({ testID: 'question-other-input-0' }),
    ).toHaveLength(0);
    expect(
      byTestId(tree, 'question-submit').props.accessibilityState.disabled,
    ).toBe(true);
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('单题单选：点一下就是答案，不需要再按提交', async () => {
    const onAnswer = jest.fn();
    const tree = await render(
      <QuestionCard
        request={request}
        onAnswer={onAnswer}
        onCancel={jest.fn()}
      />,
    );
    // 只有一道单选题目时不出现提交按钮
    expect(() => byTestId(tree, 'question-submit')).toThrow();

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-0-全部').props.onPress();
    });
    expect(onAnswer).toHaveBeenCalledWith([
      { header: '范围', question: '要改哪些文件？', selected: ['全部'] },
    ]);
  });

  it('多题必须全部回答', async () => {
    const multi: QuestionRequest = {
      ...request,
      questions: [
        request.questions[0],
        {
          header: '风格',
          question: '用哪种？',
          options: [{ label: 'A' }, { label: 'B' }],
          multiSelect: false,
        },
      ],
    };
    const onAnswer = jest.fn();
    const tree = await render(
      <QuestionCard request={multi} onAnswer={onAnswer} onCancel={jest.fn()} />,
    );

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-0-全部').props.onPress();
    });
    // 只答了第一题
    expect(
      byTestId(tree, 'question-submit').props.accessibilityState.disabled,
    ).toBe(true);

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-1-B').props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-submit').props.onPress();
    });

    expect(onAnswer).toHaveBeenCalledWith([
      { header: '范围', question: '要改哪些文件？', selected: ['全部'] },
      { header: '风格', question: '用哪种？', selected: ['B'] },
    ]);
  });

  it('多选题目可以选多项，再点一次取消该项', async () => {
    const multi: QuestionRequest = {
      ...request,
      questions: [
        {
          header: '范围',
          question: '要改哪些？',
          options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
          multiSelect: true,
        },
      ],
    };
    const onAnswer = jest.fn();
    const tree = await render(
      <QuestionCard request={multi} onAnswer={onAnswer} onCancel={jest.fn()} />,
    );

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-0-A').props.onPress();
      tappable(tree, 'question-option-0-B').props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-submit').props.onPress();
    });
    expect(onAnswer).toHaveBeenCalledWith([
      { header: '范围', question: '要改哪些？', selected: ['A', 'B'] },
    ]);

    // 取消 A 之后只剩 B
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-0-A').props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-submit').props.onPress();
    });
    expect(onAnswer).toHaveBeenLastCalledWith([
      { header: '范围', question: '要改哪些？', selected: ['B'] },
    ]);
  });

  it('多选题全取消后退回未作答，提交不可用', async () => {
    const multi: QuestionRequest = {
      ...request,
      questions: [
        {
          header: '范围',
          question: '要改哪些？',
          options: [{ label: 'A' }],
          multiSelect: true,
        },
      ],
    };
    const tree = await render(
      <QuestionCard
        request={multi}
        onAnswer={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-0-A').props.onPress();
    });
    expect(
      byTestId(tree, 'question-submit').props.accessibilityState.disabled,
    ).toBe(false);

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-option-0-A').props.onPress();
    });
    expect(
      byTestId(tree, 'question-submit').props.accessibilityState.disabled,
    ).toBe(true);
  });

  it('点「暂不处理」交回取消', async () => {
    const onCancel = jest.fn();
    const tree = await render(
      <QuestionCard
        request={request}
        onAnswer={jest.fn()}
        onCancel={onCancel}
      />,
    );
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'question-cancel').props.onPress();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('PermissionCard 放弃处理', () => {
  const request: PermissionRequest = {
    rpcId: 1,
    sessionId: 's1',
    requestId: 'r1',
    interactionVersion: 'v1',
    toolCall: { toolCallId: 'tc1', title: '写入 config.json' },
    options: [
      { optionId: 'allow', name: '允许', kind: 'allow_once' },
      { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
    ],
  };

  it('点「暂不处理」交回取消', async () => {
    const onCancel = jest.fn();
    const tree = await render(
      <PermissionCard
        request={request}
        onAnswer={jest.fn()}
        onCancel={onCancel}
      />,
    );
    await ReactTestRenderer.act(async () => {
      tappable(tree, 'permission-cancel').props.onPress();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('「总是允许」额外标注影响范围', async () => {
    const tree = await render(
      <PermissionCard
        request={{
          ...request,
          options: [
            { optionId: 'always', name: '总是允许', kind: 'allow_always' },
          ],
        }}
        onAnswer={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const texts = tree.root
      .findAllByType('Text' as never)
      .map(node => JSON.stringify(node.props.children));
    expect(texts.join('')).toContain('之后不再询问');
  });
});

describe('AnsweredCard', () => {
  it('已回答：把选过的选项留在对话里', async () => {
    const tree = await render(
      <AnsweredCard
        answered={{
          kind: 'question',
          answers: [{ header: '时间分配', selected: ['先交付再说'] }],
        }}
      />,
    );
    const texts = tree.root
      .findAllByType('Text' as never)
      .map(node => JSON.stringify(node.props.children));
    const joined = texts.join('');
    expect(joined).toContain('已回答');
    expect(joined).toContain('时间分配');
    expect(joined).toContain('先交付再说');
  });

  it('已跳过：说明 Agent 会按取消继续', async () => {
    const tree = await render(
      <AnsweredCard answered={{ kind: 'dismissed' }} />,
    );
    const texts = tree.root
      .findAllByType('Text' as never)
      .map(node => JSON.stringify(node.props.children));
    expect(texts.join('')).toContain('已跳过');
  });
});

describe('工具条控件形态', () => {
  it('模型用 bar 形态时显示去掉厂商前缀的短名', () => {
    // 工具条只有 30dp 高，完整名会把发送按钮挤到第二行
    expect(shortModelName('Claude Sonnet 4.5')).toBe('Sonnet 4.5');
    expect(shortModelName('GPT-5.1')).toBe('GPT-5.1');
    // 白名单之外的厂商名原样保留：砍掉首词会得到「480B」这种认不出的名字
    expect(shortModelName('Qwen3-Coder 480B')).toBe('Qwen3-Coder 480B');
    expect(shortModelName('  Claude Opus 4.1 ')).toBe('Opus 4.1');
  });
});

describe('键盘遮挡高度', () => {
  it('三键导航机器上要取 screenY 算出的整段距离，不能只用 height', () => {
    /*
      实测：只按 height 让位会差一截——输入框可见、工具条整条被压在键盘下。
      screenY 是键盘顶边在屏幕上的位置，屏幕高 - screenY 才含导航栏。
    */
    const screen = Dimensions.get('screen').height;
    const covered = coveredHeight({ height: 800, screenY: screen - 880 });
    expect(covered).toBe(880);
  });

  it('screenY 缺失时退回 height', () => {
    expect(coveredHeight({ height: 900 })).toBe(900);
  });

  it('height 更大时取 height（两种口径都不漏）', () => {
    const screen = Dimensions.get('screen').height;
    expect(coveredHeight({ height: 900, screenY: screen - 700 })).toBe(900);
  });

  it('外接键盘等报 0 的情况按收起处理', () => {
    expect(coveredHeight({ height: 0, screenY: 0 })).toBe(0);
    expect(coveredHeight(undefined)).toBe(0);
  });

  it('screenY 异常（负数/NaN）时不影响', () => {
    expect(coveredHeight({ height: 500, screenY: -1 })).toBe(500);
    expect(coveredHeight({ height: 500, screenY: Number.NaN })).toBe(500);
  });
});
