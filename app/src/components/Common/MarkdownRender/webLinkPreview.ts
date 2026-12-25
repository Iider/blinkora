import { api } from '@/lib/trpc';
import type { LinkInfo } from '@shared/lib/types';

const hoverDelay = 350;
const maxConcurrent = 3;
const maxEntries = 100;
const pending = new Map<string, Promise<LinkInfo | null>>();
const cache = new Map<string, { info: LinkInfo | null; expires: number }>();

function load(url: string): Promise<LinkInfo | null> {
  const existing = pending.get(url);
  if (existing) return existing;

  const request = api.system.linkPreview.query({ url }, { context: { skipBatch: true } })
    .then(info => info?.title?.trim() ? info : null)
    .catch(() => null)
    .then(info => {
      // Keep private URLs out of persistent storage. Retry empty previews sooner.
      if (cache.size >= maxEntries) cache.delete(cache.keys().next().value!);
      cache.set(url, { info, expires: Date.now() + (info ? 600_000 : 30_000) });
      return info;
    })
    .finally(() => pending.delete(url));
  pending.set(url, request);
  return request;
}

/** Return an effect cleanup that cancels a brief hover or detaches one subscriber. */
export function scheduleLinkPreview(url: string, show: (info: LinkInfo | null) => void) {
  let cancelled = false;
  const timer = setTimeout(async () => {
    while (!cancelled) {
      const cached = cache.get(url);
      if (cached && cached.expires > Date.now()) {
        show(cached.info);
        return;
      }
      if (pending.has(url) || pending.size < maxConcurrent) {
        const info = await load(url);
        if (!cancelled) show(info);
        return;
      }
      // Recheck interest before starting a queued request.
      await Promise.race(pending.values());
    }
  }, hoverDelay);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
