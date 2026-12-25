export const MIN_SIDEBAR = 220;
export const MAX_SIDEBAR = 500;
export const COLLAPSED_SIDEBAR = 80;

export function sidebarLimit(viewport: number, auto: boolean) {
  const cap = auto ? Math.min(380, Math.floor(viewport * 0.3)) : MAX_SIDEBAR;
  return Math.max(MIN_SIDEBAR, Math.min(cap, viewport - 640));
}

export function clampSidebar(width: number, limit: number) {
  return Math.max(MIN_SIDEBAR, Math.min(limit, Math.round(width)));
}

interface SidebarTag {
  id: number;
  name: string;
  metadata?: { icon: string };
  children?: SidebarTag[];
}

// Descendant IDs may remain expanded in the tree when a parent is closed.
// Only an expanded root can make any children visible.
export function hasOpenFolder(tags: SidebarTag[], expanded: ReadonlySet<number | string>) {
  return tags.some(node => node.children?.length && expanded.has(node.id));
}

export function measureSidebar(
  tags: SidebarTag[], expanded: ReadonlySet<number | string>,
  measure: (name: string) => number, digitWidth: number,
) {
  if (!hasOpenFolder(tags, expanded)) return MIN_SIDEBAR;
  let widest = 0;
  function visit(nodes: SidebarTag[], depth: number) {
    for (const node of nodes) {
      const count = node.children?.length ?? 0;
      const isExpanded = expanded.has(node.id);
      const badge = count && !isExpanded ? 6 + Math.max(18, String(count).length * digitWidth) : 0;
      const icon = count && node.metadata?.icon ? 22 : 0;
      // Sidebar gutters (16), row padding (10), aligned disclosure slot (24).
      widest = Math.max(widest, 50 + 12 * depth + icon + badge + measure(node.name));
      if (node.children?.length && isExpanded) visit(node.children, depth + 1);
    }
  }
  visit(tags, 0);
  // TagListPanel.css increases right padding from 6px to 30px on hover/focus.
  // Reserve it up front so showing the menu never resizes the sidebar.
  const menu = 24;
  const spare = 8;
  return Math.max(240, Math.ceil((widest + menu + spare) / 8) * 8);
}
