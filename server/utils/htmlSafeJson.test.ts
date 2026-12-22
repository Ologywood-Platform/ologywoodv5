import { describe, expect, it } from 'vitest';
import { htmlSafeJson } from './htmlSafeJson';

const strings = [
  '</script><script type="application/json">fixture</script>',
  '</ScRiPt><p data-fixture="markup">text</p>',
  '</script ><p>fixture</p>',
  '</script\t><p>fixture</p>',
  '<!--<script>fixture</script>-->',
  '<>&"\'\\\n\r\t',
  'café / 日本語 / 🎵 / e\u0301',
  'before\u2028middle\u2029after',
  '/team/accept?token=fixture%2Btoken%3D&ref=abc%26def',
  '/browse?genre=R%26B&location=New%20York',
];

describe('HTML script-sink JSON serialization', () => {
  it.each(strings.map((value, index) => ({ value, index })))('preserves exact data without literal HTML delimiters: case $index', ({ value }) => {
    const serialized = htmlSafeJson(value);
    expect(serialized).not.toMatch(/[<\u2028\u2029]/);
    expect(serialized).not.toMatch(/<\/script/i);
    expect(JSON.parse(serialized)).toBe(value);
  });

  it('uses Unicode escapes rather than HTML entities or URL encoding', () => {
    expect(htmlSafeJson('<\u2028\u2029')).toBe('"\\u003c\\u2028\\u2029"');
    expect(htmlSafeJson('/accept?token=fixture%2Btoken%3D&ref=abc%26def'))
      .toBe(JSON.stringify('/accept?token=fixture%2Btoken%3D&ref=abc%26def'));
  });

  it('escapes object keys and nested values as well as top-level strings', () => {
    const value = { '</script>': ['<!--', { label: '🎵\u2028\u2029', invite: '?token=abc%2Bdef%3D&ref=a%26b' }] };
    const serialized = htmlSafeJson(value);
    expect(serialized).not.toMatch(/[<\u2028\u2029]/);
    expect(JSON.parse(serialized)).toEqual(value);
  });

  it.each([null, true, false, 0, 12.5])('retains JSON primitive semantics: %s', value => {
    expect(JSON.parse(htmlSafeJson(value))).toBe(value);
  });

  it.each([undefined, () => undefined, Symbol('fixture')])('rejects an unsupported top-level JSON value instead of interpolating undefined', value => {
    expect(() => htmlSafeJson(value)).toThrow(TypeError);
  });
});
