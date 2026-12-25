import { Icon } from '@/components/Common/Iconify/icons';
import { observer } from 'mobx-react-lite';
import { Button, ScrollShadow } from '@heroui/react';
import { RootStore } from '@/store';
import { BaseStore } from '@/store/baseStore';
import { SideBarItem } from './index';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from 'usehooks-ts';
import { UserAvatarDropdown } from '../Common/UserAvatarDropdown';
import { TagListPanel } from '../Common/TagListPanel';
import { useState } from 'react';
import { WorkspaceStore } from '@/store/workspace';
import { UserStore } from '@/store/user';
import { useSidebarResize } from './useSidebarResize';
import './Sidebar.css';
import { BlinkoraStore } from '@/store/blinkoraStore';
import { useLocation, useSearchParams, Link, useNavigate } from 'react-router-dom';
import { eventBus } from '@/lib/event';

interface SidebarProps {
  onItemClick?: () => void;
}

export const Sidebar = observer((props: SidebarProps) => {
  const user = RootStore.Get(UserStore).id;
  const workspace = RootStore.Get(WorkspaceStore).workspaceId;
  return <SidebarContent key={`${user}:${workspace}`} {...props} />;
});

const SidebarContent = observer(({ onItemClick }: SidebarProps) => {
  const isPc = useMediaQuery('(min-width: 768px)');
  const { t } = useTranslation();
  const base = RootStore.Get(BaseStore);
  const navigate = useNavigate();
  const blinkoraStore = RootStore.Get(BlinkoraStore);
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [isHovering, setIsHovering] = useState(false);

  const routerInfo = {
    pathname: location.pathname,
    searchParams
  };

  const collapsed = isPc && base.isSidebarCollapsed;
  const tagData = blinkoraStore.tagList.value;
  const tags = tagData?.workspaceId === RootStore.Get(WorkspaceStore).workspaceId ? tagData?.listTags : undefined;
  const resize = useSidebarResize(isPc, collapsed, tags);
  const mode = resize.auto ? t('sidebar-auto') : t('sidebar-manual');

  return (
    <div
      ref={resize.panel}
      onTransitionEnd={e => {
        if (e.target === e.currentTarget) e.currentTarget.removeAttribute('data-folding');
      }}
      style={{ width: isPc ? `var(--resize-width, ${resize.width}px)` : '100%' }}
      className={`flex h-full min-w-0 flex-none flex-col relative bg-background group/sidebar ${isPc ? 'desktop-sidebar px-2 py-4' : 'p-4'}`}
      onMouseEnter={() => setIsHovering(true)}
      onMouseLeave={() => setIsHovering(false)}
    >
      {isPc && !collapsed && (
        <div
          {...resize.handle}
          role="separator"
          aria-label={t('sidebar-resize')}
          aria-orientation="vertical"
          aria-valuetext={`${mode} ${resize.width} px`}
          aria-controls="page-wrap"
          title={`${mode}\n${t('sidebar-resize')}`}
          tabIndex={0}
          className="sidebar-handle absolute inset-y-0 right-0 w-2 z-30 cursor-col-resize touch-none select-none"
        />
      )}

      <div className={`flex items-center ${collapsed ? 'justify-center' : 'justify-between md:px-2'}`}>
        <div className={`flex w-full ${collapsed ? 'flex-col-reverse gap-2 justify-center items-center mb-2' : 'items-center '}`}>
          {/* Mobile: Display avatar dropdown at the top */}
          <div className={collapsed ? 'w-full flex justify-center' : 'min-w-0 truncate'}>
            <UserAvatarDropdown onItemClick={onItemClick} collapsed={collapsed} showOverlay={isHovering} />
          </div>

          {/* Toggle sidebar button for PC */}
          {isPc ? (
            <Button
              isIconOnly
              variant="light"
              aria-label={collapsed ? t('sidebar-expand') : t('collapse')}
              aria-expanded={!collapsed}
              className={collapsed ? '' : 'ml-auto opacity-0 group-hover/sidebar:opacity-100 focus-visible:opacity-100'}
              onPress={() => {
                resize.panel.current?.setAttribute('data-folding', '');
                base.toggleSidebar();
              }}
            >
              <Icon icon={collapsed ? 'mdi:chevron-right' : 'mdi:chevron-left'} width="20" height="20" />
            </Button>
          ) : (
            <Button
              isIconOnly
              variant="light"
              className="ml-auto"
              onPress={() => {
                navigate('/settings')
                eventBus.emit('close-sidebar')
              }}
            >
              <Icon icon="hugeicons:settings-01" width="20" height="20" />
            </Button>
          )}
        </div>
      </div>

      <ScrollShadow className={isPc ? 'mt-[-5px] min-h-0 flex-1 overflow-x-hidden hide-scrollbar' : '-mr-[16px] mt-[-5px] h-full max-h-full pr-6 hide-scrollbar'}>
        <div className={`flex flex-col gap-1 mt-4 font-semibold ${collapsed ? 'items-center gap-4' : ''}`}>
          {base.routerList
            .filter((i) => !i.hiddenSidebar)
            .map((i) => (
              <Link
                key={i.title}
                to={i.href}
                onClick={() => {
                  base.currentRouter = i;
                  onItemClick?.();
                }}
                className={`flex items-center gap-1 group ${SideBarItem} ${base.isSideBarActive(routerInfo, i) ? '!bg-primary  !text-primary-foreground' : ''}`}
              >
                <Icon className={collapsed ? 'mx-auto' : ''} icon={i.icon} width="20" height="20" />
                {!collapsed && <span>{t(i.title)}</span>}
              </Link>
            ))}
          {!collapsed && !!tags?.length && (
            <TagListPanel anyExpanded={resize.anyExpanded} onExpandedChange={resize.onExpandedChange} />
          )}
        </div>
      </ScrollShadow>

      {/* ***** background *****  */}
      <div className="halation absolute inset-0 h-[250px] w-[250px] overflow-hidden blur-3xl z-[0] pointer-events-none">
        <div className="w-full h-[100%] bg-[#ffc65c] opacity-20" style={{ clipPath: 'circle(35% at 50% 50%)' }} />
      </div>
    </div>
  );
});
