import { observer } from "mobx-react-lite";
import { Button, Card, Select, SelectItem } from "@heroui/react";
import { RootStore } from "@/store";
import { PromiseCall } from "@/store/standard/PromiseState";
import { api } from "@/lib/trpc";
import { Item } from "./Item";
import { useTranslation } from "react-i18next";
import { useRef, useState } from "react";
import { DateRangeFilter } from "@/components/Common/DateFilter";
import { rangeBounds, type FilterRange } from "@/lib/dateFilter";
import { ToastPlugin } from "@/store/module/Toast/Toast";
import { Icon } from '@/components/Common/Iconify/icons';
import { CollapsibleCard } from "@/components/Common/CollapsibleCard";
import { getBlinkoraEndpoint } from "@/lib/blinkoraEndpoint";
import { downloadFromLink } from "@/lib/browserRuntime";
import { UserStore } from "@/store/user";
import { WorkspaceStore } from "@/store/workspace";
import { localizeErrorMessage } from "@/lib/errorMessage";

const exportRow = "@md:grid @md:grid-cols-[1fr_18rem] @md:items-center @md:gap-4 @md:[&>div]:mt-0";

export const ExportSetting = observer(() => {
  const { t } = useTranslation();
  const user = RootStore.Get(UserStore);
  const workspaceStore = RootStore.Get(WorkspaceStore);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const [exportFormat, setExportFormat] = useState<'markdown' | 'json'>("markdown");
  const [exportScope, setExportScope] = useState<'workspace' | 'full'>("workspace");
  const [importMode, setImportMode] = useState<'workspace' | 'full'>("workspace");
  const [isImporting, setIsImporting] = useState(false);

  const [dateRange, setDateRange] = useState<FilterRange | null>(null);
  const filteredExport = exportScope === "workspace" && dateRange;

  const formatOptions = [
    { label: t('markdown-backup-archive'), value: "markdown" },
    { label: t('json-backup-archive'), value: "json" }
  ];

  const exportScopeOptions = [
    { label: t('current-workspace-export'), value: "workspace" },
    { label: t('full-backup-export'), value: "full" }
  ];

  const importModeOptions = [
    { label: t('import-workspace'), value: "workspace" },
    { label: t('full-restore'), value: "full" }
  ];

  const handleExport = async () => {
    RootStore.Get(ToastPlugin).loading(t('exporting'), { id: 'exporting' })
    const exportParams = {
      baseURL: window.location.origin,
      format: exportFormat,
      scope: exportScope,
      ...(filteredExport ? rangeBounds(filteredExport) : {}),
    };
    try {
      const res = await PromiseCall(api.task.exportMarkdown.mutate(exportParams));
      RootStore.Get(ToastPlugin).dismiss('exporting')
      if (res?.downloadUrl) {
        downloadFromLink(getBlinkoraEndpoint(res.downloadUrl));
      }
    } catch (error: any) {
      RootStore.Get(ToastPlugin).dismiss('exporting')
      RootStore.Get(ToastPlugin).error(localizeErrorMessage(error))
    }
  };

  const handleImport = async (file?: File) => {
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.zip')) {
      RootStore.Get(ToastPlugin).error(t('backup-file-must-be-zip'));
      return;
    }

    const formData = new FormData();
    formData.append('mode', importMode);
    formData.append('file', file);

    setIsImporting(true);
    RootStore.Get(ToastPlugin).loading(t('importing'), { id: 'importing' });
    try {
      const response = await fetch(getBlinkoraEndpoint('/api/backup/import'), {
        method: 'POST',
        headers: user.token ? { Authorization: `Bearer ${user.token}` } : undefined,
        body: formData,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || t('operation-failed'));
      }

      RootStore.Get(ToastPlugin).success(t('import-done'));
      await workspaceStore.list.call();
    } catch (error: any) {
      RootStore.Get(ToastPlugin).error(localizeErrorMessage(error));
    } finally {
      RootStore.Get(ToastPlugin).dismiss('importing');
      setIsImporting(false);
      if (importFileRef.current) importFileRef.current.value = '';
    }
  };

  return (
    <CollapsibleCard
      icon="tabler:file-export"
      title={t('backup-and-restore')}
    >
      <Card shadow="none" className="@container flex flex-col p-4 bg-background">
        <Item type="col" className={exportRow}
          leftContent={<>{t('export-level')}</>}
          rightContent={
            <Select
              data-backup-export-scope-trigger="true"
              aria-label={t('export-level')}
              selectedKeys={[exportScope]}
              onChange={e => {
                setExportScope(e.target.value as 'workspace' | 'full');
                setDateRange(null);
              }}
              className="w-full"
            >
              {exportScopeOptions.map((item) => (
                <SelectItem key={item.value}>{item.label}</SelectItem>
              ))}
            </Select>
          }
        />

        <Item type="col" className={exportRow}
          leftContent={<>{t('backup-archive-format')}</>}
          rightContent={
            <Select
              data-backup-export-format-trigger="true"
              aria-label={t('backup-archive-format')}
              selectedKeys={[exportFormat]}
              onChange={e => setExportFormat(e.target.value as 'markdown' | 'json')}
              className="w-full"
            >
              {formatOptions.map((item) => (
                <SelectItem key={item.value}>{item.label}</SelectItem>
              ))}
            </Select>
          }
        />

        {exportScope === "workspace" && (
          <div className="py-2">
            <DateRangeFilter
              layout="settings"
              value={dateRange}
              onChange={setDateRange}
              heading={<span className="font-semibold">{t('time-range')}</span>}
            />
            {dateRange && <p className="mt-2 text-sm text-default-600 @md:text-end">{t("date-filter-export-hint")}</p>}
          </div>
        )}


        <div className="flex justify-end">
          <Button
            className="mt-4"
            color="primary"
            onPress={handleExport}
            startContent={<Icon icon="system-uicons:arrow-top-right" width="24" height="24" />}
          >
            {filteredExport ? t("date-filter-export") : t('export')}
          </Button>
        </div>

        <div className="my-4 h-px bg-default-200" />

        <Item type="col" className={exportRow}
          leftContent={<>{t('import-mode')}</>}
          rightContent={
            <Select
              data-backup-import-mode-trigger="true"
              aria-label={t('import-mode')}
              selectedKeys={[importMode]}
              onChange={e => setImportMode(e.target.value as 'workspace' | 'full')}
              className="w-full"
            >
              {importModeOptions.map((item) => (
                <SelectItem key={item.value}>{item.label}</SelectItem>
              ))}
            </Select>
          }
        />

        <div className="flex justify-end">
          <input
            ref={importFileRef}
            data-backup-import-input="true"
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            className="hidden"
            onChange={(event) => handleImport(event.target.files?.[0])}
          />
          <Button
            data-backup-import-trigger="true"
            className="mt-4"
            color="primary"
            variant="flat"
            isLoading={isImporting}
            onPress={() => importFileRef.current?.click()}
            startContent={!isImporting && <Icon icon="tabler:file-import" width="24" height="24" />}
          >
            {t('import')}
          </Button>
        </div>

      </Card>
    </CollapsibleCard>
  );
});
