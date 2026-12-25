import { Card, Checkbox, Tooltip } from '@heroui/react';
import { Icon } from '@/components/Common/Iconify/icons';
import { PhotoProvider, PhotoView } from 'react-photo-view';
import filesize  from 'filesize';
import dayjs from '@/lib/dayjs';
import { FileIcons } from '@/components/Common/AttachmentRender/FileIcon';
import { memo, useCallback, useMemo } from 'react';
import { Draggable, Droppable } from 'react-beautiful-dnd-next';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { type ResourceType } from '@shared/lib/types';
import { ResourceContextMenu } from './ResourceContextMenu';
import { RootStore } from '@/store';
import { ResourceStore } from '@/store/resourceStore';
import { _ } from '@/lib/lodash';
import { observer } from 'mobx-react-lite';
import { toJS } from 'mobx';
import { motion } from 'framer-motion';
import { ImageThumbnailRender } from '../Common/AttachmentRender/imageRender';
import { withBlinkoraFileAccessToken } from '@/lib/blinkoraEndpoint';
import { UserStore } from '@/store/user';
import { WorkspaceStore } from '@/store/workspace';


// Reusable component for rendering resource preview
export const ResourceItemPreview = ({
  item,
  onClick,
  onOpenNote,
  showExtraInfo = true,
  showAssociationIcon = true,
  className = '',
}: {
  item: ResourceType;
  onClick?: () => void;
  onOpenNote?: () => void;
  showExtraInfo?: boolean;
  showAssociationIcon?: boolean;
  className?: string;
}) => {
  const { t } = useTranslation();
  const isImage = item.type?.startsWith('image/');
  const isS3File = item.path?.includes('s3file');
  const noteTitle = item.noteId && item.noteTitle !== undefined
    ? item.noteTitle || t('resource-untitled-note', { id: item.noteId })
    : null;

  const fileNameAndExt = useMemo(() => {
    const lastDotIndex = item.name.lastIndexOf('.');
    if (lastDotIndex === -1) {
      return { name: item.name, ext: '' };
    }
    return {
      name: item.name.substring(0, lastDotIndex),
      ext: item.name.substring(lastDotIndex + 1).toLowerCase(),
    };
  }, [item.name]);

  return (
    <div className={`@container flex min-w-0 w-full items-center gap-2 p-2 rounded-md group ${onClick ? 'cursor-pointer' : ''} ${className}`} onClick={onClick}>
      {isImage ? (
        <PhotoProvider>
          <PhotoView src={withBlinkoraFileAccessToken(
            item.path,
            RootStore.Get(UserStore).tokenData.value?.token,
            RootStore.Get(WorkspaceStore).workspaceId,
          )}>
            <div className="shrink-0 cursor-pointer">
              <ImageThumbnailRender src={item.path} className="!w-[28px] !h-[28px] object-cover rounded" />
            </div>
          </PhotoView>
        </PhotoProvider>
      ) : (
        <div className="w-[28px] h-[28px] shrink-0 flex items-center justify-center">
          <FileIcons path={item.path} size={28} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1 @lg:flex-row @lg:items-center @lg:gap-6">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-sm flex items-center gap-2">
            <span className="truncate" title={item.name}>{fileNameAndExt.name}</span>
            {isS3File && showExtraInfo && (
              <Tooltip content={t('cloud-file')}>
                <Icon icon="fluent-color:cloud-16" className="w-4 h-4" />
              </Tooltip>
            )}
            {showAssociationIcon && !item.noteId && showExtraInfo && (
              <Tooltip content={t('no-note-associated')}>
                <Icon icon="ic:twotone-no-backpack" className="w-4 h-4 text-yellow-500" />
              </Tooltip>
            )}
          </div>
          {showExtraInfo && (
            <div className="text-xs text-default-500 flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
              {fileNameAndExt.ext && <span className="max-w-20 truncate rounded-md px-1.5 py-0.5 bg-default-100 text-default-600">{fileNameAndExt.ext}</span>}
              <span>{filesize(Number(item.size))}</span>
              <span>{dayjs(item.createdAt).format('YYYY-MM-DD HH:mm')}</span>
            </div>
          )}
          {!showExtraInfo && <div className="text-xs text-gray-500">{dayjs(item.createdAt).format('YYYY-MM-DD HH:mm')}</div>}
        </div>
        {noteTitle && (
          <Link
            to={`/detail?id=${item.noteId}`}
            title={noteTitle}
            onClick={(event) => {
              event.stopPropagation();
              onOpenNote?.();
            }}
            className="flex min-w-0 items-center gap-1.5 rounded-sm text-sm text-default-700 hover:text-foreground hover:underline focus-visible:outline-2 @lg:w-[42%] @lg:flex-col @lg:items-start @lg:gap-1"
          >
            <span className="flex shrink-0 items-center gap-1 text-xs text-default-500">
              <Icon icon="ri:file-text-line" className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only @sm:not-sr-only">{t('resource-note')}</span>
            </span>
            <span className="max-w-full truncate">{noteTitle}</span>
          </Link>
        )}
      </div>
    </div>
  );
};

interface ResourceItemProps {
  item: ResourceType;
  index: number;
  onSelect: (id: number) => void;
  isSelected: boolean;
  onFolderClick: (folderName: string) => void;
}

interface ResourceCardProps {
  item: ResourceType;
  isSelected: boolean;
  onSelect: (id: number) => void;
  isDragging?: boolean;
  isDraggingOver?: boolean;
  // children?: React.ReactNode;
}

const getCardClassName = (isDragging?: boolean, isDraggingOver?: boolean) => {
  const baseClasses = 'mb-2 p-4 hover:bg-hover bg-background !transition-all duration-200';

  if (isDraggingOver) {
    return `${baseClasses} relative overflow-visible ring-2 ring-primary/30 bg-primary/10`;
  }

  if (isDragging) {
    return `${baseClasses} opacity-50 bg-primary/10`;
  }

  return baseClasses;
};

const ResourceCard = observer(({ item, isSelected, onSelect, isDragging, isDraggingOver }: ResourceCardProps) => {
  const resourceStore = RootStore.Get(ResourceStore);

  const handleContextMenu = useCallback(() => {
    resourceStore.setContextMenuResource(_.cloneDeep(item));
  }, [item, resourceStore]);

  const cardProps = {
    className: getCardClassName(isDragging, isDraggingOver),
  };

  if (item.isFolder) {
    return (
      <Card {...cardProps} shadow="none">
        <div className="flex items-center gap-4 ml-[45px]">
          <div className="w-[36px] h-[36px] ml-[-7px] flex items-center justify-center">
            <Icon icon="material-symbols:folder" className="w-full h-full text-yellow-500" />
          </div>
          <div className="flex-1">
            <div className="font-medium">{item.folderName}</div>
          </div>
          <ResourceContextMenu onTrigger={handleContextMenu} />
        </div>
      </Card>
    );
  }

  return (
    <Card {...cardProps} shadow="none">
      <div className="flex items-center gap-1 sm:gap-4">
        <Checkbox isSelected={isSelected} onChange={() => onSelect(item.id!)} className="z-10" />
        <ResourceItemPreview item={item} />
        <ResourceContextMenu onTrigger={handleContextMenu} />
      </div>
    </Card>
  );
});

const ResourceItem = observer(({ item, index, onSelect, isSelected, onFolderClick }: ResourceItemProps) => {
  const { t } = useTranslation();

  const handleClick = useMemo(
    () => (e: React.MouseEvent) => {
      if (item.isFolder) {
        e.preventDefault();
        onFolderClick(item.folderName || '');
      }
    },
    [item.isFolder, item.folderName, onFolderClick],
  );

  const draggableId = useMemo(() => (item.isFolder ? `folder-${item.folderName}` : String(item.id)), [item.isFolder, item.folderName, item.id]);

  const droppableId = useMemo(() => (item.isFolder ? `folder-${item.folderName}` : undefined), [item.isFolder, item.folderName]);

  return (
    <Draggable draggableId={draggableId} index={index} isDragDisabled={item.isFolder}>
      {(provided: any, snapshot: any) => {
        const draggableStyle = {
          cursor: item.isFolder ? 'pointer' : 'default',
          ...provided.draggableProps.style,
          transform: item.isFolder ? 'none' : provided.draggableProps.style?.transform,
        };

        return (
          <div ref={provided.innerRef} {...provided.draggableProps} {...provided.dragHandleProps} className={`relative group`} onClick={handleClick} style={draggableStyle}>
            <motion.div
              // initial={{ opacity: 0, y: 20 }}
              // animate={{ opacity: 1, y: 0 }}
              // transition={{
              //   duration: 0.2,
              //   delay: index * 0.05,
              //   ease: 'easeOut',
              // }}
            >
              {item.isFolder ? (
                <Droppable droppableId={droppableId!}>
                  {(dropProvided, dropSnapshot) => (
                    <div ref={dropProvided.innerRef} {...dropProvided.droppableProps} className="w-full h-full relative">
                      <ResourceCard item={item} isSelected={isSelected} onSelect={onSelect} isDraggingOver={dropSnapshot.isDraggingOver} />
                      {dropProvided.placeholder}
                    </div>
                  )}
                </Droppable>
              ) : (
                <ResourceCard item={item} isSelected={isSelected} onSelect={onSelect} isDragging={snapshot.isDragging} />
              )}
            </motion.div>
          </div>
        );
      }}
    </Draggable>
  );
});

export const MemoizedResourceItem = memo(ResourceItem, (prevProps, nextProps) => {
  const prevItem = toJS(prevProps.item);
  const nextItem = toJS(nextProps.item);

  if (prevItem.isFolder && nextItem.isFolder) {
    return prevItem.folderName === nextItem.folderName && prevProps.isSelected === nextProps.isSelected && prevProps.index === nextProps.index;
  }

  return (
    prevItem.id === nextItem.id &&
    prevItem.name === nextItem.name &&
    prevItem.path === nextItem.path &&
    prevItem.noteId === nextItem.noteId &&
    prevItem.noteTitle === nextItem.noteTitle &&
    prevItem.size === nextItem.size &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.index === nextProps.index
  );
});
