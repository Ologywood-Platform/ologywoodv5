import superjson from 'superjson';
import { SEO_DEFAULT_IMAGE, SEO_ORIGIN, seoDescription } from '../../shared/seo';
import { jsonLdToScriptTag } from '../utils/jsonLd';
import type { PublicSeoHead } from '../../client/src/ssr/publicTypes';

export const escapeSeoHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export function publicSeoHeadTags(head: PublicSeoHead): string {
  const escape = escapeSeoHtml;
  const title = escape(head.title);
  const description = escape(seoDescription(head.description));
  const image = escape(head.image || SEO_DEFAULT_IMAGE);
  const imageAlt = escape(head.imageAlt || `${head.title} on OlogyWood`);
  const imageType = (head.image || SEO_DEFAULT_IMAGE).includes('/api/og-image/') ? 'image/jpeg' : /\.png(?:\?|$)/i.test(head.image || SEO_DEFAULT_IMAGE) ? 'image/png' : /\.webp(?:\?|$)/i.test(head.image || '') ? 'image/webp' : 'image/jpeg';
  const canonical = head.path ? escape(SEO_ORIGIN + head.path) : undefined;
  const tags = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<meta name="robots" content="${head.noindex ? 'noindex, nofollow' : 'index, follow'}" />`,
    `<meta property="og:type" content="${escape(head.type || 'website')}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:site_name" content="OlogyWood" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:secure_url" content="${image}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:type" content="${imageType}" />`,
    `<meta property="og:image:alt" content="${imageAlt}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    `<meta name="twitter:image:alt" content="${imageAlt}" />`,
    `<meta name="twitter:site" content="@ologywood" />`,
  ];
  if (!head.noindex && head.keywords?.trim()) tags.push(`<meta name="keywords" content="${escape(head.keywords.trim())}" />`);
  if (head.productPriceAmount && /^\d+\.\d{2}$/.test(head.productPriceAmount) && /^[A-Z]{3}$/.test(head.productPriceCurrency || '')) tags.push(`<meta property="product:price:amount" content="${escape(head.productPriceAmount)}" />`, `<meta property="product:price:currency" content="${escape(head.productPriceCurrency!)}" />`);
  if (canonical) tags.push(`<link rel="canonical" href="${canonical}" />`, `<meta property="og:url" content="${canonical}" />`, `<meta name="twitter:url" content="${canonical}" />`);
  if (head.jsonLd) tags.push(jsonLdToScriptTag(head.jsonLd));
  return tags.join('\n');
}

export function composePublicSeoHtml(template: string, head: PublicSeoHead, html = '', state?: unknown) {
  const serialized = state === undefined ? '' : `<script id="public-rq-state">window.__PUBLIC_RQ_STATE__=${JSON.stringify(superjson.serialize(state)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};</script>`;
  // Function replacements preserve authored $$, $&, $` text. State is inserted
  // before the body to avoid replacement matches inside authored HTML.
  return template.replace('</body>', () => `${serialized}</body>`)
    .replace('<!--app-head-->', () => publicSeoHeadTags(head))
    .replace('<!--app-html-->', () => html);
}
