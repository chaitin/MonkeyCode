/** One catalog and ownership classification for settings counts and grouped lists. */
import { resourceCategory } from '@monkeyai/protocol/resource-ownership';
import type { SettingsConfig, SettingsResource } from '../api/settings';
import type { RemoteModel } from '../api/models';
import { t } from '../i18n';

export type ResourcePage = 'experts' | 'skills' | 'rules' | 'connectors';
export type ResourceSource = 'mine' | 'shared' | 'system';
const sources: ResourceSource[] = ['mine', 'shared', 'system'];
/** 用取值函数：常量表会在模块加载时固化文案。 */
const titles: Record<ResourceSource, () => string> = {
  mine: () => t('c4.personal'),
  shared: () => t('c4.share'),
  system: () => t('c4.systemRes'),
};

export function resourceSource(
  item: SettingsResource,
  userId?: string,
): ResourceSource {
  const category = resourceCategory(item, userId);
  return category === 'team' ? 'system' : category;
}

/** Server metadata wins over compiled copies; local definitions remain personal. */
export function settingsResourceLists(
  config: SettingsConfig,
): Record<ResourcePage, SettingsResource[]> {
  const unique = (items: SettingsResource[]) => {
    const seen = new Set<string>();
    return items.filter(item => {
      const key = item.resourceId || item.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  return {
    rules: unique(config.server.rules),
    connectors: unique(config.server.connectors),
    skills: unique([
      ...config.server.skills,
      ...(config.skills || []).map(item => ({
        ...item,
        origin: item.origin || ('local' as const),
      })),
    ]),
    experts: unique([
      ...config.server.experts,
      ...(config.experts || []).map(
        (item): SettingsResource => ({
          ...item,
          origin:
            item.origin ||
            (item.source === 'builtin'
              ? 'builtin'
              : item.source === 'server'
              ? 'server'
              : 'local'),
        }),
      ),
      ...(config.expertSummaries || []),
    ]),
  };
}

export function groupSettingsResources(
  items: SettingsResource[],
  userId?: string,
) {
  return sources.flatMap(source => {
    const members = items.filter(
      item => resourceSource(item, userId) === source,
    );
    return members.length
      ? [{ source, title: titles[source](), items: members }]
      : [];
  });
}

function sourceCounts(items: readonly ResourceSource[]): string {
  return sources
    .map(
      source => `${titles[source]()} ${items.filter(x => x === source).length}`,
    )
    .join(' / ');
}
export function resourceCounts(
  items: SettingsResource[],
  userId?: string,
): string {
  return sourceCounts(items.map(item => resourceSource(item, userId)));
}
export function modelCounts(
  models: Pick<RemoteModel, 'ownership' | 'mine'>[],
): string {
  return sourceCounts(
    models.map(model =>
      model.ownership === 'system' ? 'system' : model.mine ? 'mine' : 'shared',
    ),
  );
}

export function resourceSubtitle(
  item: SettingsResource,
  userId?: string,
): string | undefined {
  return (
    [
      item.description,
      resourceSource(item, userId) === 'shared' && item.user?.name
        ? t('c4.shareFrom', { name: item.user.name })
        : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || undefined
  );
}
