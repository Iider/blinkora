import { describe, expect, test } from 'bun:test';
import { clampSidebar, hasOpenFolder, measureSidebar, sidebarLimit } from '../src/lib/sidebarSizing';

describe('desktop sidebar', () => {
  const measure = (s: string) => s.length * 14;

  test('only measures visible rows, including indentation, icons and child counts', () => {
    const leaf = { id: 3, name: '子目录' };
    const parent = { id: 2, name: '分类'.repeat(6), children: [leaf], metadata: { icon: '📚' } };
    const tags = [{ id: 1, name: '根', children: [parent] }];
    expect(measureSidebar(tags, new Set(), measure, 7)).toBe(220);
    // Gutters and controls + indent + text + count + icon + menu + breathing room.
    // 50 + 12 + 168 + 24 + 22 + 24 + 8 = 308, rounded up to 312.
    expect(measureSidebar(tags, new Set([1]), measure, 7)).toBe(312);
    // The child count disappears when the branch opens. Keep its custom icon.
    expect(measureSidebar(tags, new Set([1, 2]), measure, 7)).toBe(288);
    expect(measureSidebar([], new Set(), measure, 7)).toBe(220);
    expect(measureSidebar([leaf], new Set([3]), measure, 7)).toBe(220);
  });

  test('bulk expansion keeps every level and bulk collapse resets to compact width', () => {
    const tags = [
      { id: 1, name: '资料', children: [{ id: 2, name: '专题', children: [{ id: 3, name: '长'.repeat(15) }] }] },
      { id: 4, name: '笔记', children: [{ id: 5, name: '摘录' }] },
    ];
    const widths: string[] = [];
    const expandedWidth = measureSidebar(tags, new Set([1, 2, 4]), name => {
      widths.push(name);
      return measure(name);
    }, 7);
    expect(widths).toEqual(['资料', '专题', '长'.repeat(15), '笔记', '摘录']);
    expect(expandedWidth).toBe(320);
    expect(measureSidebar(tags, new Set(), measure, 7)).toBe(220);
  });

  test('closing a parent hides descendants even if the tree remembers their expansion', () => {
    const branch = { id: 2, name: '项目', children: [{ id: 3, name: '长'.repeat(18) }] };
    const tags = [{ id: 1, name: '根', children: [branch] }];
    const width = (...ids: number[]) => measureSidebar(tags, new Set(ids), measure, 7);
    expect(width()).toBe(220);
    expect(width(1)).toBe(240);
    expect(width(1, 2)).toBe(360);
    expect(width(2)).toBe(220);
    expect(hasOpenFolder(tags, new Set([2]))).toBe(false);
    expect(hasOpenFolder(tags, new Set([1, 2]))).toBe(true);
    expect(width(1, 2)).toBe(360);
  });

  test('fits a single long eighth-level label among 39 visible rows even with its menu open', () => {
    const name = 'desktop_v2.0.1234版Client';
    const leaves = [{ id: 8, name }, { id: 9, name: '其他' }, { id: 10, name: '资料' }];
    let rows: Parameters<typeof measureSidebar>[0] = leaves;
    for (let i = 7; i >= 1; i--) rows = [{ id: i, name: '目录', children: rows }];
    rows.push(...Array.from({ length: 29 }, (_, i) => ({ id: i + 11, name: '分类' })));
    const expanded = new Set([1, 2, 3, 4, 5, 6, 7]);
    const width = () => measureSidebar(rows, expanded, s => s === name ? 177.2 : measure(s), 7);
    expect(width()).toBe(344);
    expect(width() - 50 - 7 * 12 - 24).toBeGreaterThanOrEqual(177.2);
    leaves.reverse();
    expect(width()).toBe(344);
    expanded.delete(7);
    expect(width()).toBe(240);
  });

  test('very long visible labels obey the viewport limit', () => {
    const tags = [{ id: 1, name: '文件', children: [{ id: 2, name: '超长'.repeat(30) }] }];
    const desired = measureSidebar(tags, new Set([1]), measure, 7);
    expect(clampSidebar(desired, sidebarLimit(1920, true))).toBe(380);
    expect(clampSidebar(desired, sidebarLimit(1200, true))).toBe(360);
  });

  test('bounds auto and manual sizes independently while preserving the content area', () => {
    expect(sidebarLimit(1920, true)).toBe(380);
    expect(sidebarLimit(1200, true)).toBe(360);
    expect(sidebarLimit(1200, false)).toBe(500);
    expect(sidebarLimit(900, false)).toBe(260);
    expect(sidebarLimit(768, true)).toBe(220);
    expect(clampSidebar(80, 400)).toBe(220);
    expect(clampSidebar(281.65, 400)).toBe(282);
    expect(clampSidebar(490, 400)).toBe(400);
  });

  test('an unopened sibling never contributes its nested names to the measured width', () => {
    const tags = [
      { id: 1, name: '工作', children: [{ id: 2, name: '记录' }] },
      { id: 3, name: '个人', children: [{ id: 4, name: '长'.repeat(20) }] },
    ];
    expect(measureSidebar(tags, new Set([1]), measure, 7)).toBe(240);
    expect(measureSidebar(tags, new Set([3]), measure, 7)).toBe(376);
  });
});
