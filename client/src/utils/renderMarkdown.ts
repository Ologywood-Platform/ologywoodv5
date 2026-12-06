/**
 * Shared, DOM-independent Markdown renderer for public posts and admin previews.
 *
 * This is a constrained HTML serializer, not a raw-HTML Markdown parser: only
 * fixed tags/attributes below can be emitted. Every authored text/attribute is
 * escaped at its final sink, and URL attributes are protocol-allowlisted. Do not
 * add raw HTML passthrough or run replacements over already-generated markup.
 * This construction-based sanitization is identical in Node and the browser;
 * DOMPurify's browser-only singleton cannot sanitize in the Node SSR runtime.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(value: string, image: boolean): string | null {
  const url = value.trim();
  // Fail closed on browser URL-parser ambiguities and obfuscated protocols.
  if (!url || /[\u0000-\u0020\u007f-\u009f\\]/.test(url)) return null;
  try {
    const parsed = new URL(url, 'https://markdown.invalid/');
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' &&
        (image || parsed.protocol !== 'mailto:')) return null;
    return url;
  } catch {
    return null;
  }
}

/** Parse source tokens only; generated HTML is never reparsed as Markdown. */
function inline(source: string, depth = 0): string {
  if (depth > 12) return escapeHtml(source);
  let html = '';
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    let match: RegExpMatchArray | null;
    if ((match = rest.match(/^`([^`\n]+)`/))) {
      html += `<code class="bg-gray-100 px-1.5 py-0.5 rounded text-sm text-purple-700">${escapeHtml(match[1])}</code>`;
    } else if ((match = rest.match(/^(!?)\[([^\]\n]*)\]\(([^)\n]*)\)/))) {
      const image = match[1] === '!';
      const url = safeUrl(match[3], image);
      if (!url) {
        html += escapeHtml(match[2]);
      } else if (image) {
        html += `<img src="${escapeHtml(url)}" alt="${escapeHtml(match[2])}" class="rounded-lg my-4 max-w-full" />`;
      } else {
        // Labels stay text: nested links/images must not create invalid HTML.
        html += `<a href="${escapeHtml(url)}" class="text-purple-600 underline hover:text-purple-800" target="_blank" rel="noopener noreferrer">${escapeHtml(match[2])}</a>`;
      }
    } else if ((match = rest.match(/^\*\*(.+?)\*\*/))) {
      html += `<strong>${inline(match[1], depth + 1)}</strong>`;
    } else if ((match = rest.match(/^\*([^*]+)\*/))) {
      html += `<em>${inline(match[1], depth + 1)}</em>`;
    } else {
      html += escapeHtml(source[index]);
      index += 1;
      continue;
    }
    index += match[0].length;
  }
  return html;
}

const tableRow = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
const isTableRow = (line: string) => /^\|.+\|$/.test(line.trim());
const isTableSeparator = (line: string) => /^\|[-: |]+\|$/.test(line.trim());

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;

    if (/^```\w*\s*$/.test(line)) {
      const code: string[] = [];
      while (index + 1 < lines.length && !/^```\s*$/.test(lines[index + 1].trim())) {
        code.push(lines[++index]);
      }
      if (index + 1 < lines.length) index += 1;
      html.push(`<pre class="bg-gray-100 rounded-lg p-4 overflow-x-auto text-sm my-4"><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    if (isTableRow(line) && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      const headers = tableRow(line);
      index += 1;
      const rows: string[][] = [];
      while (index + 1 < lines.length && isTableRow(lines[index + 1])) rows.push(tableRow(lines[++index]));
      html.push('<div class="overflow-x-auto my-6"><table class="min-w-full border-collapse border border-gray-200 text-sm"><thead><tr>' +
        headers.map(cell => `<th class="border border-gray-200 bg-gray-50 px-4 py-2.5 text-left font-semibold text-gray-900">${inline(cell)}</th>`).join('') +
        '</tr></thead><tbody>' + rows.map((row, rowIndex) =>
          `<tr class="${rowIndex % 2 === 0 ? '' : ' bg-gray-50/50'}">` +
          row.map(cell => `<td class="border border-gray-200 px-4 py-2 text-gray-700">${inline(cell)}</td>`).join('') + '</tr>'
        ).join('') + '</tbody></table></div>');
      continue;
    }

    const heading = line.match(/^(#{1,3}) (.+)$/);
    if (heading) {
      const level = heading[1].length;
      const classes = level === 1 ? 'text-3xl font-bold text-gray-900 mt-10 mb-4'
        : level === 2 ? 'text-2xl font-bold text-gray-900 mt-10 mb-4' : 'text-xl font-bold text-gray-900 mt-8 mb-3';
      html.push(`<h${level} class="${classes}">${inline(heading[2])}</h${level}>`);
      continue;
    }
    const quote = line.match(/^> (.+)$/);
    if (quote) {
      html.push(`<blockquote class="border-l-4 border-purple-300 pl-4 italic text-gray-600 my-4">${inline(quote[1])}</blockquote>`);
      continue;
    }
    if (line === '---') {
      html.push('<hr class="my-8 border-gray-200" />');
      continue;
    }
    if (/^(?:- |\d+\. )/.test(line)) {
      const items: string[] = [];
      let item: RegExpMatchArray | null;
      do {
        item = lines[index].trim().match(/^(- |\d+\. )(.+)$/);
        if (!item) break;
        items.push(`<li class="ml-4 ${item[1] === '- ' ? 'list-disc' : 'list-decimal'} text-gray-700">${inline(item[2])}</li>`);
        if (index + 1 >= lines.length || !/^(?:- |\d+\. )(.+)$/.test(lines[index + 1].trim())) break;
        index += 1;
      } while (index < lines.length);
      // Retain the existing list styling, including decimal markers.
      html.push(`<ul class="my-4 space-y-1">${items.join('\n')}</ul>`);
      continue;
    }
    html.push(`<p class="text-gray-700 leading-relaxed mb-4">${inline(line)}</p>`);
  }
  return html.join('\n');
}
