/**
 * [INPUT]: ./types の HomeRecommendation に依存。
 * [OUTPUT]: 日本語のホームおすすめタスク（抜粋）。
 * [POS]: 日本語の推薦文案。不足時は zh-CN にフォールバック。
 */
import type { HomeRecommendation } from "./types";

export const recommendations: readonly HomeRecommendation[] = [
  {
    id: 'weekly-report',
    title: '毎週使える週報テンプレート',
    category: '文章作成',
    cover: 'report',
    prompt:
      '毎週使える週報テンプレートを作ってください：プロダクトマネージャーが直属の上司へ報告する形式で、進捗・数値・リスク・来週の計画の 4 項目を用意し、各項目に記入例を 1 つ添えてください。全体は 400 字以内、最後に読みやすさを高める提案を 3 つ付けてください。',
  },
  {
    id: 'monthly-review',
    title: '月次まとめの書き方',
    category: '文章作成',
    cover: 'report',
    prompt:
      '月次の業務まとめを書いてください：運用職で、今月はイベントを 3 回実施し新しいチャネルを 1 つ試験しました。成果・数値・課題・来月の計画の 4 段落で構成し、各段落は 150 字程度、形容詞の多用は避けてください。',
  },
  {
    id: 'travel-plan',
    title: '2 泊 3 日の旅程作成',
    category: '旅行',
    cover: 'travel',
    prompt:
      '京都への 2 泊 3 日の旅程を計画してください：2 名、1 人あたり 8 万円の予算、徒歩とご当地の食事を優先します。1 日につき主要な観光地を 2 か所と代替候補を 1 か所、移動手段と食事の提案も添えてください。',
  },
  {
    id: 'trip-packing',
    title: '出張の持ち物リスト',
    category: '旅行',
    cover: 'travel',
    prompt:
      '4 日間の出張の持ち物リストを作ってください：目的地は上海、11 月、正式なプレゼンが 1 回あります。書類・衣類・電子機器・洗面用具の 4 分類にし、各分類は 8 点以内にしてください。',
  },
  {
    id: 'data-summary',
    title: '売上データの要約',
    category: 'データ',
    cover: 'data',
    prompt:
      'この月次売上データを要約してください：まず重要な発見を 3 つ挙げ、次に 200 字以内の結論を書き、最後に実行可能な次の一手を 2 つ提案してください。',
  },
  {
    id: 'survey-analysis',
    title: 'アンケート結果の分析',
    category: 'データ',
    cover: 'data',
    prompt:
      'アンケート結果を分析する枠組みを設計してください：有効回答 300 件、5 段階のリッカート尺度です。クロス集計の考え方、信頼性の確認方法、各グラフを選んだ理由を説明してください。',
  },
];