import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as endpoints from '../src/lib/blinkoraEndpoint';

const { isBlinkoraFileUrl, stripBlinkoraFileAccessTokensFromText, withBlinkoraFileAccessToken } = endpoints;

const origin = 'http://127.0.0.1:6676';
const previousWindow = globalThis.window;

const user = { tokenData: { value: { token: 'session+token' } } };
const workspace = { workspaceId: 42 };
const previewQuery = mock(async ({ url }: { url: string }) => ({ title: url }));
const tooltip = mock(({ children }) => children);
mock.module('@/lib/blinkoraEndpoint', () => ({ ...endpoints }));
mock.module('@/store', () => ({ RootStore: { Get: (store) => store } }));
mock.module('@/store/user', () => ({ UserStore: user }));
mock.module('@/store/workspace', () => ({ WorkspaceStore: workspace }));
mock.module('@/lib/trpc', () => ({ api: { system: { linkPreview: { query: previewQuery } } } }));
mock.module('@heroui/react', () => ({
  Image: 'img', Tooltip: tooltip,
  Table: ({ children }) => <table>{children}</table>, TableHeader: 'thead', TableBody: 'tbody',
  TableColumn: 'th', TableRow: 'tr', TableCell: 'td', Pagination: () => <nav />,
}));
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
const { TableWrapper } = await import('../src/components/Common/MarkdownRender/TableWrapper');
const { LinkPreview } = await import('../src/components/Common/MarkdownRender/LinkPreview');
const { scheduleLinkPreview } = await import('../src/components/Common/MarkdownRender/webLinkPreview');

beforeAll(() => {
  Object.assign(globalThis, { window: { location: { origin, href: origin + '/?path=notes' } } });
});
afterAll(() => {
  Object.assign(globalThis, { window: previousWindow });
  mock.restore();
});

for (const [isBlock, href] of [
  [true, '/api/file/report.pdf?download=true#page=2'],
  [false, origin + '/api/s3file/report.pdf?download=true#page=2'],
] as const) {
  test(`protected ${isBlock ? 'block' : 'inline'} link skips web previews`, () => {
    tooltip.mockClear();
    const html = renderToStaticMarkup(<LinkPreview href={href} text="附件" isBlock={isBlock} />);
    expect(tooltip).not.toHaveBeenCalled();
    expect(html).toContain('>附件</a>');
    expect(html).toContain('rel="noopener noreferrer"');
    const target = new URL(html.match(/href="([^"]+)"/)![1].replaceAll('&amp;', '&'));
    expect(target.origin).toBe(origin);
    expect(target.searchParams.get('token')).toBe(user.tokenData.value.token);
    expect(target.searchParams.get('workspaceId')).toBe('42');
    expect(target.searchParams.get('download')).toBe('true');
    expect(target.hash).toBe('#page=2');
    expect(stripBlinkoraFileAccessTokensFromText(`[附件](${target})`)).toBe(`[附件](${href.replace(origin, '')})`);
  });
}

test('web links stay clickable without an automatic preview and local links never request a preview', () => {
  previewQuery.mockClear();
  for (const isBlock of [true, false]) {
    const href = 'https://example.org/doc#intro';
    tooltip.mockClear();
    const html = renderToStaticMarkup(<LinkPreview href={href} text="Docs" isBlock={isBlock} />);
    expect(html).toContain('href="' + href + '"');
    expect(html).toContain('>Docs</a>');
    expect(tooltip).toHaveBeenCalledTimes(1);
  }
  tooltip.mockClear();
  for (const href of ['#anchor', '/detail?id=1', origin + '/detail?id=2', 'mailto:a@example.org']) {
    renderToStaticMarkup(<LinkPreview href={href} text="Link" isBlock />);
  }
  expect(tooltip).not.toHaveBeenCalled();
  expect(previewQuery).not.toHaveBeenCalled();
});

test('brief hovers cancel, overlapping requests share work and old subscribers receive nothing', async () => {
  previewQuery.mockClear();
  const url = 'https://example.org/overlap';
  const discarded = mock(() => {});
  const cancel = scheduleLinkPreview('https://example.org/brief', discarded);
  cancel();
  let complete!: (response: { title: string }) => void;
  previewQuery.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const detach = scheduleLinkPreview(url, discarded);
  const result = new Promise(resolve => scheduleLinkPreview(url, resolve));
  expect(previewQuery).not.toHaveBeenCalled();
  await Bun.sleep(410);
  expect(previewQuery).toHaveBeenCalledTimes(1);
  expect(previewQuery).toHaveBeenCalledWith({ url }, { context: { skipBatch: true } });
  detach();
  complete({ title: 'Preview' });
  expect(await result).toEqual({ title: 'Preview' });
  expect(discarded).not.toHaveBeenCalled();
  const cached = await new Promise(resolve => scheduleLinkPreview(url, resolve));
  expect(cached).toEqual({ title: 'Preview' });
  expect(previewQuery).toHaveBeenCalledTimes(1);
});

test('empty and failed previews remain plain links and do not immediately retry', async () => {
  previewQuery.mockClear();
  previewQuery.mockResolvedValueOnce({ title: '' });
  previewQuery.mockImplementationOnce(async () => { throw new Error('offline'); });
  const read = () => Promise.all(['empty', 'error'].map(id =>
    new Promise(resolve => scheduleLinkPreview('https://example.org/' + id, resolve)),
  ));
  expect(await read()).toEqual([null, null]);
  expect(await read()).toEqual([null, null]);
  expect(previewQuery).toHaveBeenCalledTimes(2);
});

test('at most three web previews run at once and queued hovers can be abandoned', async () => {
  previewQuery.mockClear();
  const complete: Array<(value: { title: string }) => void> = [];
  for (let i = 0; i < 3; i++) {
    previewQuery.mockImplementationOnce(() => new Promise(resolve => { complete.push(resolve); }));
  }
  const read = (i: number) => new Promise(resolve => scheduleLinkPreview('https://example.org/limit/' + i, resolve));
  const results = [read(1), read(2), read(3), read(4)];
  const cancel = scheduleLinkPreview('https://example.org/limit/5', () => {});
  await Bun.sleep(410);
  expect(previewQuery).toHaveBeenCalledTimes(3);
  cancel();
  complete.forEach(resolve => resolve({ title: 'Done' }));
  await Promise.all(results);
  expect(previewQuery).toHaveBeenCalledTimes(4);
});

test('external and unrelated URLs never receive credentials', () => {
  for (const href of [
    'https://example.org/api/file/report.pdf',
    '//example.org/api/s3file/report.pdf',
    'http://127.0.0.1:6677/api/file/report.pdf',
    '/api/file-list/report.pdf',
    '/api/file/../other',
    'blob:http://127.0.0.1:6676/api/file/report.pdf',
    'data:text/plain,/api/file/report.pdf',
    'http://[',
  ]) {
    expect(isBlinkoraFileUrl(href)).toBe(false);
    expect(withBlinkoraFileAccessToken(href, 'secret', 42)).toBe(href);
  }
});

test('existing credentials are refreshed without duplicating parameters', () => {
  const href = '/api/file/a.zip?token=old&workspaceId=1&token=older';
  const target = new URL(withBlinkoraFileAccessToken(href, 'new', 42));
  expect(target.searchParams.getAll('token')).toEqual(['new']);
  expect(target.searchParams.getAll('workspaceId')).toEqual(['42']);
  expect(withBlinkoraFileAccessToken('/api/file/a.zip')).toBe('/api/file/a.zip');
});

test('editor authorizes only local files and resolves ordinary links safely', () => {
  const target = (href: string) => endpoints.getEditorLinkTarget(href, 'session', 42);
  expect(target('/api/file/a.zip')).toBe(origin + '/api/file/a.zip?token=session&workspaceId=42');
  expect(target('./docs/page#top')).toBe(origin + '/docs/page#top');
  expect(target('#section')).toBe(origin + '/?path=notes#section');
  expect(target('//example.org/api/file/a.zip')).toBe('http://example.org/api/file/a.zip');
  expect(target('mailto:user@example.org')).toBe('mailto:user@example.org');
  for (const href of ['javascript:alert(1)', ' \tJaVa\nScRiPt:alert(1)', 'data:text/html,x', 'file:///secret', 'vbscript:msgbox(1)', '']) {
    expect(target(href)).toBeUndefined();
  }
});

test('keeps a table without a header and its merged cells', () => {
  const html = renderToStaticMarkup(
    <TableWrapper>
      <tbody>
        <tr><td rowSpan={2}>Group</td><td>A</td></tr>
        <tr><td>B</td></tr>
      </tbody>
    </TableWrapper>,
  );
  expect(html).toMatch(/rowspan="2">Group/i);
  expect(html).toContain('<td>B</td>');
  expect(html).not.toContain('no-data');
});

test('preserves spans in a header and paginates ordinary tables', () => {
  const rows = Array.from({ length: 11 }, (_, i) => <tr key={i}><td>{i}</td><td>B</td></tr>);
  const merged = renderToStaticMarkup(
    <TableWrapper>
      <thead><tr><th colSpan={2}>Group</th></tr></thead>
      <tbody>{rows}</tbody>
    </TableWrapper>,
  );
  expect(merged).toMatch(/colspan="2">Group/i);
  expect(merged).toContain('<td>10</td>');
  const simple = renderToStaticMarkup(
    <TableWrapper>
      <thead><tr><th>A</th><th>B</th></tr></thead>
      <tbody>{rows}</tbody>
    </TableWrapper>,
  );
  expect(simple).toContain('<nav>');
  expect(simple).toContain('<td>9</td>');
  expect(simple).not.toContain('<td>10</td>');
});
