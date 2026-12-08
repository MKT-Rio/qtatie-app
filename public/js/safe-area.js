// iOS home-screen apps sometimes draw the page under the status bar while
// env(safe-area-inset-top) reads 0 (WebKit bug 301994, iOS 26.1+). The header
// and its back button then sit under the clock and can't be tapped. When that
// happens, fall back to the device's real status-bar height.

function probe(side) {
  const el = document.createElement('div');
  el.style.cssText = `position:fixed;visibility:hidden;pointer-events:none;height:env(safe-area-inset-${side},0px)`;
  document.documentElement.appendChild(el);
  const h = el.getBoundingClientRect().height;
  el.remove();
  return h;
}

function isIOS() {
  return /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function standalone() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
}

// Status-bar height by screen height (portrait points). Dynamic Island 59,
// notch 47 (50 on the 12/13 mini), Home-button phones 20.
function statusBarFor(h) {
  if (h >= 852) return 59;
  if (h === 812 && screen.width === 375) return 50;
  if (h >= 812) return 47;
  return 20;
}

export function fixSafeArea() {
  const root = document.documentElement.style;
  root.removeProperty('--safe-top');
  root.removeProperty('--safe-bottom');
  if (!isIOS() || !standalone()) return;
  const portrait = innerHeight >= innerWidth;
  const screenH = Math.max(screen.height, screen.width);
  // Only when the page really fills the whole screen (i.e. runs under the bar).
  const fullScreen = Math.abs(Math.max(innerHeight, innerWidth) - screenH) <= 2;
  if (!fullScreen) return;
  if (portrait && probe('top') < 1) root.setProperty('--safe-top', statusBarFor(screenH) + 'px');
  if (probe('bottom') < 1 && screenH >= 812) root.setProperty('--safe-bottom', '34px');
}

fixSafeArea();
addEventListener('resize', fixSafeArea);
addEventListener('orientationchange', () => setTimeout(fixSafeArea, 300));
