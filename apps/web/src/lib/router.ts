import { useSyncExternalStore } from 'react';

// Two routes don't justify a router library: the History API plus useSyncExternalStore is
// ~15 lines and keeps the landing page's JavaScript small (it's a site-speed tool, after all).
const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  return () => window.removeEventListener('popstate', cb);
};

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname, () => '/');
}

export function navigate(path: string) {
  window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}
