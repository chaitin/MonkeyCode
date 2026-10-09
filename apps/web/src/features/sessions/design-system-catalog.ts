import type { DesignCatalogItem } from '@monkeyai/protocol'
import bundledSystems from '../../../../design-provider/src/catalog/design-systems.json'

type BundledSystem = { id: string; name: string; digest: string; category?: string; description?: string; colors?: string[]; capabilities?: string[] }

const systems = (Array.isArray(bundledSystems) ? bundledSystems : (bundledSystems as { default?: BundledSystem[] }).default ?? []) as BundledSystem[]

export async function loadBundledDesignSystems(): Promise<DesignCatalogItem[]> {
  return systems.map(system => {
    const digest = system.digest
    return {
      ref: { kind: 'design-system' as const, id: system.id, version: `catalog-${digest.slice(7, 19)}`, digest },
      name: system.name,
      description: system.description ?? '',
      category: system.category,
      colors: system.colors,
      capabilities: system.capabilities,
    }
  })
}
