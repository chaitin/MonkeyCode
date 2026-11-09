import type { SettingsConfig } from '../src/api/settings';
import {
  settingsResourceLists,
  groupSettingsResources,
  resourceCounts,
  modelCounts,
} from '../src/lib/settings-resources';

test('home counts match grouped lists, preserve server metadata, and avoid counting compiled experts twice', () => {
  const config = {
    viewRevision: 1,
    display: { tool_summaries: true },
    resourcePreferences: {
      enabled: {},
      tool_states: {},
      connector_bindings: {},
      builtin_tools: {},
    },
    server: {
      experts: [{ id: 'server', name: '系统专家', ownership_type: 'system' }],
      skills: [
        {
          id: 'skill',
          resourceId: 'skill/server/skill',
          name: '分享技能',
          ownership_type: 'user',
          user: { id: 'other', name: '他人' },
        },
      ],
      rules: [],
      connectors: [],
    },
    experts: [{ id: 'local', name: '本机专家', source: 'user' }],
    expertSummaries: [
      { id: 'server', name: '编译副本' },
      { id: 'local', name: '本机副本' },
      { id: 'builtin', name: '内置专家', origin: 'builtin' },
    ],
    skills: [
      { id: 'skill/server/skill', name: '技能副本' },
      { id: 'local-skill', name: '本机技能' },
    ],
    resourceRules: [],
    resourceSkills: [],
  } satisfies SettingsConfig;
  const lists = settingsResourceLists(config);
  expect(lists.experts.map(x => x.id)).toEqual(['server', 'local', 'builtin']);
  expect(resourceCounts(lists.experts, 'me')).toBe('个人 1 / 分享 0 / 系统 2');
  expect(resourceCounts(lists.skills, 'me')).toBe('个人 1 / 分享 1 / 系统 0');
  for (const items of Object.values(lists)) {
    const groups = groupSettingsResources(items, 'me');
    expect(groups.reduce((total, group) => total + group.items.length, 0)).toBe(
      items.length,
    );
  }
  expect(
    modelCounts([
      { ownership: 'user', mine: true },
      { ownership: 'user', mine: false },
      { ownership: 'system', mine: false },
    ]),
  ).toBe('个人 1 / 分享 1 / 系统 1');
});
