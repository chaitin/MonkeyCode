/**
 * [INPUT]: depends on HomeRecommendation from ./types.
 * [OUTPUT]: Curated English (US) home recommendations.
 * [POS]: English recommendation copy; falls back to zh-CN when short.
 * [PROTOCOL]: Each item carries every parameter so one request produces a complete result.
 */
import type { HomeRecommendation } from "./types";

export const recommendations: readonly HomeRecommendation[] = [
  {
    id: 'weekly-report',
    title: 'A reusable weekly report template',
    category: 'Writing',
    cover: 'report',
    prompt:
      'Give me a reusable weekly report template: a product manager reporting to their direct manager, with progress, metrics, risks, and next week’s plan. Add one fill-in example per section, keep the whole thing under 400 words, and finish with three suggestions for readability.',
  },
  {
    id: 'monthly-review',
    title: 'How to write a monthly review',
    category: 'Writing',
    cover: 'report',
    prompt:
      'Write a monthly work summary for me: an operations role that ran three campaigns and tested one new channel this month. Organize it into results, metrics, problems, and next month’s plan, about 150 words per section, and avoid piling up adjectives.',
  },
  {
    id: 'travel-plan',
    title: 'A three-day itinerary',
    category: 'Travel',
    cover: 'travel',
    prompt:
      'Plan a three-day, two-night trip to Kyoto for two people on a budget of about 800 USD each, preferring walking and local food. Include two main sights and one backup per day, with transport and meal suggestions.',
  },
  {
    id: 'trip-packing',
    title: 'Business trip packing list',
    category: 'Travel',
    cover: 'travel',
    prompt:
      'Make me a packing list for a four-day business trip: Shanghai in November, including one formal presentation. Group it into documents, clothing, electronics, and toiletries, with no more than eight items per group.',
  },
  {
    id: 'data-summary',
    title: 'Summarize sales data',
    category: 'Data',
    cover: 'data',
    prompt:
      'Turn this monthly sales data into a summary: start with three key findings, add a conclusion under 200 words, and finish with two concrete next steps.',
  },
  {
    id: 'survey-analysis',
    title: 'Analyze survey results',
    category: 'Data',
    cover: 'data',
    prompt:
      'Design a framework for analyzing survey results: 300 valid responses on a five-point Likert scale. Explain the crosstab approach, reliability checks, and why each visualization was chosen.',
  },
];