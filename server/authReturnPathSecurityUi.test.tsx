import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  signup: vi.fn(), login: vi.fn(), setPassword: vi.fn(), forgotPassword: vi.fn(),
  verify: vi.fn(), resend: vi.fn(), navigate: vi.fn(), search: '',
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../client/src/lib/trpc', () => ({ trpc: { auth: {
  signup: { useMutation: () => ({ mutateAsync: f.signup }) },
  login: { useMutation: () => ({ mutateAsync: f.login }) },
  setPassword: { useMutation: () => ({ mutateAsync: f.setPassword }) },
  forgotPassword: { useMutation: () => ({ mutateAsync: f.forgotPassword }) },
  verifyEmail: { useMutation: () => ({ mutateAsync: f.verify }) },
  resendConfirmationEmail: { useMutation: () => ({ mutateAsync: f.resend, isPending: false }) },
} } }));
vi.mock('sonner', () => ({ toast: f.toast }));
vi.mock('wouter', () => ({ useSearch: () => f.search, useLocation: () => ['/verify-email', f.navigate] }));
// Only non-DOM presentation wrappers are replaced. The actual auth components,
// form controls, return-path policy and navigation handlers remain real.
vi.mock('../client/src/components/ui/dialog', async () => {
  const { createElement } = await import('react');
  const wrapper = ({ children }: any) => createElement('div', null, children);
  return { Dialog: wrapper, DialogContent: wrapper, DialogDescription: wrapper,
    DialogHeader: wrapper, DialogTitle: wrapper,
    useDialogComposition: () => ({ isComposing: () => false, setComposing: () => {},
      justEndedComposing: () => false, markCompositionEnd: () => {} }) };
});
vi.mock('../client/src/components/ui/tabs', async () => {
  const { createContext, createElement, useContext } = await import('react');
  const context = createContext<any>({});
  return {
    Tabs: ({ value, onValueChange, children }: any) => createElement(context.Provider, { value: { value, onValueChange } }, children),
    TabsContent: ({ value, children }: any) => useContext(context).value === value ? createElement('div', null, children) : null,
    TabsList: ({ children }: any) => createElement('div', null, children),
    TabsTrigger: ({ value, children }: any) => {
      const tab = useContext(context);
      return createElement('button', { type: 'button', onClick: () => tab.onValueChange(value) }, children);
    },
  };
});

import { QuickSignupModal } from '../client/src/components/QuickSignupModal';
import { VerifyEmail } from '../client/src/pages/VerifyEmail';

let root: ReactTestRenderer | undefined;
let location: { href: string; pathname: string; search: string; reload: ReturnType<typeof vi.fn> };
const onClose = vi.fn();
const onSuccess = vi.fn();
const unsafeReturns = [
  'https://attacker.example.test/phish', '//attacker.example.test/phish',
  'javascript:example', 'data:text/html,example', '/\\attacker.example.test',
  '/%2Fattacker.example.test', '/%255Cattacker.example.test', '/%250a/attacker.example.test',
  '/safe/..//attacker.example.test', '/%GG',
];
const safeInvite = '/team/accept?token=fixture%2Btoken%3D&ref=fixture-referral';
const query = (name: string, value: string) => new URLSearchParams({ [name]: value }).toString();
const text = (node: ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
const button = (label: string) => root!.root.findAllByType('button').find(node => text(node).trim() === label)!;
async function mount(element: React.ReactElement) {
  await act(async () => { root = create(element); });
}
async function mountModal(tab: 'signup' | 'login', returnPath?: string) {
  location.search = returnPath === undefined ? '' : `?${query('redirect', returnPath)}`;
  await mount(<QuickSignupModal isOpen onClose={onClose} onSignupSuccess={onSuccess} defaultTab={tab} />);
}
async function fill(id: string, value: string) {
  await act(async () => root!.root.findAllByType('input').find(node => node.props.id === id)!.props.onChange({ target: { value } }));
}
async function submitLogin() {
  await fill('login-email', 'fixture@example.test');
  await fill('login-password', 'FixturePass123');
  await act(async () => { await root!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
}
async function submitSignup() {
  await fill('signup-name', 'Fixture User');
  await fill('signup-email', 'fixture@example.test');
  await fill('signup-password', 'FixturePass123');
  await fill('signup-confirm-password', 'FixturePass123');
  await act(async () => { await root!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
}
async function click(label: string) {
  const target = button(label);
  expect(target).toBeDefined();
  await act(async () => { target.props.onClick(); });
}
async function mountVerify(returnPath?: string) {
  const params = new URLSearchParams({ token: 'fixture-verification-token' });
  if (returnPath !== undefined) params.set('returnPath', returnPath);
  f.search = `?${params}`;
  await mount(<VerifyEmail />);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  location = { href: 'unchanged', pathname: '/', search: '', reload: vi.fn() };
  vi.stubGlobal('window', { location });
  f.signup.mockResolvedValue({ message: 'Fixture signup', requiresEmailVerification: false });
  f.login.mockResolvedValue({ message: 'Fixture login' });
  f.verify.mockResolvedValue({ success: true, email: 'fixture@example.test' });
  f.search = '';
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('mounted QuickSignupModal auth destinations', () => {
  it.each(unsafeReturns)('login falls back internally for %s', async returnPath => {
    await mountModal('login', returnPath);
    await submitLogin();
    expect(f.login).toHaveBeenCalledWith({ email: 'fixture@example.test', password: 'FixturePass123' });
    expect(location.href).toBe('/');
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it.each(unsafeReturns)('signup falls back internally for %s', async returnPath => {
    await mountModal('signup', returnPath);
    await submitSignup();
    expect(f.signup).toHaveBeenCalledOnce();
    expect(location.href).toBe('/');
  });

  it.each(unsafeReturns)('verification forwarding excludes unsafe return %s', async returnPath => {
    f.signup.mockResolvedValue({ requiresEmailVerification: true });
    await mountModal('signup', returnPath);
    await submitSignup();
    const destination = new URL(location.href, 'https://fixture.example.test');
    expect(destination.pathname).toBe('/verify-email');
    expect(destination.searchParams.get('returnPath')).toBe('/');
    expect(destination.searchParams.get('email')).toBe('fixture@example.test');
  });

  it.each(['signup', 'login'] as const)('preserves a safe invite after %s', async tab => {
    await mountModal(tab, safeInvite);
    await (tab === 'signup' ? submitSignup() : submitLogin());
    expect(location.href).toBe(safeInvite);
  });

  it('preserves a safe encoded invite while forwarding to verification', async () => {
    f.signup.mockResolvedValue({ requiresEmailVerification: true });
    await mountModal('signup', safeInvite);
    await submitSignup();
    expect(new URL(location.href, 'https://fixture.example.test').searchParams.get('returnPath')).toBe(safeInvite);
  });

  it.each(['signup', 'login'] as const)('preserves no-redirect reload behavior after %s', async tab => {
    await mountModal(tab);
    await (tab === 'signup' ? submitSignup() : submitLogin());
    expect(location.href).toBe('unchanged');
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(location.reload).toHaveBeenCalledOnce();
  });

  it('does not navigate when authentication fails', async () => {
    f.login.mockRejectedValue(new Error('Fixture authentication rejected'));
    await mountModal('login', safeInvite);
    await submitLogin();
    expect(location.href).toBe('unchanged');
    expect(f.toast.error).toHaveBeenCalledWith('Fixture authentication rejected');
  });

  it.each([
    ['signup', 'Continue with Google', '/api/auth/google'],
    ['signup', 'Continue with Spotify', '/api/auth/spotify'],
    ['login', 'Sign in with Google', '/api/auth/google'],
    ['login', 'Sign in with Spotify', '/api/auth/spotify'],
  ] as const)('%s %s forwards only safe destinations', async (tab, label, endpoint) => {
    await mountModal(tab, '/%252fattacker.example.test');
    await click(label);
    const destination = new URL(location.href, 'https://fixture.example.test');
    expect(destination.pathname).toBe(endpoint);
    expect(destination.searchParams.get('returnPath')).toBe('/');
    expect(f.login).not.toHaveBeenCalled();
    expect(f.signup).not.toHaveBeenCalled();
  });

  it.each([
    ['signup', 'Continue with Google'], ['signup', 'Continue with Spotify'],
    ['login', 'Sign in with Google'], ['login', 'Sign in with Spotify'],
  ] as const)('%s %s preserves safe invitations', async (tab, label) => {
    await mountModal(tab, safeInvite);
    await click(label);
    expect(new URL(location.href, 'https://fixture.example.test').searchParams.get('returnPath')).toBe(safeInvite);
  });

  it('validates the current-path OAuth fallback when no redirect exists', async () => {
    location.pathname = '//attacker.example.test';
    await mountModal('login');
    await click('Sign in with Google');
    expect(new URL(location.href, 'https://fixture.example.test').searchParams.get('returnPath')).toBe('/');
  });

  it('preserves a current internal referral path for Google without a redirect', async () => {
    await mountModal('login');
    location.pathname = '/get-started';
    location.search = '?ref=fixture-referral';
    await click('Sign in with Google');
    expect(new URL(location.href, 'https://fixture.example.test').searchParams.get('returnPath')).toBe('/get-started?ref=fixture-referral');
  });
});

describe('mounted VerifyEmail destinations', () => {
  it.each(unsafeReturns)('timer and continue button reject unsafe return %s', async returnPath => {
    await mountVerify(returnPath);
    expect(f.verify).toHaveBeenCalledWith({ token: 'fixture-verification-token' });
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(location.href).toBe('/get-started');
    location.href = 'unchanged';
    await click('Continue');
    expect(location.href).toBe('/get-started');
  });

  it('does not double-decode an invitation in either navigation sink', async () => {
    await mountVerify(safeInvite);
    await click('Continue');
    expect(location.href).toBe(safeInvite);
    location.href = 'unchanged';
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(location.href).toBe(safeInvite);
  });

  it('keeps account-setup fallback without a return destination', async () => {
    await mountVerify();
    await click('Continue to Account Setup');
    expect(location.href).toBe('/get-started');
    location.href = 'unchanged';
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(location.href).toBe('/get-started');
  });

  it('does not navigate on failed verification', async () => {
    f.verify.mockResolvedValue({ success: false });
    await mountVerify(safeInvite);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(location.href).toBe('unchanged');
    expect(JSON.stringify(root!.toJSON())).toContain('Verification Failed');
  });
});
