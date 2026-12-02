import type { MarkdownInstance } from 'astro';
import type { Locale } from '../i18n/languages';

type Meta = { title: string; seoTitle?: string; summary: string };
const articles = import.meta.glob<MarkdownInstance<Meta>>('../blog/*/*.md', { eager: true });
export const posts = Object.entries(articles)
  .filter(([path]) => path.endsWith('/zh-CN.md'))
  .map(([path, original]) => {
    const slug = path.split('/').slice(-2)[0];
    return { slug, original };
  })
  .sort((a, b) => a.slug.localeCompare(b.slug));

export function readPost(post: typeof posts[number], code: Locale) {
  const translation = articles['../blog/' + post.slug + '/' + code + '.md'];
  const doc = translation ?? post.original;
  return { ...post, ...doc.frontmatter, Content: doc.Content, lang: translation ? code : 'zh-CN' };
}

export const blogRoutes = ['blog/', ...posts.map(({ slug }) => 'blog/' + slug + '/')];
