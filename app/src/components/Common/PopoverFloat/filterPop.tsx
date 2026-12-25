import { Icon } from '@/components/Common/Iconify/icons';
import { Popover, PopoverContent, PopoverTrigger, Select, SelectItem, Button, Radio, RadioGroup } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { DateRangeFilter } from "@/components/Common/DateFilter";
import { readNoteDates, type FilterRange } from "@/lib/dateFilter";
import TagSelector from "@/components/Common/TagSelector";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

const FILTER_QUERY_KEYS = ['tagId', 'withoutTag', 'withFile', 'withLink', 'hasTodo'] as const;

export default function FilterPop() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [isOpen, setIsOpen] = useState(false);
  const [dateRange, setDateRange] = useState<FilterRange | null>(null);
  const [tagStatus, setTagStatus] = useState<string>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedCondition, setSelectedCondition] = useState<string | null>(null);

  const conditions = [
    { label: t('has-link'), value: 'hasLink' },
    { label: t('has-file'), value: 'hasFile' },
    { label: t('has-todo'), value: 'hasTodo' },
  ];

  const syncFilterQuery = ({
    tagId,
    withoutTag,
    condition,
    range,
  }: {
    tagId?: string | null;
    withoutTag?: boolean;
    condition?: string | null;
    range?: typeof dateRange;
  }) => {
    const nextSearchParams = new URLSearchParams(searchParams);

    FILTER_QUERY_KEYS.forEach((key) => {
      nextSearchParams.delete(key);
    });

    if (tagId) {
      nextSearchParams.set('tagId', tagId);
    }
    if (withoutTag) {
      nextSearchParams.set('withoutTag', 'true');
    }
    if (condition === 'hasFile') {
      nextSearchParams.set('withFile', 'true');
    }
    if (condition === 'hasLink') {
      nextSearchParams.set('withLink', 'true');
    }
    if (condition === 'hasTodo') {
      nextSearchParams.set('hasTodo', 'true');
    }

    // Keep calendar dates off the URL and fetch once after navigation.
    const noteDates = range?.start && range?.end
      ? { startDate: range.start.toString(), endDate: range.end.toString() }
      : undefined;
    nextSearchParams.delete('page');
    const search = nextSearchParams.toString();
    navigate({
      pathname: location.pathname,
      search: search ? `?${search}` : '',
    }, { replace: true, state: { ...location.state, noteDates } });
  };

  const handleApplyFilter = () => {
    const nextTagId = tagStatus === 'with' ? selectedTag : null;
    const nextWithoutTag = tagStatus === 'without';

    syncFilterQuery({
      tagId: nextTagId,
      withoutTag: nextWithoutTag,
      condition: selectedCondition,
      range: dateRange,
    });
    setIsOpen(false);
  };

  const handleReset = () => {
    setDateRange(null);
    setTagStatus("all");
    setSelectedTag(null);
    setSelectedCondition(null);

    syncFilterQuery({});
    setIsOpen(false);
  };

  return (
    <Popover placement="bottom-end" backdrop="blur" isOpen={isOpen} onOpenChange={(open) => {
      if (open) setDateRange(readNoteDates(location.state?.noteDates));
      setIsOpen(open);
    }}>
      <PopoverTrigger>
        <Button isIconOnly size="sm" variant="light" aria-label={t("filter-settings")} data-filter-trigger="true">
          <Icon className="cursor-pointer text-default-600" icon="tabler:filter-bolt" width="24" height="24" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="max-h-[calc(100dvh-4.5rem)] w-[min(21rem,calc(100vw-24px))] items-stretch overflow-hidden p-0">
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3 [&>*]:shrink-0">
          <DateRangeFilter
            value={dateRange}
            onChange={setDateRange}
            heading={
              <div className="flex items-center gap-2 text-sm font-medium">
                <Icon icon="solar:sort-by-time-broken" width="20" height="20" />
                {t('time-range')}
              </div>
            }
          />

          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium flex items-center gap-2">
              <Icon icon="fluent:tag-search-24-regular" width="20" height="20" />
              {t('tag-status')}
            </div>
            <Select
              aria-label={t('tag-status')}
              data-filter-tag-status-trigger="true"
              selectedKeys={[tagStatus]}
              onChange={(e) => setTagStatus(e.target.value)}
              className="w-full"
              classNames={{
                trigger: "h-12",
              }}
              labelPlacement="outside"
              placeholder={t('select-tag-status')}
              renderValue={(items) => {
                const item = items[0];
                const getIcon = (value: string) => {
                  switch (value) {
                    case 'all':
                      return <Icon icon="solar:notes-bold" width="20" height="20" />;
                    case 'with':
                      return <Icon icon="lucide:tags" width="20" height="20" />;
                    case 'without':
                      return <Icon icon="majesticons:tag-off-line" width="20" height="20" />;
                    default:
                      return null;
                  }
                };
                return (
                  <div className="flex items-center gap-2">
                    {getIcon(item?.key as string)}
                    <span>{item?.textValue}</span>
                  </div>
                );
              }}
            >
              {[
                { key: 'all', label: t('all'), icon: <Icon icon="solar:notes-bold" width="20" height="20" /> },
                { key: 'with', label: t('with-tags'), icon: <Icon icon="lucide:tags" width="20" height="20" /> },
                { key: 'without', label: t('without-tags'), icon: <Icon icon="majesticons:tag-off-line" width="20" height="20" /> }
              ].map((item) => (
                <SelectItem key={item.key} textValue={item.label}>
                  <div className="flex gap-2 items-center">
                    {item.icon}
                    <span className="text-small">{item.label}</span>
                  </div>
                </SelectItem>
              ))}
            </Select>
          </div>

          {tagStatus === "with" && (
            <div className="flex flex-col gap-2">
              <div className="text-sm font-medium flex items-center gap-2">
                <Icon icon="solar:tags-bold" width="20" height="20" />
                {t('select-tags')}
              </div>
              
              <TagSelector
                selectedTag={selectedTag}
                onSelectionChange={(key) => setSelectedTag(key)}
              />
            </div>
          )}

          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium flex items-center gap-2">
              <Icon icon="material-symbols:conditions" width="20" height="20" />
              {t('additional-conditions')}
            </div>
            <RadioGroup
              value={selectedCondition || ""}
              onValueChange={setSelectedCondition}
            >
              <Radio value="">{t('no-condition')}</Radio>
              {conditions.map(condition => (
                <Radio key={condition.value} value={condition.value}>
                  {condition.label}
                </Radio>
              ))}
            </RadioGroup>
          </div>
        </div>
        <div className="flex shrink-0 gap-2 border-t border-default-100 px-4 py-3">
          <Button
            color="primary"
            onPress={handleApplyFilter}
            className="flex-1"
            startContent={<Icon icon="solar:filter-bold" width="20" height="20" />}
          >
            {t('apply-filter')}
          </Button>
          <Button
            variant="flat"
            onPress={handleReset}
            className="flex-1"
            startContent={<Icon icon="fluent:arrow-reset-20-filled" width="20" height="20" />}
          >
            {t('reset')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
