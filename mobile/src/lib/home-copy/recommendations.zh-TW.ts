/**
 * [INPUT]: 依赖 ./types 的 HomeRecommendation。
 * [OUTPUT]: 繁體中文（台灣）精選推薦任務。
 * [POS]: 台灣地區用語的推薦文案；不足時由 home-copy 回退簡中。
 */
import type { HomeRecommendation } from "./types";

export const recommendations: readonly HomeRecommendation[] = [
  {
    id: 'weekly-report',
    title: '每週重複使用的週報範本',
    category: '寫作',
    cover: 'report',
    prompt:
      '給我一份每週重複使用的週報範本：產品經理向直屬主管回報，含進展、數據、風險與下週計畫四項，每項搭配一句填寫範例，全文不超過 400 字，末尾附三條提升可讀性的建議。',
  },
  {
    id: 'monthly-review',
    title: '月度總結怎麼寫',
    category: '寫作',
    cover: 'report',
    prompt:
      '幫我寫一份月度工作總結：營運職位，本月主要辦了三場活動與一個新通路測試，依成果、數據、問題、下月計畫四段組織，每段約 150 字，避免堆疊形容詞。',
  },
  {
    id: 'travel-plan',
    title: '三天兩夜行程規劃',
    category: '旅遊',
    cover: 'travel',
    prompt:
      '規劃一趟三天兩夜的台南行程：兩人同行、預算每人六千元、偏好步行與小吃，每天兩個主要景點加一處備案，附交通方式與用餐建議。',
  },
  {
    id: 'trip-packing',
    title: '出差行李清單',
    category: '旅遊',
    cover: 'travel',
    prompt:
      '幫我列一份四天商務出差的行李清單：目的地上海、十一月、需出席一場正式簡報，分成文件、衣物、電子產品、盥洗四類，每類不超過八項。',
  },
  {
    id: 'data-summary',
    title: '銷售數據摘要',
    category: '資料',
    cover: 'data',
    prompt:
      '幫我把這份月度銷售數據整理成摘要：請先列三個關鍵發現，再給出一段兩百字內的結論，最後提出兩個可執行的下一步建議。',
  },
  {
    id: 'survey-analysis',
    title: '問卷結果分析',
    category: '資料',
    cover: 'data',
    prompt:
      '設計一份分析問卷結果的框架：三百份有效樣本、Likert 五等量表，說明月意交叉分析、信度檢驗與視覺化圖表的選擇理由。',
  },
];