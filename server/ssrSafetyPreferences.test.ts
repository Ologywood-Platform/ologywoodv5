import React, { createElement, StrictMode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useTheme } from '../client/src/contexts/ThemeContext';
import { HelperNotesProvider, useHelperNotes } from '../client/src/contexts/HelperNotesContext';
import OfflineBanner from '../client/src/components/OfflineBanner';

let root: ReactTestRenderer | undefined;
let values: Map<string, string>;
let get: ReturnType<typeof vi.fn>;
let set: ReturnType<typeof vi.fn>;
let classes: Set<string>;
let events: EventTarget;
const renders: string[] = [];
function PreferenceProbe() {
  const theme = useTheme();
  const notes = useHelperNotes();
  const value = `${theme.theme}:${notes.showHelperNotes}`;
  renders.push(value);
  return createElement('button', { onClick: () => { theme.toggleTheme?.(); notes.toggleHelperNotes(); } }, value);
}
function preferences(strict = false) {
  const tree = createElement(ThemeProvider, { switchable: true },
    createElement(HelperNotesProvider, null, createElement(PreferenceProbe)));
  return strict ? createElement(StrictMode, null, tree) : tree;
}
beforeEach(() => {
  renders.length = 0;
  values = new Map([['theme', 'dark'], ['ologywood_helper_notes', 'false']]);
  get = vi.fn((key: string) => values.get(key) ?? null);
  set = vi.fn((key: string, value: string) => values.set(key, value));
  classes = new Set();
  events = new EventTarget();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
function browser(online = false) {
  vi.stubGlobal('localStorage', { getItem: get, setItem: set });
  vi.stubGlobal('document', { documentElement: { classList: { add: (value: string) => classes.add(value), remove: (value: string) => classes.delete(value) } } });
  vi.stubGlobal('navigator', { onLine: online });
  vi.stubGlobal('window', { addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) });
}
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers(); vi.unstubAllGlobals();
});
describe('SSR preference and connectivity safety', () => {
  it('renders identical defaults with no globals or stored opposite preferences, without reading/writing storage', () => {
    const server = renderToStaticMarkup(preferences());
    browser();
    expect(renderToStaticMarkup(preferences())).toBe(server);
    expect(server).toContain('light:true');
    expect(get).not.toHaveBeenCalled(); expect(set).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(createElement(OfflineBanner))).toBe('');
  });
  it.each([false, true])('loads persisted preferences before any write (StrictMode=%s) and keeps toggles working', async strict => {
    browser();
    await act(async () => { root = create(preferences(strict)); });
    expect(renders[0]).toBe('light:true');
    expect(root!.root.findByType('button').children).toEqual(['dark:false']);
    expect(classes.has('dark')).toBe(true);
    expect(set.mock.calls.filter(([key]) => key === 'theme').every(([, value]) => value === 'dark')).toBe(true);
    expect(set.mock.calls.filter(([key]) => key === 'ologywood_helper_notes').every(([, value]) => value === 'false')).toBe(true);
    await act(async () => root!.root.findByType('button').props.onClick());
    expect(root!.root.findByType('button').children).toEqual(['light:true']);
    expect(values.get('theme')).toBe('light'); expect(values.get('ologywood_helper_notes')).toBe('true');
  });
  it('does not read/write a stored theme until switching is enabled', async () => {
    browser();
    const tree = (switchable: boolean) => createElement(ThemeProvider, { switchable }, createElement(PreferenceProbe));
    await act(async () => { root = create(tree(false)); });
    expect(get).not.toHaveBeenCalled(); expect(set).not.toHaveBeenCalled();
    await act(async () => root!.update(tree(true)));
    expect(set.mock.calls.filter(([key]) => key === 'theme').every(([, value]) => value === 'dark')).toBe(true);
  });
  it('rejects invalid persisted themes rather than rendering an invalid value', async () => {
    browser(); values.set('theme', 'not-a-theme');
    await act(async () => { root = create(preferences()); });
    expect(root!.root.findByType('button').children).toEqual(['light:false']);
    expect(values.get('theme')).toBe('light');
  });
  it('fails safely with blocked browser storage', async () => {
    browser();
    get.mockImplementation(() => { throw new Error('storage denied'); });
    set.mockImplementation(() => { throw new Error('storage denied'); });
    await act(async () => { root = create(preferences()); });
    expect(root!.root.findByType('button').children).toEqual(['light:true']);
    await act(async () => root!.root.findByType('button').props.onClick());
    expect(root!.root.findByType('button').children).toEqual(['dark:false']);
  });
  it('detects offline only after mount and handles online/offline events with timer cleanup', async () => {
    browser(); vi.useFakeTimers();
    expect(renderToStaticMarkup(createElement(OfflineBanner))).toBe('');
    await act(async () => { root = create(createElement(OfflineBanner)); });
    expect(JSON.stringify(root!.toJSON())).toContain("You're offline");
    await act(async () => { events.dispatchEvent(new Event('online')); });
    expect(JSON.stringify(root!.toJSON())).toContain('Back online!');
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => { events.dispatchEvent(new Event('offline')); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { events.dispatchEvent(new Event('online')); vi.advanceTimersByTime(3000); });
    expect(root!.toJSON()).toBeNull();
    await act(async () => { events.dispatchEvent(new Event('online')); });
    await act(async () => root!.unmount()); root = undefined;
    expect(vi.getTimerCount()).toBe(0);
  });
});
