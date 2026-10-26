/**
 * [INPUT]: 真实模板列表、生产样式与本地示例数据。
 * [OUTPUT]: 隔离的柱面模板轮播验收页；详情与使用结果均在本页回显。
 * [POS]: 测试夹具，不连接账号、不请求设计资源或调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { DesignCatalogItem, DesignTaskSelection, DesignType } from '@monkeyai/protocol'
import '../src/app/styles.css'

window.monkeyai = createBrowserHost()
const params = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', params.has('dark'))
const { initI18n } = await import('../src/shared/i18n')
await initI18n(params.has('en') ? 'en-US' : 'zh-CN')
const { useSessions } = await import('../src/features/sessions/store')
const { DesignExamples } = await import('../src/features/sessions/DesignTaskPicker')
const names = ['字形实验', '山野来信', '城市漫游', '春日展览', '流动之间', '日常留白', '光影档案', '品牌手册', '声音现场', '自然生长', '未来形态', '新的开始']
const templates: DesignCatalogItem[] = names.map((name, index) => ({
  ref: { kind: 'template', id: `template-${index}`, version: 'release:fixture', digest: `sha256:${'0'.repeat(64)}` },
  name, description: `本地展示样本 ${index + 1}`, examplePrompt: `请参考「${name}」开始创作。`,
  previewUrl: `${location.origin}/test/template-art/${index}.svg?token=fixture`,
}))
useSessions.setState({ designCatalogDetail: async id => templates.find(item => item.ref.id === id)! })
function Preview() {
  const [type, setType] = useState<DesignType>('image')
  const [count, setCount] = useState(12)
  const [loading, setLoading] = useState(false)
  const [value, setValue] = useState<DesignTaskSelection>({ designType: 'image', templateRef: null, designSystemRef: null, mediaModelId: null })
  const [used, setUsed] = useState('')
  return <main style={{ maxWidth: 960, margin: '40px auto', padding: '0 16px' }}>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
      <select aria-label="设计类型" value={type} onChange={event => { setType(event.target.value as DesignType); setValue({ ...value, designType: event.target.value as DesignType }) }}>
        <option value="image">海报</option><option value="prototype">网页</option><option value="slide_deck">演示</option><option value="video">视频</option>
      </select>
      <button onClick={() => setCount(count === 12 ? 1 : 12)}>切换少量模板</button>
      <button onClick={() => setLoading(!loading)}>切换加载</button>
    </div>
    <DesignExamples value={value} onChange={setValue} onUse={item => setUsed(item.ref.id)} loading={loading}
      catalog={{ templates: templates.slice(0, count), designSystems: [], ohMyInspireMcpConnected: true, resourceSource: 'bundled' }} />
    <output data-used>{used}</output>
    <div style={{ height: 1000 }} />
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
