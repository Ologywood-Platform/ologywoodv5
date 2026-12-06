import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '../client/src/utils/renderMarkdown';

afterEach(() => vi.unstubAllGlobals());
describe('DOM-independent Markdown sanitization boundary', () => {
  it('emits the same substantive safe article in Node and with browser globals present', () => {
    const md = '# Heading\n\n**Bold** and *italic* [creator](/browse?page=2&genre=Soul).\n\n![Cover](https://example.invalid/cover.png)\n\n> Quote\n\n- First\n- Second\n\n1. Numbered\n\n---\n\n| Artist | Work |\n| --- | --- |\n| **Soul** | [Read](/blog) |\n\n```js\nconst x = "<script>";\n```';
    const server = renderMarkdown(md);
    vi.stubGlobal('window', {}); vi.stubGlobal('document', {});
    expect(renderMarkdown(md)).toBe(server);
    for (const tag of ['h1', 'strong', 'em', 'a', 'img', 'blockquote', 'ul', 'li', 'hr', 'table', 'thead', 'tbody', 'th', 'td', 'pre', 'code']) expect(server).toContain(`<${tag}`);
    expect(server).toContain('href="/browse?page=2&amp;genre=Soul"');
    expect(server).toContain('&lt;script&gt;');
  });
  it.each([
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)',
    'data:text/html,<svg/onload=alert(1)>', 'vbscript:msgbox(1)', 'file:///etc/passwd',
    'javascript&#58;alert(1)', 'javascript&colon;alert(1)', 'https:\\evil.invalid',
  ])('never emits executable URL attributes for %s', url => {
    const html = renderMarkdown(`[attack](${url})\n![image](${url})`);
    const attrs = [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map(match => match[1]);
    for (const attr of attrs) {
      // Entity-obfuscated schemes are escaped as literal relative paths, not recursively decoded.
      expect(attr).not.toMatch(/^(?:javascript|data|vbscript|file):/i);
      expect(attr).not.toMatch(/&(?!amp;)/);
    }
  });
  it('permits relative/http(s) links and mailto links but never mailto images', () => {
    const html = renderMarkdown('[A](https://example.invalid/a) [B](http://example.invalid) [C](../browse) [D](#section) [Email](mailto:a@example.invalid) ![No](mailto:a@example.invalid)');
    expect(html.match(/<a /g)).toHaveLength(5);
    expect(html).toContain('rel="noopener noreferrer"'); expect(html).not.toContain('<img');
  });
  it.each([
    '<script>alert(1)</script><svg onload=alert(1)>',
    '<img src=x onerror=alert(1)>',
    '![" onerror="alert(1)](https://example.invalid/"onload="alert(1))',
    '[<img src=x onerror=alert(1)>](https://example.invalid)',
    '![cover](https://example.invalid/**boom**?x="&y=1)',
    '| <iframe src=x> | **<script>x</script>** |\n| --- | --- |\n| <input autofocus> | <svg/onload=alert(1)> |',
    '`<img src=x onerror=alert(1)>`\n\n```html\n</code></pre><script>alert(1)</script>\n```',
  ])('escapes hostile authored markup without creating tags or injected attributes: %s', md => {
    const html = renderMarkdown(md);
    expect(html).not.toMatch(/<(?:script|svg|iframe|input|object|style|form)\b/i);
    // Quotes are entity-escaped; formatting syntax inside destinations never becomes tags.
    const tags = html.match(/<[^>]+>/g) || [];
    for (const tag of tags) {
      expect(tag).not.toMatch(/<[^>]+<[^>]*>/);
      // Entity-escaped text such as alt="&quot; onerror=..." stays inside alt;
      // remove literal quoted values before checking real attribute names.
      const attributes = tag.replace(/"[^"]*"/g, '""');
      expect(attributes).not.toMatch(/\s(?:onerror|onload|autofocus|style)=/i);
      const names = [...attributes.matchAll(/\s([^\s=]+)=/g)].map(match => match[1]);
      for (const name of names) expect(['class', 'href', 'src', 'alt', 'target', 'rel']).toContain(name);
    }
  });
  it('keeps code literal, accepts CRLF, and safely closes unterminated code fences', () => {
    const html = renderMarkdown('```js\r\n**not bold**\r\n[not a link](javascript:alert)\r\n<img src=x>');
    expect(html).toContain('**not bold**'); expect(html).not.toContain('<strong>');
    expect(html).toContain('&lt;img src=x&gt;'); expect(html).toMatch(/<\/code><\/pre>$/);
  });
});
