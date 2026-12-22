import { describe, expect, it } from 'vitest';
import { safeReturnPath } from '../shared/safeReturnPath';
import { safeOAuthReturnPath } from './services/oauthState';

const unsafePaths: unknown[] = [
  undefined, null, true, 17, {}, [], ['/' ], '', 'dashboard', '?next=/dashboard', '#section',
  'https://attacker.example.test/path', 'http://attacker.example.test',
  'https://return-path.invalid/dashboard', '//attacker.example.test', '///attacker.example.test',
  'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,example', 'vbscript:example',
  ' javascript:example', '\t//attacker.example.test', ' /dashboard',
  '\\attacker.example.test', '/\\attacker.example.test', '/path\\segment',
  '/\n/attacker.example.test', '/\r/attacker.example.test', '/\t/attacker.example.test',
  '/path\u0000', '/path\u007f', '/path\u0085', '/path\u2028', '/path\u2029',
  '/%2fattacker.example.test', '/%2F%2fattacker.example.test', '/%5cattacker.example.test',
  '/%5C/attacker.example.test', '/%2f%5cattacker.example.test', '/%5c%2fattacker.example.test',
  '/%09/attacker.example.test', '/%0a/attacker.example.test', '/%0D/attacker.example.test',
  '/path%00', '/path%7f', '/path%C2%85', '/path%E2%80%A8', '/path%E2%80%A9',
  '/%252fattacker.example.test', '/%255cattacker.example.test', '/%250d/attacker.example.test',
  '/%25252f%25255cattacker.example.test', '%2Fdashboard', '%2F%2Fattacker.example.test',
  '%6aavascript%3aexample', '/%', '/%2', '/%GG', '/%C0%AF', '/%E0%A4%A',
  '/safe/..//attacker.example.test', '/%2e%2e//attacker.example.test',
  '/path?value=%0d%0aLocation%3A%20https%3A%2F%2Fattacker.example.test',
  '/path#%5cattacker.example.test', '/' + 'a'.repeat(512),
];
const safePaths = [
  '/', '/dashboard', '/artist/adonis', '/team/accept?token=fixture-invite_123-abc',
  '/get-started?ref=fixture-referral', '/workspace?tab=calendar#next',
  '/team/accept?token=fixture%2Btoken%3D&ref=abc%26def',
  '/browse?genre=R%26B&location=New%20York', '/artist/caf%C3%A9',
  '/help?article=team-workspace#members', '/releases/a%2Fb', '/' + 'a'.repeat(511),
];

describe('shared authentication return-path policy', () => {
  it.each(unsafePaths.map((value, index) => ({ value, index })))('rejects unsafe input case $index', ({ value }) => {
    expect(safeReturnPath(value)).toBe('/');
    expect(safeReturnPath(value, '/get-started')).toBe('/get-started');
    expect(safeOAuthReturnPath(value)).toBe('/');
  });

  it.each(safePaths)('preserves internal route without decoding: %s', value => {
    expect(safeReturnPath(value)).toBe(value);
    expect(safeOAuthReturnPath(value)).toBe(value);
    expect(safeReturnPath(safeReturnPath(value))).toBe(value);
  });

  it.each(unsafePaths.filter(value => typeof value === 'string'))('never trusts an unsafe fallback: %s', fallback => {
    expect(safeReturnPath(undefined, fallback as string)).toBe('/');
  });

  it('shares exactly one validator with existing OAuth consumers', () => {
    expect(safeOAuthReturnPath).toBe(safeReturnPath);
  });

  it('rejects excessive nested encoding rather than leaving unchecked layers', () => {
    let value = '/%2fattacker.example.test';
    for (let layer = 0; layer < 12; layer += 1) value = value.replaceAll('%', '%25');
    expect(safeReturnPath(value)).toBe('/');
  });

  it('does not turn encoded data into query delimiters when forwarded once', () => {
    const invite = '/team/accept?token=fixture%2Btoken%3D&ref=abc%26def';
    const forwarded = new URLSearchParams({ returnPath: safeReturnPath(invite) });
    expect(safeReturnPath(forwarded.get('returnPath'))).toBe(invite);
    expect(new URL(invite, 'https://fixture.example.test').searchParams.get('token')).toBe('fixture+token=');
  });
});
