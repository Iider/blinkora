export function getBlinkoraEndpoint(path: string = ''): string {
  try {
    return new URL(path, window.location.origin).toString();
  } catch (error) {
    console.error(error);
    return new URL(path, window.location.origin).toString();
  }
}

function protectedFileUrl(path: string): URL | undefined {
  if (!path || typeof window === 'undefined') return;
  try {
    const url = new URL(path, window.location.origin);
    if (url.origin !== window.location.origin || url.username || url.password) return;
    if (url.pathname.startsWith('/api/file/') || url.pathname.startsWith('/api/s3file/')) return url;
  } catch {
    return;
  }
}

export function isBlinkoraFileUrl(path: string): boolean {
  return !!protectedFileUrl(path);
}

export function withBlinkoraFileAccessToken(path: string = '', token?: string, workspaceId?: number): string {
  if (!token) return path;
  const url = protectedFileUrl(path);
  if (!url) return path;

  url.searchParams.set('token', token);
  if (Number.isInteger(workspaceId) && Number(workspaceId) > 0) {
    url.searchParams.set('workspaceId', String(workspaceId));
  }
  return url.toString();
}

export function getEditorLinkTarget(href: string, token?: string, workspaceId?: number): string | undefined {
  if (!href.trim() || typeof window === 'undefined') return;
  try {
    const url = new URL(href, window.location.href);
    if (!['http:', 'https:', 'mailto:', 'tel:', 'sms:', 'ftp:'].includes(url.protocol)) return;
    return withBlinkoraFileAccessToken(url.href, token, workspaceId);
  } catch {
    return;
  }
}

export function withoutBlinkoraFileAccessToken(path: string = ''): string {
  const url = protectedFileUrl(path);
  if (!url) return path;

  url.searchParams.delete('token');
  url.searchParams.delete('workspaceId');
  return `${url.pathname}${url.search}${url.hash}`;
}

export function stripBlinkoraFileAccessTokensFromText(text: string = ''): string {
  if (!text || typeof window === 'undefined') return text;
  return text.replace(
    /(https?:\/\/[^)\s"'<>]+\/api\/(?:file|s3file)\/[^)\s"'<>]+|\/api\/(?:file|s3file)\/[^)\s"'<>]+)/g,
    (value) => withoutBlinkoraFileAccessToken(value),
  );
}
