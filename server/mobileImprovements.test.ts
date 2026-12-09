import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const clientDir = path.join(__dirname, '..', 'client', 'src');

describe('Sticky Booking Bar', () => {
  const stickyBarPath = path.join(clientDir, 'components', 'StickyBookingBar.tsx');
  const artistProfilePath = path.join(clientDir, 'pages', 'ArtistProfile.tsx');

  it('StickyBookingBar component file exists', () => {
    expect(fs.existsSync(stickyBarPath)).toBe(true);
  });

  it('StickyBookingBar accepts required props', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toContain('artistName');
    expect(src).not.toContain('feeRangeMin');
    expect(src).not.toContain('feeRangeMax');
    expect(src).toContain('onBookClick');
    expect(src).toContain('heroRef');
  });

  it('StickyBookingBar is only visible on mobile (sm:hidden)', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toContain('sm:hidden');
  });

  it('StickyBookingBar uses IntersectionObserver or scroll listener', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toMatch(/scroll|IntersectionObserver|getBoundingClientRect/);
  });

  it('StickyBookingBar has smooth show/hide animation', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toMatch(/transition|translate-y/);
  });

  it('StickyBookingBar shows Request Booking button', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toContain('Request Booking');
  });

  it('StickyBookingBar requests booking details without exposing pricing', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toContain('Request booking details and pricing');
    expect(src).not.toContain('feeText');
    expect(src).not.toContain('DollarSign');
  });

  it('ArtistProfile imports StickyBookingBar', () => {
    const src = fs.readFileSync(artistProfilePath, 'utf-8');
    expect(src).toContain("import { StickyBookingBar }");
  });

  it('ArtistProfile has heroRef for scroll detection', () => {
    const src = fs.readFileSync(artistProfilePath, 'utf-8');
    expect(src).toContain('heroRef');
    expect(src).toContain('useRef');
  });

  it('ArtistProfile renders StickyBookingBar with correct props', () => {
    const src = fs.readFileSync(artistProfilePath, 'utf-8');
    expect(src).toContain('<StickyBookingBar');
    expect(src).toContain('heroRef={heroRef}');
    expect(src).toContain('onBookClick');
  });

  it('StickyBookingBar opens booking dialog on click', () => {
    const src = fs.readFileSync(artistProfilePath, 'utf-8');
    expect(src).toContain('setBookingDialogOpen(true)');
  });

  it('StickyBookingBar has fixed positioning at bottom', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toContain('fixed');
    expect(src).toContain('bottom-0');
  });

  it('StickyBookingBar has backdrop blur for visual quality', () => {
    const src = fs.readFileSync(stickyBarPath, 'utf-8');
    expect(src).toContain('backdrop-blur');
  });
});

describe('Mobile Dashboard Bottom Navigation', () => {
  const mobileNavPath = path.join(clientDir, 'components', 'MobileBottomNav.tsx');
  const dashboardPath = path.join(clientDir, 'pages', 'ArtistDashboardV3.tsx');
  const ecosystemNavPath = path.join(clientDir, 'lib', 'ecosystemNavigation.ts');

  it('MobileBottomNav component file exists', () => {
    expect(fs.existsSync(mobileNavPath)).toBe(true);
  });

  it('MobileBottomNav supports dashboard mode', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain("mode");
    expect(src).toContain("dashboard");
  });

  it('MobileBottomNav uses the authoritative canonical destination list', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain('CORE_DESTINATIONS.map');
    expect(src).toContain('LayoutDashboard');
    expect(src).toContain('grid-cols-6');
  });

  it('MobileBottomNav has all six core destinations', () => {
    const src = fs.readFileSync(ecosystemNavPath, 'utf-8');
    for (const label of ['Discover', 'Experiences', 'Shop', 'Community', 'My Ology', 'Workspace']) {
      expect(src).toContain(`label: '${label}'`);
    }
  });

  it('MobileBottomNav is only visible below the desktop breakpoint', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain('lg:hidden');
  });

  it('MobileBottomNav has fixed positioning at bottom', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain('fixed bottom-0');
  });

  it('MobileBottomNav highlights active tab', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain('aria-current');
    expect(src).toContain('text-purple-700 dark:text-purple-300');
  });

  it('MobileBottomNav has backdrop blur', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain('backdrop-blur');
  });

  it('ArtistDashboardV3 imports MobileBottomNav', () => {
    const src = fs.readFileSync(dashboardPath, 'utf-8');
    expect(src).toContain("import { MobileBottomNav }");
  });

  it('ArtistDashboardV3 renders MobileBottomNav in dashboard mode', () => {
    const src = fs.readFileSync(dashboardPath, 'utf-8');
    expect(src).toContain('<MobileBottomNav mode="dashboard"');
  });

  it('ArtistDashboardV3 retains its quick-actions anchor for internal dashboard use', () => {
    const src = fs.readFileSync(dashboardPath, 'utf-8');
    expect(src).toContain('id="quick-actions"');
  });

  it('MobileBottomNav navigates each canonical destination directly', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain('onClick={() => navigate(item.href)}');
    expect(src).not.toContain("getElementById('quick-actions')");
  });

  it('MobileBottomNav includes spacer div to prevent content overlap', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain('h-20 lg:hidden');
  });

  it('MobileBottomNav public and dashboard modes share one global destination model', () => {
    const src = fs.readFileSync(mobileNavPath, 'utf-8');
    expect(src).toContain("mode: _mode = 'public'");
    expect(src).toContain('role-specific destinations now belong inside Workspace');
    expect(src).not.toContain('dashboardNavItems');
  });
});

describe('Pull-to-Refresh on Browse Pages', () => {
  const hookPath = path.join(clientDir, 'hooks', 'usePullToRefresh.tsx');
  const browsePath = path.join(clientDir, 'pages', 'Browse.tsx');
  const venueBrowsePath = path.join(clientDir, 'pages', 'VenueBrowse.tsx');

  it('usePullToRefresh hook file exists', () => {
    expect(fs.existsSync(hookPath)).toBe(true);
  });

  it('usePullToRefresh accepts onRefresh callback', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('onRefresh');
  });

  it('usePullToRefresh has configurable threshold', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('threshold');
  });

  it('usePullToRefresh has configurable maxPull', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('maxPull');
  });

  it('usePullToRefresh returns PullIndicator component', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('PullIndicator');
  });

  it('usePullToRefresh returns isRefreshing state', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('isRefreshing');
  });

  it('usePullToRefresh handles touch events', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('touchstart');
    expect(src).toContain('touchmove');
    expect(src).toContain('touchend');
  });

  it('usePullToRefresh only activates at top of page', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toMatch(/scrollY|scrollTop/);
  });

  it('usePullToRefresh applies resistance curve for natural feel', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('Math.min');
    expect(src).toContain('* 0.5');
  });

  it('usePullToRefresh PullIndicator shows progress states', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('Refreshing...');
    expect(src).toContain('Release to refresh');
    expect(src).toContain('Pull to refresh');
  });

  it('usePullToRefresh PullIndicator has spinner animation', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('animate-spin');
  });

  it('usePullToRefresh PullIndicator is only visible on mobile (sm:hidden)', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('sm:hidden');
  });

  it('usePullToRefresh has mobileOnly option', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('mobileOnly');
  });

  it('usePullToRefresh cleans up event listeners', () => {
    const src = fs.readFileSync(hookPath, 'utf-8');
    expect(src).toContain('removeEventListener');
  });

  it('Browse page imports usePullToRefresh', () => {
    const src = fs.readFileSync(browsePath, 'utf-8');
    expect(src).toContain("import { usePullToRefresh }");
  });

  it('Browse page uses PullIndicator', () => {
    const src = fs.readFileSync(browsePath, 'utf-8');
    expect(src).toContain('<PullIndicator');
  });

  it('Browse page refreshes artist data on pull', () => {
    const src = fs.readFileSync(browsePath, 'utf-8');
    expect(src).toContain('refetchArtists');
  });

  it('VenueBrowse page imports usePullToRefresh', () => {
    const src = fs.readFileSync(venueBrowsePath, 'utf-8');
    expect(src).toContain("import { usePullToRefresh }");
  });

  it('VenueBrowse page uses PullIndicator', () => {
    const src = fs.readFileSync(venueBrowsePath, 'utf-8');
    expect(src).toContain('<PullIndicator');
  });
});
