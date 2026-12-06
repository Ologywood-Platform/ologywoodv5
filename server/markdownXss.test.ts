import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderMarkdown } from '../client/src/utils/renderMarkdown';

const blogPost = readFileSync(resolve(process.cwd(), 'client/src/pages/BlogPost.tsx'), 'utf8');
const blogAdmin = readFileSync(resolve(process.cwd(), 'client/src/pages/BlogAdmin.tsx'), 'utf8');

describe('blog Markdown HTML boundary', () => {
  it('escapes authored raw HTML at every text sink while retaining valid Markdown formatting', () => {
    const html = renderMarkdown('# <script>alert("x")</script>\n\n**<img src=x onerror=alert(1)>**\n\n`<iframe src=x>`\n\n```html\n<svg onload=alert(1)>\n```');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).toContain('<strong>&lt;img src=x onerror=alert(1)&gt;</strong>');
    expect(html).toContain('&lt;iframe src=x&gt;</code>');
    expect(html).toContain('&lt;svg onload=alert(1)&gt;</code></pre>');
    expect(html).toMatch(/<h1\b/);
    expect(html).not.toMatch(/<(?:script|img|iframe|svg)\b/i);
  });

  it('emits only allowlisted tags/attributes and refuses executable or obfuscated link/image protocols', () => {
    for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'java\tscript:alert(1)']) {
      const html = renderMarkdown(`[link](${url}) ![image](${url})`);
      expect(html, url).not.toMatch(/<(?:a|img)\b/i);
      expect(html, url).not.toMatch(/<(?:script|iframe|svg|object|embed|form|style)\b/i);
    }
    // HTML attribute entities are decoded once, not recursively. Escaping the
    // authored ampersand leaves a literal relative URL, never javascript:.
    const encoded = renderMarkdown('[entity](java&#115;cript:alert)');
    expect(encoded).toContain('href="java&amp;#115;cript:alert"');
    expect(encoded).not.toContain('href="java&#115;cript:');
    const browserAttribute = encoded.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&');
    expect(new URL(browserAttribute, 'https://www.ologywood.com/').protocol).toBe('https:');
    const html = renderMarkdown('[Safe](https://example.com/?a=1&b=2) ![x" onerror="bad](https://example.com/photo.png)\n\n<div data-secret="value" onclick="bad">raw</div>');
    expect(html).toContain('href="https://example.com/?a=1&amp;b=2"');
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('alt="x&quot; onerror=&quot;bad"');
    expect(html).not.toMatch(/<[^>]+\s(?:onerror|onclick|data-secret)="/i);
    const tags = [...html.matchAll(/<\/?([a-z][a-z0-9]*)\b/gi)].map(match => match[1]);
    expect(tags.every(tag => ['p', 'a', 'img'].includes(tag))).toBe(true);
  });

  it('keeps both public posts and admin previews behind the shared renderer', () => {
    expect(blogPost).toContain('renderMarkdown(post.content)');
    expect(blogAdmin).toContain('renderMarkdown(form.content)');
    expect(blogPost).not.toContain('dangerouslySetInnerHTML={{ __html: post.content }}');
    expect(blogAdmin).not.toContain('dangerouslySetInnerHTML={{ __html: form.content }}');
  });
});
