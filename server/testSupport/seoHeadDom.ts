import { vi } from 'vitest';
class Element {
  attributes = new Map<string, string>();
  parentNode: SeoHeadDocument['head'] | null = null;
  constructor(public tagName: string, private owner: SeoHeadDocument) {}
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  getAttribute(key: string) { return this.attributes.get(key) ?? null; }
  removeAttribute(key: string) { this.attributes.delete(key); }
  remove() { this.owner.elements = this.owner.elements.filter(element => element !== this); this.parentNode = null; }
}
export class SeoHeadDocument {
  title = '';
  elements: Element[] = [];
  head = { appendChild: (element: Element) => { element.parentNode = this.head; this.elements.push(element); return element; } };
  createElement(tagName: string) { return new Element(tagName, this); }
  querySelectorAll(selector: string) {
    return this.elements.filter(element => selector.split(',').some(value => {
      const match = value.trim().match(/^(meta|link)\[(\w+)="([^"]+)"\]$/);
      return match && element.tagName === match[1] && element.getAttribute(match[2]) === match[3];
    }));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  meta(name: string) { return this.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute('content'); }
}
export function installSeoHead(pathname = '/', search = '') {
  const head = new SeoHeadDocument();
  vi.stubGlobal('document', head);
  vi.stubGlobal('window', { location: { pathname, search, origin: 'https://preview.manus.computer' } });
  return head;
}
