import { z } from 'zod';
import dayjs from './dayjs';
import { parseNotePropertyValueInput, type ParsePropertyValueResult } from './noteProperties';

const timestampWithZone = z.iso.datetime({ offset: true });
const localFormat = 'YYYY-MM-DD HH:mm:ss';
const isTimeKey = (key: string) => key === '原始创建时间' || key === '原始修改时间';

export type PropertyTime = { raw: string; local: string };

export function getPropertyTime(key: string, value: string, source?: string): PropertyTime | undefined {
  if (typeof source !== 'string' || !source.startsWith('wiznote:') || !isTimeKey(key)) return;
  if (!timestampWithZone.safeParse(value).success) return;
  const date = dayjs(value);
  if (date.isValid()) return { raw: value, local: date.format(localFormat) };
}

export function parsePropertyDraft(
  key: string,
  input: string,
  originalTime?: PropertyTime,
): ParsePropertyValueResult {
  const value = input.trim();
  if (!originalTime || !value) return parseNotePropertyValueInput(input);

  // Unchanged wall time can hide fractional seconds or an ambiguous DST offset.
  // Preserve the exact input even when the property itself has been renamed.
  if (value === originalTime.local) return { ok: true, value: originalTime.raw };
  if (!isTimeKey(key)) return parseNotePropertyValueInput(input);

  const date = dayjs(value);
  if (date.isValid()) {
    if (timestampWithZone.safeParse(value).success) return { ok: true, value };
    // Round-trip to reject impossible dates and skipped local times.
    if (date.format(localFormat) === value) return { ok: true, value: date.toISOString() };
  }
  return { ok: false, error: 'error.invalid-local-property-time' };
}
