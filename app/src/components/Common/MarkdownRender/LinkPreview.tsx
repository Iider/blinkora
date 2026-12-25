import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, Tooltip } from '@heroui/react';
import { isBlinkoraFileUrl, withBlinkoraFileAccessToken, withoutBlinkoraFileAccessToken } from '@/lib/blinkoraEndpoint';
import type { LinkInfo } from '@shared/lib/types';
import { RootStore } from '@/store';
import { UserStore } from '@/store/user';
import { WorkspaceStore } from '@/store/workspace';
import { observer } from 'mobx-react-lite';
import { scheduleLinkPreview } from './webLinkPreview';

interface LinkPreviewProps {
  href: string;
  text: ReactNode;
  isBlock?: boolean;
}

function webPreviewUrl(href: string) {
  try {
    const url = new URL(href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    if (url.username || url.password || url.origin === window.location.origin) return;
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}

export const LinkPreview = observer(({ href, text, isBlock = false }: LinkPreviewProps) => {
  // File links must never reach the web preview request or its cache.
  const file = isBlinkoraFileUrl(href);
  const previewUrl = file ? undefined : webPreviewUrl(href);
  const target = file ? withBlinkoraFileAccessToken(
    href,
    RootStore.Get(UserStore).tokenData.value?.token,
    RootStore.Get(WorkspaceStore).workspaceId,
  ) : href;
  const className = isBlock
    ? 'text-primary hover:underline block mb-1 w-fit max-w-full truncate'
    : 'text-primary hover:underline inline-block cursor-pointer';
  const link = previewUrl ? (
    <WebLinkPreview key={href} href={href} text={text} className={className} previewUrl={previewUrl} />
  ) : (
    <a
      href={target}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={e => e.stopPropagation()}
    >
      {file && text === href ? withoutBlinkoraFileAccessToken(href) : text}
    </a>
  );
  return isBlock ? <div className="link-preview-block w-full my-2">{link}</div> : link;
});

function WebLinkPreview({ href, text, className, previewUrl }: LinkPreviewProps & { className: string; previewUrl: string }) {
  const [active, setActive] = useState(false);
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (active) return scheduleLinkPreview(previewUrl, setInfo);
  }, [active, previewUrl]);

  const cancelClose = () => clearTimeout(closeTimer.current);
  useEffect(() => cancelClose, []);

  const activate = () => {
    cancelClose();
    setActive(true);
  };
  const dismiss = () => {
    cancelClose();
    setActive(false);
    setInfo(null);
  };
  const leave = () => {
    if (!info) return dismiss();
    // Allow the pointer to cross the gap from the link to its preview.
    cancelClose();
    closeTimer.current = setTimeout(dismiss, 250);
  };

  return (
    <Tooltip
      isOpen={active && !!info?.title}
      placement="bottom"
      content={info?.title ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="block max-w-md p-1"
          tabIndex={-1}
          onMouseEnter={cancelClose}
          onMouseLeave={dismiss}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center gap-2">
            <div className="font-bold truncate text-sm">{info.title}</div>
            {info.favicon && (
              <Image fallbackSrc="/fallback.png" className="rounded-full" src={info.favicon} width={16} height={16} />
            )}
          </div>
          {info.description && <div className="text-desc truncate text-xs mt-1">{info.description}</div>}
        </a>
      ) : null}
    >
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
        onMouseEnter={activate}
        onMouseLeave={leave}
        onFocus={e => { if (e.currentTarget.matches(':focus-visible')) activate(); }}
        onBlur={leave}
        onKeyDown={e => { if (e.key === 'Escape') dismiss(); }}
        onClick={e => { e.stopPropagation(); dismiss(); }}
      >
        {text}
      </a>
    </Tooltip>
  );
}
