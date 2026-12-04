import { describe, it, expect } from 'vitest';
import { createOAuthState, verifyOAuthState } from './services/oauthState';

describe.runIf(process.env.VALIDATE_SPOTIFY_OAUTH_ROUTES === '1')('Spotify OAuth Routes', () => {
  const BASE_URL = 'http://localhost:3000';

  it('GET /api/auth/spotify should redirect to Spotify consent screen', async () => {
    const response = await fetch(`${BASE_URL}/api/auth/spotify`, {
      redirect: 'manual',
    });

    expect(response.status).toBe(302);
    const location = response.headers.get('location');
    expect(location).toBeTruthy();
    expect(location).toContain('accounts.spotify.com/authorize');
    expect(location).toContain('client_id=');
    expect(location).toContain('redirect_uri=');
    expect(location).toContain('scope=user-read-email');
    expect(location).toContain('response_type=code');
    expect(location).toContain('state=');
    expect(location).toContain('show_dialog=true');
  });

  it('GET /api/auth/spotify should include returnPath in state', async () => {
    const response = await fetch(`${BASE_URL}/api/auth/spotify?returnPath=/dashboard`, {
      redirect: 'manual',
    });

    expect(response.status).toBe(302);
    const location = response.headers.get('location');
    expect(location).toBeTruthy();

    // Extract state from URL
    const url = new URL(location!);
    const state = url.searchParams.get('state');
    expect(state).toBeTruthy();

    // Decode state and verify returnPath
    const decoded = verifyOAuthState(state);
    expect(decoded?.returnPath).toBe('/dashboard');
    expect(decoded?.issuedAt).toBeTypeOf('number');
  });

  it('GET /api/auth/spotify/callback without code should redirect with error', async () => {
    const response = await fetch(`${BASE_URL}/api/auth/spotify/callback?state=${encodeURIComponent(createOAuthState({ returnPath: '/dashboard' }))}`, {
      redirect: 'manual',
    });

    expect(response.status).toBe(302);
    const location = response.headers.get('location');
    expect(location).toContain('oauth_error=NO_CODE');
  });

  it('GET /api/auth/spotify/callback with error param should redirect with that error', async () => {
    const response = await fetch(`${BASE_URL}/api/auth/spotify/callback?state=${encodeURIComponent(createOAuthState({}))}&error=access_denied`, {
      redirect: 'manual',
    });

    expect(response.status).toBe(302);
    const location = response.headers.get('location');
    expect(location).toContain('oauth_error=PROVIDER_DENIED');
  });

  it('GET /api/auth/spotify/callback with invalid code should redirect with error within the bounded provider timeout', async () => {
    const response = await fetch(`${BASE_URL}/api/auth/spotify/callback?state=${encodeURIComponent(createOAuthState({}))}&code=invalid_code_123`, {
      redirect: 'manual',
    });

    expect(response.status).toBe(302);
    const location = response.headers.get('location');
    expect(location).toContain('oauth_error=TOKEN_EXCHANGE_FAILED');
  }, 7_500);
});
