import { afterAll, expect, mock, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  parseNotePropertyValueInput,
  stringifyNotePropertiesYaml,
  stringifyNotePropertyValueInput,
} from '../src/lib/noteProperties';
import * as propertyTime from '../src/lib/notePropertyTime';

mock.module('@/lib/notePropertyTime', () => ({ ...propertyTime }));
mock.module('@/components/Common/MarkdownRender/ImageWrapper', () => ({ ImageWrapper: 'img' }));
const { PropertyValue } = await import('../src/components/BlinkoraCard/PropertyValue');
afterAll(() => { mock.restore(); });

const render = (key: string, value: string, source = 'wiznote:example') =>
  renderToStaticMarkup(<PropertyValue propertyKey={key} importSourceKey={source} value={value} />);

test('both WizNote timestamps show the same local instant and retain the source offset', () => {
  const expected = new Date('2026-04-18T19:07:33Z');
  const pad = (v: number) => String(v).padStart(2, '0');
  const date = [expected.getFullYear(), pad(expected.getMonth() + 1), pad(expected.getDate())].join('-');
  const time = [expected.getHours(), expected.getMinutes(), expected.getSeconds()].map(pad).join(':');
  for (const key of ['原始创建时间', '原始修改时间']) {
    for (const value of ['2026-04-18T19:07:33+00:00', '2026-04-18T19:07:33.000Z', '2026-04-19T03:07:33+08:00']) {
      const html = render(key, value);
      expect(html).toContain(`>${date} ${time}</time>`);
      expect(html).toContain(`title="${value}"`);
      expect(html).toContain(`dateTime="${value}"`);
      const original = propertyTime.getPropertyTime(key, value, 'wiznote:example');
      expect(original?.local).toBe(`${date} ${time}`);
      expect(propertyTime.parsePropertyDraft(key, original!.local, original)).toEqual({ ok: true, value });
      expect(parseNotePropertyValueInput(stringifyNotePropertyValueInput(value))).toEqual({ ok: true, value });
      expect(stringifyNotePropertiesYaml({ [key]: value })).toContain(value);
    }
  }
});

test('editing other properties or renaming a time keeps the original offset and precision', () => {
  const raw = '2025-11-02T01:30:00.123456-05:00';
  const original = propertyTime.getPropertyTime('原始修改时间', raw, 'wiznote:test')!;
  for (const key of ['原始修改时间', '另一个名称']) {
    expect(propertyTime.parsePropertyDraft(key, original.local, original)).toEqual({ ok: true, value: raw });
  }
  expect(propertyTime.parsePropertyDraft('另一个名称', '[A, B]', original)).toEqual({ ok: true, value: ['A', 'B'] });
  expect(propertyTime.parsePropertyDraft('原始标题', 'text')).toEqual({ ok: true, value: 'text' });
  expect(propertyTime.getPropertyTime('原始创建时间', raw, 'other')).toBeUndefined();
});

test('an explicitly changed time is interpreted locally and displayed identically after saving', () => {
  const key = '原始创建时间';
  const original = propertyTime.getPropertyTime(key, '2026-01-01T09:00:00Z', 'wiznote:test')!;
  const changed = '2026-09-21 14:20:38';
  const utc = new Date(2026, 8, 21, 14, 20, 38).toISOString();
  expect(propertyTime.parsePropertyDraft(key, changed, original)).toEqual({ ok: true, value: utc });
  expect(render(key, utc)).toContain(`>${changed}</time>`);
  for (const invalid of ['2026-02-30 01:23:45', '2026-01-01 25:00:00', 'partially typed']) {
    expect(propertyTime.parsePropertyDraft(key, invalid, original).ok).toBe(false);
  }
  const pasted = '2026-04-19T03:07:33+08:00';
  expect(propertyTime.parsePropertyDraft(key, pasted, original)).toEqual({ ok: true, value: pasted });
  expect(propertyTime.parsePropertyDraft(key, '', original)).toEqual({ ok: true, value: '' });
});

test('unrelated properties, Markdown, invalid dates and unzoned times keep their original display', () => {
  const value = '2026-04-18T19:07:33Z';
  expect(render('原始标题', value)).toBe(value);
  expect(render('原始创建时间', value, 'manual')).toBe(value);
  expect(render('原始修改时间', '**text**')).toBe('<strong>text</strong>');
  for (const raw of ['2026-02-30T09:00:00Z', '2026-04-18T19:07:33', '2026-04-18']) {
    expect(render('原始创建时间', raw)).toBe(raw);
  }
});
