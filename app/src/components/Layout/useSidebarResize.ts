import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useWindowSize } from 'usehooks-ts';
import type { TagTreeDBNode } from '@/lib/helper';
import {
  clampSidebar, COLLAPSED_SIDEBAR, hasOpenFolder, measureSidebar, MIN_SIDEBAR, sidebarLimit,
} from '@/lib/sidebarSizing';

interface Drag {
  pointer: number;
  start: number;
  pending: number;
  painted: number;
  frame: number;
}

export function useSidebarResize(desktop: boolean, collapsed: boolean, tags?: TagTreeDBNode[]) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const { width: viewport } = useWindowSize();
  const [expanded, setExpanded] = useState<ReadonlySet<number | string>>(() => new Set());
  const [preferred, setPreferred] = useState<number | null>(null);
  const open = !collapsed && hasOpenFolder(tags ?? [], expanded);
  const [measured, setMeasured] = useState(MIN_SIDEBAR);
  const limit = sidebarLimit(viewport, false);
  const auto = preferred === null;
  const width = collapsed ? COLLAPSED_SIDEBAR : clampSidebar(preferred ?? measured, auto ? sidebarLimit(viewport, true) : limit);

  // A drag belongs to the current browsing session. Never reopen a compact
  // tree at a width that was chosen for an earlier set of folders.
  useLayoutEffect(() => {
    setPreferred(null);
  }, [open, collapsed]);

  useLayoutEffect(() => {
    if (!desktop || !auto || collapsed) return;
    const ctx = open ? document.createElement('canvas').getContext('2d') : null;
    if (!ctx || !tags?.length) {
      setMeasured(MIN_SIDEBAR);
      return;
    }
    const measure = () => {
      const family = getComputedStyle(panel.current!).fontFamily;
      ctx.font = '500 12px ' + family;
      const digit = ctx.measureText('0').width;
      // Allow for the bolder active path without resizing on each selection.
      ctx.font = '600 14px ' + family;
      setMeasured(measureSidebar(tags, expanded, name => ctx.measureText(name).width, digit));
    };
    measure();
    let appliedFont = document.body.style.fontFamily;
    const fontChange = new MutationObserver(() => {
      if (document.body.style.fontFamily === appliedFont) return;
      appliedFont = document.body.style.fontFamily;
      measure();
    });
    fontChange.observe(document.body, { attributes: true, attributeFilter: ['style'] });
    document.fonts.addEventListener('loadingdone', measure);
    return () => {
      fontChange.disconnect();
      document.fonts.removeEventListener('loadingdone', measure);
    };
  }, [tags, expanded, desktop, auto, collapsed, open]);

  function cancel() {
    const current = drag.current;
    if (!current) return;
    cancelAnimationFrame(current.frame);
    drag.current = null;
    panel.current?.style.removeProperty('--resize-width');
    panel.current?.removeAttribute('data-resizing');
  }

  useLayoutEffect(() => {
    if (!desktop || collapsed) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') cancel();
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    return () => {
      cancel();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
    };
  }, [desktop, collapsed, viewport, width]);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    e.preventDefault();
    panel.current?.removeAttribute('data-folding');
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointer: e.pointerId, start: e.clientX, pending: width, painted: width, frame: 0 };
  }

  function nextWidth(current: Drag, x: number) {
    const delta = x - current.start;
    return Math.abs(delta) < 3 ? width : clampSidebar(width + delta, limit);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== e.pointerId) return;
    current.pending = nextWidth(current, e.clientX);
    if (current.frame || current.pending === current.painted) return;
    // Only touch the sidebar DOM on a frame. Neither the tree nor the cards
    // subscribe to intermediate widths. Commit the final value on pointerup.
    current.frame = requestAnimationFrame(() => {
      current.frame = 0;
      if (current.pending === current.painted || !panel.current) return;
      current.painted = current.pending;
      panel.current.dataset.resizing = '';
      panel.current.style.setProperty('--resize-width', current.painted + 'px');
    });
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== e.pointerId) return;
    const final = nextWidth(current, e.clientX);
    cancel();
    if (final !== width) setPreferred(final);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (drag.current) return;
    if (e.key === 'Enter' || e.key === 'Home') setPreferred(null);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const step = e.shiftKey ? 32 : 8;
      setPreferred(clampSidebar(width + (e.key === 'ArrowRight' ? step : -step), limit));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return {
    panel, width, auto, anyExpanded: open, onExpandedChange: setExpanded,
    handle: {
      onPointerDown, onPointerMove, onPointerUp, onKeyDown,
      onLostPointerCapture: cancel, onPointerCancel: cancel,
      onDoubleClick: () => setPreferred(null),
      'aria-valuemin': MIN_SIDEBAR,
      'aria-valuemax': limit,
      'aria-valuenow': width,
    },
  };
}
