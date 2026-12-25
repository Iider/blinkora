import { forwardRef, useId, useRef, useState, type ReactNode } from "react";
import { Button, HeroUIProvider, RangeCalendar, type ButtonProps } from "@heroui/react";
import { getLocalTimeZone, today } from "@internationalized/date";
import { useTranslation } from "react-i18next";
import { datePresets, type FilterRange } from "@/lib/dateFilter";

type TriggerProps = ButtonProps & {
  expanded: boolean;
  prompt: string;
  caption?: string;
  displayValue?: string;
};

export const DateFilterButton = forwardRef<HTMLButtonElement, TriggerProps>(function DateFilterButton(
  { expanded, prompt, caption, displayValue, ...props }, ref,
) {
  return (
    <Button
      {...props}
      ref={ref}
      type="button"
      variant="flat"
      aria-expanded={expanded}
      className="h-12 w-full min-w-0 justify-start gap-2 rounded-small bg-default-100 px-3 text-sm font-normal shadow-xs data-[hover=true]:bg-default-200 aria-expanded:ring-1 aria-expanded:ring-default-400"
    >
      <svg aria-hidden="true" className="shrink-0 text-default-500" width="18" height="18" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="5" width="18" height="16" rx="3" />
        <path d="M7.5 3v4m9-4v4M3 10h18M8 14h2m4 0h2m-8 3.5h2" />
      </svg>
      {displayValue ? (
        <span className="flex min-w-0 flex-col items-start">
          {caption && <span className="text-xs leading-4 text-default-600">{caption}</span>}
          <span className="tabular-nums leading-5 text-foreground">{displayValue}</span>
        </span>
      ) : (
        <span className="truncate text-default-500">{prompt}</span>
      )}
      <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"
        className={`ms-auto shrink-0 text-default-600 transition-transform ${expanded ? "rotate-180" : ""}`}>
        <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Button>
  );
});

export function FilterCalendarLocale({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  return <HeroUIProvider locale={i18n.language.startsWith("zh") ? "zh-CN" : "en-US"}>{children}</HeroUIProvider>;
}

type PresetProps = {
  value: FilterRange | null;
  onSelect: (range: FilterRange) => void;
};

export function DatePresets({ value, onSelect }: PresetProps) {
  const { t } = useTranslation();
  const presets = datePresets(today(getLocalTimeZone()));
  return (
    <div className="grid w-full max-w-[20rem] grid-cols-4 gap-1.5">
      {presets.map(({ label, range }) => {
        const active = value && value.start.compare(range.start) === 0 && value.end.compare(range.end) === 0;
        return (
          <Button
            key={label}
            type="button"
            size="sm"
            variant="flat"
            className={`min-w-0 px-1 text-xs ${active ? "bg-primary text-primary-foreground" : "bg-default-100 text-default-700"}`}
            aria-pressed={!!active}
            onPress={() => onSelect(range)}
          >
            {t(label)}
          </Button>
        );
      })}
    </div>
  );
}

type RangeProps = {
  value: FilterRange | null;
  onChange: (range: FilterRange | null) => void;
  heading: ReactNode;
  layout?: "panel" | "settings";
};

// Expand in the surrounding form, keeping the calendar and other filters in
// one scroll area. RangeCalendar only commits once both dates are selected.
export function DateRangeFilter({ value, onChange, heading, layout = "panel" }: RangeProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const select = (range: FilterRange | null) => {
    setOpen(false);
    onChange(range);
    button.current?.focus({ preventScroll: true });
  };
  const displayValue = value && (value.start.compare(value.end) === 0
    ? value.start.toString()
    : `${value.start}  →  ${value.end}`);

  return (
    <div className={`grid min-w-0 grid-cols-1 gap-2 ${layout === "settings" ? "@md:grid-cols-[1fr_18rem] @md:items-center @md:gap-x-4" : ""}`}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        {heading}
        {value && (
          <Button type="button" size="sm" variant="light" className="h-6 min-w-0 px-1.5 text-default-600"
            onPress={() => select(null)}>
            {t("date-filter-clear")}
          </Button>
        )}
      </div>
      <DateFilterButton
        ref={button}
        data-filter-date-trigger={layout === "panel" ? "true" : undefined}
        aria-controls={open ? panelId : undefined}
        expanded={open}
        prompt={t("date-filter-select")}
        displayValue={displayValue || undefined}
        onPress={() => setOpen(!open)}
      />
      {open && (
        <div id={panelId} className="col-end-[-1] flex flex-col items-center gap-1 rounded-xl border border-default-200 bg-background p-2">
          <DatePresets value={value} onSelect={select} />
          <FilterCalendarLocale>
            <RangeCalendar
              aria-label={t("time-range")}
              value={value}
              onChange={select}
              showMonthAndYearPickers
              className="shadow-none"
            />
          </FilterCalendarLocale>
        </div>
      )}
    </div>
  );
}
