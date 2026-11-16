/**
 * [INPUT]: 依赖 ./types 的 HomeRecommendation。
 * [OUTPUT]: 繁體中文（香港）精選推薦任務。
 * [POS]: 香港用語的推薦文案；不足時由 home-copy 回退簡中。
 */
import type { HomeRecommendation } from "./types";

export const recommendations: readonly HomeRecommendation[] = [
  {
    id: 'weekly-report',
    title: '每週重用嘅週報範本',
    category: '寫作',
    cover: 'report',
    prompt:
      '畀我一份每週重用嘅週報範本：產品經理向直屬上司匯報，包括進展、數據、風險同下週計劃四項，每項配一句填寫例子，全文不超過 400 字，末尾附三條提升可讀性嘅建議。',
  },
  {
    id: 'monthly-review',
    title: '月度總結點寫',
    category: '寫作',
    cover: 'report',
    prompt:
      '幫我寫一份月度工作總結：營運職位，今個月主要搞咗三場活動同一個新渠道測試，按成果、數據、問題、下月計劃四段組織，每段約 150 字，避免堆形容詞。',
  },
  {
    id: 'travel-plan',
    title: '三日兩夜行程規劃',
    category: '旅遊',
    cover: 'travel',
    prompt:
      '規劃一個三日兩夜嘅澳門行程：兩人同行、預算每人六千蚊、偏好步行同小食，每日兩個主要景點加一個後備，附交通方式同用餐建議。',
  },
  {
    id: 'trip-packing',
    title: '出差行李清單',
    category: '旅遊',
    cover: 'travel',
    prompt:
      '幫我列一份四日商務出差嘅行李清單：目的地深圳、十一月、要出席一場正式簡報，分成文件、衣物、電子產品、盥洗四類，每類不超過八項。',
  },
  {
    id: 'data-summary',
    title: '銷售數據摘要',
    category: '數據',
    cover: 'data',
    prompt:
      '幫我將呢份月度銷售數據整理成摘要：先列三個關鍵發現，再畀一段兩百字內嘅結論，最後提出兩個可執行嘅下一步建議。',
  },
  {
    id: 'survey-analysis',
    title: '問卷結果分析',
    category: '數據',
    cover: 'data',
    prompt:
      '設計一個分析問卷結果嘅框架：三百份有效樣本、Likert 五等量表，講明平均數交叉分析、信度檢驗同視覺化圖表嘅選擇理由。',
  },
];