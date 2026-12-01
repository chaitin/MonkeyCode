/**
 * [INPUT]: 依赖真实审核记录页、合成的本人申请和分页查询替身。
 * [OUTPUT]: 验证六类审核记录、知识库授权、撤回、翻页、账号切换和迟到响应。
 * [POS]: 手机端无执行设备时查看资源审核的界面回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { ResourceReviewsScreen } from '../src/screens/ResourceReviewsScreen';
import { ReviewFeedback } from '../src/ui/settings/ReviewFeedback';
import { SettingsPage } from '../src/ui/settings/SettingsPage';
import { SettingsRow } from '../src/ui/settings/SettingsRow';
import { MissingDraftRows, usePersonalInventory } from '../src/ui/settings/ResourceDrafts';
import { SettingsInput } from '../src/ui/settings/controls';
import { readEditableDraft, saveEditableDraft, readPersonalInventory, readReviews } from '../src/api/resource-reviews';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest'));
let mockAccount = 'account';
const mockListeners = new Set<() => void>();
jest.mock('../src/auth/session', () => ({ auth: { onChange: (fn: () => void) => {
  mockListeners.add(fn);
  return () => mockListeners.delete(fn);
} } }));
jest.mock('../src/api/settings', () => ({ accountIdentity: () => mockAccount, readMemberResourcePolicy: async () => null }));
jest.mock('../src/api/resource-reviews', () => ({ readEditableDraft: jest.fn(), saveEditableDraft: jest.fn(), readReviews: jest.fn(), readPersonalInventory: jest.fn(), reviewPageSize: 20 }));

test('设置页按资源读取审核记录，保留逐项权限与撤回结果', async () => {
  const records = ['model', 'expert', 'rule', 'skill', 'connector', 'kb'].map(kind => ({
    id: 'request-' + kind, kind, resourceId: kind, name: 'name-' + kind, status: 'rejected', action: 'share',
    reason: '请修改分享范围', waiting: false, targets: kind === 'kb'
      ? [{ type: kind, id: kind, subject_type: 'user', subject_id: 'recipient', access_level: 'read_write', withdrawn: true }] : [],
  }));
  (readReviews as jest.Mock).mockResolvedValueOnce({ items: records, total: 21 })
    .mockResolvedValueOnce({ items: [], total: 0, unsupported: true });
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => { tree = ReactTestRenderer.create(<ResourceReviewsScreen onBack={() => {}} />); });
  const rows = () => tree.root.findAllByType(SettingsRow).map(row => row.props);
  const feedback = tree.root.findAllByType(ReviewFeedback);
  for (const record of records) {
    expect(rows()).toContainEqual(expect.objectContaining({ label: record.name }));
    expect(feedback.map(item => item.props)).toContainEqual(expect.objectContaining({ status: 'rejected', reason: record.reason, ticket: record.id }));
  }
  expect(rows()).toContainEqual(expect.objectContaining({ label: '用户 · recipient', subtitle: '申请权限 · 可编辑 · 已撤销' }));
  await act(async () => { rows().find(row => row.label === '下一页')!.onPress(); });
  expect(readReviews).toHaveBeenLastCalledWith('account', 2, expect.anything());
  expect(rows()).toContainEqual(expect.objectContaining({ label: '当前服务端不支持查看审核记录。' }));
  await act(async () => tree.unmount());
});


test('切换账号时立即清除旧清单，迟到的本人资源响应不能覆盖新账号', async () => {
  const item = { id: 'skill', name: '新账号的技能', status: null, effective: true, reason: '', approvalId: null };
  let finishOld!: (items: typeof item[]) => void;
  (readPersonalInventory as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockResolvedValueOnce([item]);
  function PersonalSkills() {
    const reviews = usePersonalInventory('skill');
    return <SettingsPage title="技能" backTestID="skills-back" onBack={() => {}}><MissingDraftRows reviews={reviews} catalogIds={new Set()} /></SettingsPage>;
  }
  let tree!: ReactTestRenderer.ReactTestRenderer;
  try {
    await act(async () => { tree = ReactTestRenderer.create(<PersonalSkills />); });
    await act(async () => { mockAccount = 'next'; mockListeners.forEach(notify => notify()); });
    await act(async () => { finishOld([{ ...item, name: '旧账号的技能' }]); });
    const rows = tree.root.findAllByType(SettingsRow).map(row => row.props);
    expect(rows).toEqual([expect.objectContaining({ label: '新账号的技能', subtitle: '已发布' })]);
    expect(readPersonalInventory).toHaveBeenLastCalledWith('next', 'skill', expect.anything());
  } finally {
    await act(async () => tree.unmount());
    mockAccount = 'account';
  }
});

test('从审核记录修改知识库简介后，按原审核单仅提交修改字段', async () => {
  const target = { kind: 'kb', id: 'kb', approvalId: 'first' };
  const record = { kind: 'kb', resourceId: 'kb', id: 'first', name: '新名称', status: 'rejected', reason: '请补充出处', action: 'create', targets: [] };
  const detail = { status: 'rejected', reason: '请补充出处', effective: false, fields: [{ key: 'name', value: '新名称' }, { key: 'description', value: '' }], etag: null };
  (readReviews as jest.Mock).mockResolvedValue({ items: [record], total: 1 });
  (readEditableDraft as jest.Mock).mockResolvedValue(detail);
  (saveEditableDraft as jest.Mock).mockResolvedValue({ id: 'kb', approval_id: 'next' });
  let tree!: ReactTestRenderer.ReactTestRenderer;
  try {
    await act(async () => { tree = ReactTestRenderer.create(<ResourceReviewsScreen onBack={() => {}} />); });
    await act(async () => { tree.root.findAllByType(SettingsRow).find(row => row.props.onPress)!.props.onPress(); });
    expect(tree.root.findAllByType(ReviewFeedback).map(panel => panel.props.reason)).toContain('请补充出处');
    const inputs = tree.root.findAllByType(SettingsInput);
    expect(inputs.map(field => field.props.value)).toEqual(['新名称', '']);
    await act(async () => { inputs[1]!.props.onChangeText('新简介'); });
    await act(async () => { await tree.root.findAllByType(SettingsPage).find(page => page.props.backTestID === 'draft-edit-back')!.props.footer.props.onPress(); });
    expect(saveEditableDraft).toHaveBeenCalledWith('account', target, detail, { description: '新简介' });
    expect(tree.root.findAllByType(SettingsInput)).toHaveLength(0);
  } finally { await act(async () => tree.unmount()); }
});
