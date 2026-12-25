import { useState } from "react";
import { Button, Calendar, Popover, PopoverContent, PopoverTrigger, Select, SelectItem } from "@heroui/react";
import { DateFilterButton, FilterCalendarLocale } from "@/components/Common/DateFilter";
import { getLocalTimeZone, parseDateTime, Time, toCalendarDate, toCalendarDateTime, today, type CalendarDateTime } from "@internationalized/date";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Common/Iconify/icons";

type Props = {
  boundary: "start" | "end";
  value: string;
  onChange: (value: string) => void;
};

const twoDigits = (n: number) => String(n).padStart(2, "0");
const hours = Array.from({ length: 24 }, (_, i) => twoDigits(i));
const minutes = Array.from({ length: 60 }, (_, i) => twoDigits(i));

export function LogTimeField({ boundary, value, onChange }: Props) {
  const { t } = useTranslation();
  const isStart = boundary === "start";
  const label = t(isStart ? "start-time" : "end-time");
  const prompt = t(isStart ? "operation-log-select-start" : "operation-log-select-end");
  const [draft, setDraft] = useState<CalendarDateTime | null>(null);

  // The log query converts local wall time to UTC only after confirmation.
  const handleOpen = (open: boolean) => {
    if (!open) return setDraft(null);
    setDraft(value
      ? parseDateTime(value)
      : toCalendarDateTime(today(getLocalTimeZone()), isStart ? new Time(0, 0) : new Time(23, 59)));
  };

  const commit = (next: string) => {
    setDraft(null);
    onChange(next);
  };

  return (
    <Popover placement="bottom-start" offset={6} isOpen={!!draft} onOpenChange={handleOpen}>
      <PopoverTrigger>
        <DateFilterButton
          expanded={!!draft}
          prompt={prompt}
          caption={label}
          displayValue={value.replace("T", " ")}
        />
      </PopoverTrigger>
      <PopoverContent aria-label={label} className="max-w-[calc(100vw-24px)] p-0">
        {draft && (
          <FilterCalendarLocale>
            <div className="max-h-[min(80dvh,32rem)] overflow-y-auto overscroll-contain p-2">
              <Calendar
                aria-label={label}
                value={toCalendarDate(draft)}
                onChange={(date) => setDraft(toCalendarDateTime(date, draft))}
                showMonthAndYearPickers
                className="shadow-none"
              />
              <div className="mx-2 flex items-center gap-1.5 border-y border-default-100 py-3">
                <span className="me-auto flex items-center gap-1 text-xs text-default-600">
                  <Icon icon="tabler:clock" width={15} height={15} />
                  {label}
                </span>
                {(["hour", "minute"] as const).map((unit) => (
                  <div key={unit} className="flex items-center gap-1.5">
                    {unit === "minute" && <span aria-hidden="true" className="text-default-500">:</span>}
                    <Select
                      aria-label={t(unit === "hour" ? "operation-log-hour" : "operation-log-minute")}
                      disallowEmptySelection
                      selectedKeys={[twoDigits(draft[unit])]}
                      onChange={(event) => setDraft(draft.set({ [unit]: Number(event.target.value) }))}
                      className="w-16"
                      classNames={{
                        value: "tabular-nums",
                        trigger: "min-h-8 h-8 px-2",
                        selectorIcon: "end-2",
                        popoverContent: "min-w-24 tabular-nums",
                      }}
                      size="sm"
                      maxListboxHeight={192}
                    >
                      {(unit === "hour" ? hours : minutes).map((n) => <SelectItem key={n}>{n}</SelectItem>)}
                    </Select>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-1 px-1 pt-2">
                <Button size="sm" variant="light" isDisabled={!value} onPress={() => commit("")}>
                  {t("operation-log-clear-time")}
                </Button>
                <Button size="sm" variant="light" className="ms-auto" onPress={() => setDraft(null)}>
                  {t("cancel")}
                </Button>
                <Button size="sm" color="primary" onPress={() => commit(draft.toString().slice(0, 16))}>
                  {t("confirm")}
                </Button>
              </div>
            </div>
          </FilterCalendarLocale>
        )}
      </PopoverContent>
    </Popover>
  );
}
