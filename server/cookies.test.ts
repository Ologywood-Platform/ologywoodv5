import { describe, expect, it } from 'vitest';
import { getOAuthSessionCookieOptions, getSessionCookieOptions } from './_core/cookies';

function requestWith(protocol: string, forwardedProto?: string) {
  return {
    protocol,
    headers: forwardedProto ? { 'x-forwarded-proto': forwardedProto } : {},
  } as any;
}

describe('session cookie options', () => {
  it('keeps ordinary first-party HTTPS sessions SameSite=Lax', () => {
    expect(getSessionCookieOptions(requestWith('https'))).toMatchObject({
      secure: true,
      sameSite: 'lax',
    });
  });

  it('allows application sessions in the cross-site HTTPS Preview frame', () => {
    const req = requestWith('http', 'https');
    req.headers['x-forwarded-host'] = '3000-fixture.manus.computer';
    expect(getSessionCookieOptions(req)).toMatchObject({ secure: true, sameSite: 'none' });
  });

  it('does not infer a Preview exception from a lookalike or ambiguous host', () => {
    for (const host of ['fixture.manus.computer.evil.test', 'fixture.manus.computer,evil.test']) {
      const req = requestWith('http', 'https'); req.headers['x-forwarded-host'] = host;
      expect(getSessionCookieOptions(req)).toMatchObject({ secure: true, sameSite: 'lax' });
    }
  });

  it('uses SameSite=None and Secure for HTTPS OAuth callbacks', () => {
    expect(getOAuthSessionCookieOptions(requestWith('http', 'https'))).toMatchObject({
      secure: true,
      sameSite: 'none',
    });
  });

  it('keeps local HTTP OAuth sessions compatible with development', () => {
    expect(getOAuthSessionCookieOptions(requestWith('http'))).toMatchObject({
      secure: false,
      sameSite: 'lax',
    });
  });
});
