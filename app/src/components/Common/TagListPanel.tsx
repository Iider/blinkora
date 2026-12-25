import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import TreeView, { flattenTree, type NodeId, type TreeViewAction } from "react-accessible-treeview";
import { observer } from "mobx-react-lite";
import { RootStore } from "@/store";
import { BlinkoraStore } from "@/store/blinkoraStore";
import { Icon } from '@/components/Common/Iconify/icons';
import { SideBarItem } from "../Layout";
import { Dropdown, DropdownTrigger, DropdownMenu, DropdownItem, Input, Button } from "@heroui/react";
import EmojiPicker, { EmojiStyle, Theme } from 'emoji-picker-react';
import { useTheme } from "next-themes";
import { ShowUpdateTagDialog } from "./UpdateTagPop";
import { api } from "@/lib/trpc";
import i18n from '@/lib/i18n';
import { PromiseCall } from "@/store/standard/PromiseState";
import { BaseStore } from "@/store/baseStore";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "usehooks-ts";
import { eventBus } from "@/lib/event";
import { DialogStore } from "@/store/module/Dialog";
import { useNavigate, useSearchParams } from "react-router-dom";
import './TagListPanel.css';

// One preview for the whole tree. Pointer and keyboard activity should not
// rebuild the tag hierarchy or trigger a render of every open branch.
const TagNamePreview = ({ tree }: { tree: RefObject<HTMLUListElement> }) => {
  const [label, setLabel] = useState<HTMLElement | null>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const tooltipId = useId();

  useEffect(() => {
    const root = tree.current;
    if (!root) return;
    let timer: number | undefined;
    const hide = () => {
      window.clearTimeout(timer);
      setLabel(null);
    };
    const queue = (target: EventTarget | null) => {
      hide();
      if (!(target instanceof Element) || target.closest('[data-sidebar-tag-more], [data-sidebar-tag-toggle]')) return;
      const item = target.closest('[role="treeitem"]');
      const name = item?.querySelector<HTMLElement>('[data-sidebar-tag-label]');
      if (!name) return;
      timer = window.setTimeout(() => {
        if (root.contains(name) && name.scrollWidth > name.clientWidth) setLabel(name);
      }, 200);
    };
    const hover = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' && !event.buttons) queue(event.target);
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches('[role="treeitem"]:focus-visible')) {
        queue(event.target);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    root.addEventListener('pointerover', hover);
    root.addEventListener('pointerout', hide);
    root.addEventListener('focusin', focus);
    root.addEventListener('focusout', hide);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('pointerdown', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener('pointerover', hover);
      root.removeEventListener('pointerout', hide);
      root.removeEventListener('focusin', focus);
      root.removeEventListener('focusout', hide);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('blur', hide);
    };
  }, [tree]);

  useLayoutEffect(() => {
    const popup = tooltip.current;
    if (!label || !popup) return;
    const rect = label.getBoundingClientRect();
    const item = label.closest('[role="treeitem"]');
    const { width, height } = popup.getBoundingClientRect();
    // Match the first line to the label, moving inward only at viewport edges.
    popup.style.left = `${Math.max(8, Math.min(rect.left - 11, window.innerWidth - width - 8))}px`;
    popup.style.top = `${Math.max(8, Math.min(rect.top - 7, window.innerHeight - height - 8))}px`;
    item?.setAttribute('aria-describedby', tooltipId);
    return () => item?.removeAttribute('aria-describedby');
  }, [label, tooltipId]);

  if (!label) return null;
  return createPortal(
    <div ref={tooltip} role="tooltip" id={tooltipId} data-sidebar-tag-tooltip
      className="rounded-lg border border-divider bg-content1 text-foreground shadow-lg">
      <div className="text-[14px] font-medium leading-5">{label.textContent}</div>
      <div className="mt-1 text-xs font-normal text-default-500">{label.dataset.path}</div>
    </div>,
    document.body,
  );
};

const Emoji = ({ icon }: { icon: string }) => {
  return <>
    {
      icon ? <>
        {
          // @ts-ignore
          icon?.includes(':') ?
            // @ts-ignore
            <Icon icon={icon} width="22" height="22" /> :
            icon
        }
      </> : <Icon icon="mingcute:hashtag-line" width="20" height="20" />
    }
  </>
}

const ShowEmojiPicker = (element, theme) => {
  RootStore.Get(DialogStore).setData({
    isOpen: true,
    title: 'Emoji Picker',
    content: <div className='w-full'>
      <EmojiPicker width='100%' className='border-none' emojiStyle={EmojiStyle.NATIVE} theme={theme == 'dark' ? Theme.DARK : Theme.LIGHT} onEmojiClick={async e => {
        await PromiseCall(api.tags.updateTagIcon.mutate({ id: element.id, icon: e.emoji }))
        RootStore.Get(DialogStore).close()
      }} />
    </div>
  })
}

const CustomIcon = observer(({ onSubmit }: { onSubmit: (icon: string) => void }) => {
  const { t } = useTranslation();
  const [icon, setIcon] = useState('')
  return <div className='w-full flex flex-col gap-2'>
    <Input
      label={t('custom-icon')}
      placeholder={t('enter-custom-icon')}
      value={icon}
      onValueChange={setIcon}
      description={<>
        {t('blinkora-custom-icon-tip')} <a className="text-blue-500" href="https://icon-sets.iconify.design/" target="_blank">Iconify</a>
      </>}
    />
    <div className="flex justify-end">
      <Button color="primary" onPress={() => { onSubmit(icon) }}>{t('submit')}</Button>
    </div>
  </div>
})

const ShowCustomIconPicker = (element, theme) => {
  RootStore.Get(DialogStore).setData({
    isOpen: true,
    title: i18n.t('custom-icon'),
    content: <CustomIcon onSubmit={async (icon) => {
      await PromiseCall(api.tags.updateTagIcon.mutate({ id: element.id, icon }))
      RootStore.Get(DialogStore).close()
    }} />
  })
}

interface TagListPanelProps {
  anyExpanded: boolean;
  onExpandedChange: (ids: ReadonlySet<NodeId>) => void;
}

export const TagListPanel = observer(({ anyExpanded, onExpandedChange }: TagListPanelProps) => {
  const blinkora = RootStore.Get(BlinkoraStore);
  const base = RootStore.Get(BaseStore);
  const { theme } = useTheme();
  const isPc = useMediaQuery('(min-width: 768px)')
  const { t } = useTranslation()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const tree = useRef<HTMLUListElement>(null)
  const dispatchTree = useRef<React.Dispatch<TreeViewAction> | null>(null)
  const tags = blinkora.tagList.value?.listTags
  const data = useMemo(() => flattenTree({ name: '', children: tags }), [tags])
  const nodes = useMemo(() => new Map(data.map(node => [node.id, node])), [data])
  const branches = useMemo(() => data.filter(node => node.parent !== null && node.children.length).map(node => node.id), [data])
  const firstRoot = data[0]?.children[0]
  const activeTag = searchParams.get('path') === 'all' ? searchParams.get('tagId') : null
  const activePath = useMemo(() => {
    if (!isPc || !activeTag) return
    const selected = nodes.get(Number(activeTag))
    if (!selected || selected.parent === null) return
    const ancestors: NodeId[] = []
    let parent = nodes.get(selected.parent)
    while (parent && parent.parent !== null) {
      ancestors.push(parent.id)
      parent = nodes.get(parent.parent)
    }
    return { selected: selected.id, ancestors: ancestors.reverse() }
  }, [isPc, activeTag, nodes])
  // Reveal the route once when opening the panel. Subsequent navigation
  // highlights its path without reopening folders the user just closed.
  const [initialPath] = useState(activePath)
  useLayoutEffect(() => {
    if (isPc) onExpandedChange(new Set(initialPath?.ancestors))
    if (!initialPath) return
    tree.current?.querySelector(`[data-sidebar-tag-row="${initialPath.selected}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [initialPath, isPc, onExpandedChange])
  const toggleAll = () => {
    const dispatch = dispatchTree.current
    if (!dispatch || firstRoot == null) return
    if (anyExpanded) {
      dispatch({ type: 'COLLAPSE_MANY', ids: branches })
      // The previous keyboard entry point may now be hidden.
      dispatch({ type: 'CLEAR_FOCUS', id: firstRoot })
    } else {
      dispatch({ type: 'EXPAND_MANY', ids: branches })
    }
  }
  const selectTag = (id: NodeId) => {
    base.currentRouter = { ...blinkora.allTagRouter, shallow: true }
    navigate('/?path=all&tagId=' + id, { replace: true })
  }
  return (
    <>
      {isPc ? (
        <div className="sidebar-tag-heading">
          <span className="sidebar-tag-mark" aria-hidden="true">
            <Icon icon="lucide:tags" width="16" height="16" />
          </span>
          <h2>{t('total-tags')}</h2>
          {branches.length > 0 && (
            <button type="button" data-sidebar-tag-bulk onClick={toggleAll}>
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none"
                stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d={anyExpanded ? 'M4 2L8 6L12 2M4 14L8 10L12 14' : 'M4 6L8 2L12 6M4 10L8 14L12 10'} />
              </svg>
              {t(anyExpanded ? 'collapse-all-tags' : 'expand-all-tags')}
            </button>
          )}
        </div>
      ) : (
        <div className="ml-2 my-2 text-xs font-bold text-primary">{t('total-tags')}</div>
      )}
      <TreeView
        ref={tree}
        className={isPc ? 'sidebar-tag-tree mb-4' : 'mb-4'}
        data={data}
        defaultExpandedIds={initialPath?.ancestors}
        onExpand={isPc ? ({ treeState }) => onExpandedChange(treeState.expandedIds) : undefined}
        defaultSelectedIds={initialPath && [initialPath.selected]}
        aria-label="directory tree"
        togglableSelect
        clickAction="EXCLUSIVE_SELECT"
        onNodeSelect={isPc ? ({ element }) => selectTag(element.id) : undefined}
        multiSelect={false}
        nodeRenderer={({
          element,
          isBranch,
          isExpanded,
          getNodeProps,
          level,
          handleExpand,
          treeState,
          dispatch,
        }) => (
          <div {...getNodeProps()} style={isPc ? undefined : { paddingLeft: 20 * (level - 1) + 6 }}>
            <div
              ref={isPc && element.id === firstRoot ? node => {
                // The tree exposes its bulk actions through the node renderer.
                dispatchTree.current = node ? dispatch : null
              } : undefined}
              data-sidebar-tag-row={element.id}
              data-ancestor={activePath?.ancestors.includes(element.id) || undefined}
              aria-current={activePath?.selected === element.id || undefined}
              className={`${isPc ? 'sidebar-tag-row' : SideBarItem} relative group ${!isPc && activeTag === String(element.id) ? '!bg-primary !text-primary-foreground' : ''}`}
              onClick={isPc ? undefined : () => selectTag(element.id)}
            >
              {isPc ? (
                <>
                  {isBranch && (
                    <button
                      type="button"
                      data-sidebar-tag-toggle
                      tabIndex={-1}
                      aria-expanded={isExpanded}
                      aria-label={`${t(isExpanded ? 'collapse' : 'show-more')} ${element.name}`}
                      className="sidebar-tag-icon rounded-md"
                      onClick={event => {
                        event.stopPropagation()
                        handleExpand(event)
                      }}
                    >
                      <Icon icon="lucide:chevron-right" width="14" height="14" />
                    </button>
                  )}
                  {(!isBranch || !!element.metadata?.icon) && (
                    <span className={`sidebar-tag-icon ${isBranch ? 'is-custom' : ''}`} aria-hidden="true">
                      {!!element.metadata?.icon && <Emoji icon={element.metadata.icon as string} />}
                    </span>
                  )}
                </>
              ) : isBranch ? (
                <div className="flex items-center justify-center h-[24px]">
                  <div className="flex items-center justify-center group-hover:opacity-100 opacity-0 w-0 h-0 group-hover:w-[24px] group-hover:h-[24px] !transition-all" >
                    {isExpanded ?
                      <Icon icon="gravity-ui:caret-down" className="!transition-all" width="20" height="20" />
                      : <Icon icon="gravity-ui:caret-right" className="!transition-all" width="20" height="20" />
                    }
                  </div>
                  <div className="group-hover:opacity-0 opacity-100 w-[24px] group-hover:w-0 !transition-all">
                    {
                      element.metadata?.icon ? <Emoji icon={element.metadata?.icon as string} />
                        : <Icon icon="mingcute:hashtag-line" width="20" height="20" />
                    }
                  </div>
                </div>
              ) : (
                <div>
                  <Emoji icon={element.metadata?.icon as string} />
                </div>
              )}

              <div
                data-sidebar-tag-label
                data-path={isPc ? element.metadata?.path as string : undefined}
                className="truncate"
                title={isPc ? undefined : element.name}
              >
                {element.name}
                {!isPc && isBranch && element.children?.length > 0 && (
                  <span className="ml-1 text-xs opacity-60">({element.children.length})</span>
                )}
              </div>
              {isPc && isBranch && !isExpanded && element.children.length > 0 && (
                <span data-sidebar-tag-count className="text-xs tabular-nums">{element.children.length}</span>
              )}
              <div className={isPc ? 'sidebar-tag-actions' : 'contents'}
                onClick={isPc ? event => event.stopPropagation() : undefined}
                onKeyDown={isPc ? event => event.stopPropagation() : undefined}>
              <Dropdown>
                <DropdownTrigger>
                  {isPc ? (
                    <button type="button" data-sidebar-tag-more aria-label={`${t('more')} ${element.name}`}
                      tabIndex={treeState.tabbableId === element.id ? 0 : -1}
                      className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-foreground/10">
                      <Icon icon="ri:more-fill" width="16" height="16" />
                    </button>
                  ) : (
                    <div className="ml-auto group-hover:opacity-100 opacity-0 !transition-all group-hover:translate-x-0 translate-x-2">
                      <Icon icon="ri:more-fill" width="20" height="20" />
                    </div>
                  )}
                </DropdownTrigger>
                <DropdownMenu aria-label="Static Actions">
                  <DropdownItem key="customIcon" onPress={async () => {
                    if (!isPc) {
                      eventBus.emit('close-sidebar')
                    }
                    ShowCustomIconPicker(element, theme)
                  }}>
                    <div className="flex items-center gap-2">
                      <Icon icon="ri:star-smile-line" width="20" height="20" />
                      {t('custom-icon')}
                    </div>
                  </DropdownItem>
                  <DropdownItem key="updateIcon" onPress={async () => {
                    if (!isPc) {
                      eventBus.emit('close-sidebar')
                    }
                    ShowEmojiPicker(element, theme)
                  }}>
                    <div className="flex items-center gap-2">
                      <Icon icon="gg:smile" width="20" height="20" />
                      {t('update-tag-icon')}
                    </div>
                  </DropdownItem>
                  <DropdownItem key="Update" onPress={async () => {
                    if (!isPc) {
                      eventBus.emit('close-sidebar')
                    }
                    ShowUpdateTagDialog({
                      defaultValue: (element.metadata?.path! as string),
                      onSave: async (tagName) => {
                        await PromiseCall(api.tags.updateTagName.mutate({
                          id: element.id as number,
                          oldName: element.metadata?.path as string,
                          newName: tagName
                        }))
                        navigate('/?path=all')
                      }
                    })
                  }}  >
                    <div className="flex items-center gap-2">
                      <Icon icon="ic:outline-drive-file-rename-outline" width="20" height="20" />
                      {t('update-name')}
                    </div>
                  </DropdownItem>
                  <DropdownItem key="moveUp" onPress={async () => {
                    if (!isPc) {
                      eventBus.emit('close-sidebar')
                    }
                    const findSiblings = (tags: any[], targetId: number) => {
                      for (const tag of tags) {
                        if (tag.id === targetId) {
                          return tags;
                        }
                        if (tag.children) {
                          const result = findSiblings(tag.children, targetId);
                          if (result) return result;
                        }
                      }
                      return null;
                    };

                    const siblings = findSiblings(blinkora.tagList.value?.listTags || [], element.id as number);
                    if (siblings) {
                      const currentIndex = siblings.findIndex(t => t.id === element.id);
                      if (currentIndex > 0 && siblings[currentIndex - 1]) {
                        const prevTag = siblings[currentIndex - 1];
                        await PromiseCall(api.tags.updateTagOrder.mutate({
                          id: element.id as number,
                          sortOrder: prevTag.sortOrder - 1
                        }));
                        await blinkora.tagList.call();
                      }
                    }
                  }}>
                    <div className="flex items-center gap-2">
                      <Icon icon="icon-park-outline:up-one" width="20" height="20" />
                      {t('move-up')}
                    </div>
                  </DropdownItem>
                  <DropdownItem key="moveDown" onPress={async () => {
                    if (!isPc) {
                      eventBus.emit('close-sidebar')
                    }
                    const findSiblings = (tags: any[], targetId: number) => {
                      for (const tag of tags) {
                        if (tag.id === targetId) {
                          return tags;
                        }
                        if (tag.children) {
                          const result = findSiblings(tag.children, targetId);
                          if (result) return result;
                        }
                      }
                      return null;
                    };

                    const siblings = findSiblings(blinkora.tagList.value?.listTags || [], element.id as number);
                    if (siblings) {
                      const currentIndex = siblings.findIndex(t => t.id === element.id);
                      if (currentIndex >= 0 && currentIndex < siblings.length - 1 && siblings[currentIndex + 1]) {
                        const nextTag = siblings[currentIndex + 1];
                        await PromiseCall(api.tags.updateTagOrder.mutate({
                          id: element.id as number,
                          sortOrder: nextTag.sortOrder + 1
                        }));
                        await blinkora.tagList.call();
                      }
                    }
                  }}>
                    <div className="flex items-center gap-2">
                      <Icon className="rotate-180" icon="icon-park-outline:up-one" width="20" height="20" />
                      {t('move-down')}
                    </div>
                  </DropdownItem>
                  <DropdownItem key="deletetag" className="text-danger" color="danger" onPress={async () => {
                    PromiseCall(api.tags.deleteOnlyTag.mutate(({ id: element.id as number })))
                  }}>
                    <div className="flex items-center gap-2">
                      <Icon icon="hugeicons:delete-02" width="20" height="20" />
                      {t('delete-only-tag')}
                    </div>
                  </DropdownItem>
                  <DropdownItem key="delete" className="text-danger" color="danger" onPress={async () => {
                    PromiseCall(api.tags.deleteTagWithAllNote.mutate(({ id: element.id as number })))
                  }}>
                    <div className="flex items-center gap-2">
                      <Icon icon="hugeicons:delete-02" width="20" height="20" />
                      {t('delete-tag-with-note')}
                    </div>
                  </DropdownItem>
                </DropdownMenu>
              </Dropdown>
              </div>
            </div>
          </div >
        )}
      />
      {isPc && <TagNamePreview tree={tree} />}
    </>
  );
});
