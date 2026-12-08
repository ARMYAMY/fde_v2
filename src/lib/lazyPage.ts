import { lazy, type ComponentType } from 'react';

// A tab can outlive the release that supplied its chunk URLs. Only reload when
// the server actually has a different entry, and preserve the requested hash.
export function lazyPage<T extends ComponentType>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      const selector = 'script[type="module"][src]';
      const current = document.querySelector(selector)?.getAttribute('src');
      const response = await fetch(location.href, { cache: 'no-store' });
      if (current && response.ok) {
        const html = new DOMParser().parseFromString(await response.text(), 'text/html');
        const next = html.querySelector(selector)?.getAttribute('src');
        const key = 'fde:last-reloaded-entry';
        if (next && next !== current && sessionStorage.getItem(key) !== current) {
          sessionStorage.setItem(key, current);
          location.reload();
          return new Promise<never>(() => {});
        }
      }
      throw error;
    }
  });
}

