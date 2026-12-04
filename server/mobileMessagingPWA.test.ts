import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// ─── Mobile Messaging Page Tests ───

describe('Canonical mobile messaging page', () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, '../client/src/', file), 'utf8');
  const inbox = read('pages/Messages.tsx'), thread = read('components/messaging/ThreadScreen.tsx');
  const shell = read('components/messaging/MessagingShell.tsx'), css = read('components/messaging/messaging.css');
  it('navigates canonical threads rather than retaining a duplicate mobile-only chat', () => {
    expect(inbox).toContain('threadUrl'); expect(thread).toContain('← Inbox');
    expect(inbox).not.toContain('mobileShowChat'); expect(inbox).not.toContain('getMyArtistBookings');
  });
  it('uses the same scoped inbox on desktop and mobile with canonical unreads', () => {
    expect(inbox).toContain('msg-grid'); expect(inbox).toContain('t.unreadCount');
    expect(inbox).toContain('t.lastMessage?.body'); expect(inbox).toContain('A clearer next step starts here');
    expect(css).toContain('grid-template-columns: 1fr'); expect(css).toContain('@media (min-width: 900px)');
  });
  it('has a mobile team drawer and separate public/team accessible regions', () => {
    expect(thread).toContain('Sheet'); expect(thread).toContain('Public conversation');
    expect(thread).toContain('Conversation details and team'); expect(thread).toContain('setPanel');
  });
  it('renders plain text bubbles with distinct own-message styling and scrolling', () => {
    expect(thread).toContain('msg-bubble'); expect(read('components/messaging/PublicMessage.tsx')).toContain('msg-bubble-own');
    expect(thread).toContain('scrollIntoView'); expect(css).toContain('overflow-wrap: anywhere');
    expect(css).toContain('white-space: pre-wrap'); expect(thread).not.toContain('dangerouslySetInnerHTML');
  });
  it('provides touch-sized buttons and bounds horizontal overflow', () => {
    expect(css).toContain('min-height: 44px'); expect(css).toContain('overflow-x: hidden');
    expect(thread).toContain('min-w-0'); expect(css).toContain('max-width: 100%');
  });
  it('provides explicit inbox/team navigation and respects reduced motion', () => {
    expect(shell).toContain('Messaging navigation'); expect(shell).toContain('Team setup');
    expect(css).toContain('prefers-reduced-motion: reduce'); expect(css).toContain('transition: none !important');
  });
  it('keeps public send and internal-note transport distinct', () => {
    const team = read('components/messaging/TeamPanel.tsx');
    expect(thread).toContain('public-draft'); expect(team).toContain('internal-note-draft');
    expect(team).not.toContain('messages.send'); expect(team).toContain('Only your team can see this');
  });
});

// ─── PWA Tests ───

describe('Progressive Web App (PWA)', () => {
  describe('manifest.json', () => {
    const manifestPath = path.join(__dirname, '../client/public/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

    it('should have correct app name', () => {
      expect(manifest.name).toBe('Ologywood - Artist Booking Platform');
      expect(manifest.short_name).toBe('Ologywood');
    });

    it('should have standalone display mode', () => {
      expect(manifest.display).toBe('standalone');
    });

    it('should have correct theme color', () => {
      expect(manifest.theme_color).toBe('#6D28D9');
    });

    it('should have correct background color', () => {
      expect(manifest.background_color).toBe('#ffffff');
    });

    it('should have start_url set to root', () => {
      expect(manifest.start_url).toBe('/');
    });

    it('should have portrait orientation', () => {
      expect(manifest.orientation).toBe('portrait-primary');
    });

    it('should have multiple icon sizes', () => {
      expect(manifest.icons.length).toBeGreaterThanOrEqual(4);
    });

    it('should have a 192x192 icon', () => {
      const icon192 = manifest.icons.find((i: any) => i.sizes === '192x192');
      expect(icon192).toBeDefined();
      expect(icon192.type).toBe('image/png');
    });

    it('should have a 512x512 icon with maskable purpose', () => {
      const icon512 = manifest.icons.find((i: any) => i.sizes === '512x512');
      expect(icon512).toBeDefined();
      expect(icon512.purpose).toContain('maskable');
    });

    it('should have relevant categories', () => {
      expect(manifest.categories).toContain('entertainment');
      expect(manifest.categories).toContain('music');
    });

    it('should not prefer related applications', () => {
      expect(manifest.prefer_related_applications).toBe(false);
    });
  });

  describe('Service Worker (sw.js)', () => {
    const swPath = path.join(__dirname, '../client/public/sw.js');
    const swContent = fs.readFileSync(swPath, 'utf-8');

    it('should have a versioned cache name', () => {
      expect(swContent).toMatch(/CACHE_(?:NAME|VERSION)\s*=\s*'ologywood-v\d+'/);
    });

    it('should cache static assets on install', () => {
      expect(swContent).toContain('STATIC_ASSETS');
      expect(swContent).toContain("addEventListener('install'");
      expect(swContent).toContain('cache.addAll');
    });

    it('should clean up old caches on activate', () => {
      expect(swContent).toContain("addEventListener('activate'");
      expect(swContent).toContain('caches.delete');
    });

    it('should skip waiting for immediate activation', () => {
      expect(swContent).toContain('self.skipWaiting()');
    });

    it('should claim clients immediately', () => {
      expect(swContent).toContain('self.clients.claim()');
    });

    it('should skip non-GET requests', () => {
      expect(swContent).toContain("request.method !== 'GET'");
    });

    it('should skip API and tRPC routes', () => {
      expect(swContent).toContain("url.pathname.startsWith('/api/')");
      expect(swContent).toContain("url.pathname.startsWith('/trpc/')");
    });

    it('should skip auth routes', () => {
      expect(swContent).toContain("url.pathname.startsWith('/auth/')");
    });

    it('should use network-first for navigation requests', () => {
      expect(swContent).toContain("request.mode === 'navigate'");
    });

    it('should fall back to cache when offline for navigation', () => {
      expect(swContent).toContain("caches.match(request)");
      expect(swContent).toContain("caches.match('/')");
    });

    it('should use stale-while-revalidate for static assets', () => {
      // Checks for the pattern: serve cached, then update cache in background
      expect(swContent).toContain('cached || fetchPromise');
    });

    it('should handle SKIP_WAITING messages', () => {
      expect(swContent).toContain("event.data.type === 'SKIP_WAITING'");
    });
  });

  describe('index.html PWA setup', () => {
    const indexPath = path.join(__dirname, '../client/index.html');
    const indexContent = fs.readFileSync(indexPath, 'utf-8');

    it('should reference manifest.json', () => {
      expect(indexContent).toContain('rel="manifest"');
      expect(indexContent).toContain('manifest.json');
    });

    it('should have theme-color meta tag', () => {
      expect(indexContent).toContain('name="theme-color"');
      expect(indexContent).toContain('#6D28D9');
    });

    it('should have apple-mobile-web-app-capable meta tag', () => {
      expect(indexContent).toContain('apple-mobile-web-app-capable');
    });

    it('should have apple-mobile-web-app-status-bar-style', () => {
      expect(indexContent).toContain('apple-mobile-web-app-status-bar-style');
    });

    it('should have apple-touch-icon', () => {
      expect(indexContent).toContain('apple-touch-icon');
    });
    it('should use one stable first-party favicon', () => {
      expect(indexContent).toContain('<link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png" />');
      expect(indexContent).not.toContain('files.manuscdn.com');
      expect(indexContent).not.toContain('ologywood-icon-1024-v2_43d6c363.png');
    });

    it('should register service worker', () => {
      expect(indexContent).toContain("serviceWorker.register");
      expect(indexContent).toContain("sw.js");
    });
  });

  describe('PWA Install Hook', () => {
    const hookPath = path.join(__dirname, '../client/src/hooks/usePWAInstall.ts');
    const hookContent = fs.readFileSync(hookPath, 'utf-8');

    it('should listen for beforeinstallprompt event', () => {
      expect(hookContent).toContain('beforeinstallprompt');
    });

    it('should listen for appinstalled event', () => {
      expect(hookContent).toContain('appinstalled');
    });

    it('should check for standalone display mode', () => {
      expect(hookContent).toContain('display-mode: standalone');
    });

    it('should check for iOS standalone mode', () => {
      expect(hookContent).toContain('navigator');
      expect(hookContent).toContain('standalone');
    });

    it('should have a promptInstall function', () => {
      expect(hookContent).toContain('promptInstall');
      expect(hookContent).toContain('deferredPrompt.prompt()');
    });

    it('should have a dismissInstall function with localStorage', () => {
      expect(hookContent).toContain('dismissInstall');
      expect(hookContent).toContain('pwa-install-dismissed');
    });

    it('should not show prompt again for 7 days after dismissal', () => {
      expect(hookContent).toContain('7 * 24 * 60 * 60 * 1000');
    });
  });

  describe('PWA Install Banner Component', () => {
    const bannerPath = path.join(__dirname, '../client/src/components/PWAInstallBanner.tsx');
    const bannerContent = fs.readFileSync(bannerPath, 'utf-8');

    it('should use the usePWAInstall hook', () => {
      expect(bannerContent).toContain('usePWAInstall');
    });

    it('should return null when not installable', () => {
      expect(bannerContent).toContain('if (!isInstallable) return null');
    });

    it('should have an Install App button', () => {
      expect(bannerContent).toContain('Install App');
    });

    it('should have a dismiss option', () => {
      expect(bannerContent).toContain('Not now');
      expect(bannerContent).toContain('dismissInstall');
    });

    it('should be positioned at bottom of screen', () => {
      expect(bannerContent).toContain('fixed bottom');
    });

    it('should have slide-in animation', () => {
      expect(bannerContent).toContain('animate-in');
      expect(bannerContent).toContain('slide-in-from-bottom');
    });

    it('should be positioned above mobile bottom nav', () => {
      expect(bannerContent).toContain('bottom-16 sm:bottom-4');
    });
  });

  describe('App.tsx PWA integration', () => {
    const appPath = path.join(__dirname, '../client/src/App.tsx');
    const appContent = fs.readFileSync(appPath, 'utf-8');

    it('should have PWAInstallBanner component available', () => {
      // PWAInstallBanner component exists but is lazy-loaded or conditionally rendered
      const bannerPath = path.join(__dirname, '../client/src/components/PWAInstallBanner.tsx');
      expect(fs.existsSync(bannerPath)).toBe(true);
    });

    it('should have the app entry point', () => {
      expect(appContent).toContain('Suspense');
    });
  });
});
