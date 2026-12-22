// 주의: shadcn 생성 파일이지만 한국어 라벨(WP-652·793·1548), 날짜 단추 이름의 오늘·선택됨(WP-3075, dayButtonLabel)과 포맷터 캐시(WP-2799)를 손으로 더했다.
// 선택 날짜의 포커스 틈 색(RING_OFFSET_SURFACE, WP-3228)도 손으로 더했다.
// `npx shadcn` 으로 다시 생성하면 이 변경이 사라지니, 다시 생성한 뒤 라벨·dayButtonLabel·cachedDateFormatter 호출·RING_OFFSET_SURFACE 를 되살린다.
import * as React from "react"
import { RING_OFFSET_SURFACE } from "@/lib/focusRing"
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react"
import {
  DayPicker,
  getDefaultClassNames,
  type DayButton,
} from "react-day-picker"
import { ko } from "date-fns/locale"

import { cn } from "@/lib/utils"
import { cachedDateFormatter } from "@/lib/dateFormatterCache"
import { dayButtonLabel } from "@/lib/calendarDayButtonLabel"
import { Button, buttonVariants } from "@/components/ui/button"

// DayPicker 의 props 는 mode 로 갈리는 유니온이라 그냥 Omit 하면 갈래가 합쳐져 mode·selected 타입이 깨진다 — 갈래마다 뺀다.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "label",
  buttonVariant = "ghost",
  formatters,
  components,
  locale = ko,
  labels,
  dayHoliday,
  ...props
}: DistributiveOmit<React.ComponentProps<typeof DayPicker>, "labels"> & {
  /** 날짜 단추 이름(labelDayButton)은 이 컴포넌트가 늘 정하므로 받지 않는다 — 공휴일 이름은 dayHoliday 로 준다(WP-3075). */
  labels?: Omit<NonNullable<React.ComponentProps<typeof DayPicker>["labels"]>, "labelDayButton">
  buttonVariant?: React.ComponentProps<typeof Button>["variant"]
  /** 날짜 단추 이름에 붙일 공휴일 이름 — 「날짜 공휴일, 오늘, 선택됨」 순서로 붙는다(WP-3033·3075). */
  dayHoliday?: (date: Date) => string | null | undefined
}) {
  const defaultClassNames = getDefaultClassNames()

  return (
    <DayPicker
      locale={locale}
      // 이전/다음 달 등 네비게이션 버튼의 aria-label — locale은 날짜 텍스트 포맷만 담당하고
      // react-day-picker 버튼 라벨은 별도 지정이 필요하다(미지정 시 영문 기본값) (#793).
      labels={{
        // 이전·다음 달 버튼을 감싼 <nav> 랜드마크 이름 — 미지정 시 영문 「Navigation bar」(WP-1548)
        labelNav: () => "달력 이동",
        labelPrevious: () => "이전 달",
        labelNext: () => "다음 달",
        labelMonthDropdown: () => "월 선택",
        labelYearDropdown: () => "연도 선택",
        labelGrid: (date) =>
          cachedDateFormatter("ko-KR", { year: "numeric", month: "long" }).format(date),
        labelWeekday: (date) => cachedDateFormatter("ko-KR", { weekday: "long" }).format(date),
        ...labels,
        // modifiers 를 버리면 화면 읽기 도구가 오늘·고른 날짜를 알리지 못한다 — today·selected 를 이름에 붙인다(WP-3075).
        // labels 타입이 labelDayButton 을 받지 않고, 호출처 labels 뒤에 둬 늘 이것이 쓰인다. 공휴일 이름은 dayHoliday 로 받는다.
        // react-day-picker v9 는 범위 선택에서 시작·끝뿐 아니라 가운데 날(range_middle)에도 selected 를 켜, 범위 안 모든 날에 「선택됨」이 붙는다.
        labelDayButton: (date, modifiers) => dayButtonLabel(date, modifiers, dayHoliday?.(date)),
      }}
      showOutsideDays={showOutsideDays}
      className={cn(
        "group/calendar bg-background p-3 [--cell-size:--spacing(8)] [[data-slot=card-content]_&]:bg-transparent [[data-slot=popover-content]_&]:bg-transparent",
        String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
        className
      )}
      captionLayout={captionLayout}
      formatters={{
        formatMonthDropdown: (date) =>
          cachedDateFormatter("default", { month: "short" }).format(date),
        ...formatters,
      }}
      classNames={{
        root: cn("w-fit", defaultClassNames.root),
        months: cn(
          "relative flex flex-col gap-4 md:flex-row",
          defaultClassNames.months
        ),
        month: cn("flex w-full flex-col gap-4", defaultClassNames.month),
        nav: cn(
          "absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1",
          defaultClassNames.nav
        ),
        button_previous: cn(
          buttonVariants({ variant: buttonVariant }),
          "size-(--cell-size) p-0 select-none aria-disabled:opacity-50",
          defaultClassNames.button_previous
        ),
        button_next: cn(
          buttonVariants({ variant: buttonVariant }),
          "size-(--cell-size) p-0 select-none aria-disabled:opacity-50",
          defaultClassNames.button_next
        ),
        month_caption: cn(
          "flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)",
          defaultClassNames.month_caption
        ),
        dropdowns: cn(
          "flex h-(--cell-size) w-full items-center justify-center gap-1.5 text-sm font-medium",
          defaultClassNames.dropdowns
        ),
        dropdown_root: cn(
          "relative rounded-md border border-input shadow-xs has-focus:border-ring has-focus:ring-[3px] has-focus:ring-ring",
          defaultClassNames.dropdown_root
        ),
        dropdown: cn(
          "absolute inset-0 bg-popover opacity-0",
          defaultClassNames.dropdown
        ),
        caption_label: cn(
          "font-medium select-none",
          captionLayout === "label"
            ? "text-sm"
            : "flex h-8 items-center gap-1 rounded-md pr-1 pl-2 text-sm [&>svg]:size-3.5 [&>svg]:text-muted-foreground",
          defaultClassNames.caption_label
        ),
        month_grid: "w-full border-collapse",
        weekdays: cn("flex", defaultClassNames.weekdays),
        weekday: cn(
          "flex-1 rounded-md text-[0.8rem] font-normal text-muted-foreground select-none",
          defaultClassNames.weekday
        ),
        week: cn("mt-2 flex w-full", defaultClassNames.week),
        week_number_header: cn(
          "w-(--cell-size) select-none",
          defaultClassNames.week_number_header
        ),
        week_number: cn(
          "text-[0.8rem] text-muted-foreground select-none",
          defaultClassNames.week_number
        ),
        day: cn(
          "group/day relative aspect-square h-full w-full p-0 text-center select-none [&:last-child[data-selected=true]_button]:rounded-r-md",
          props.showWeekNumber
            ? "[&:nth-child(2)[data-selected=true]_button]:rounded-l-md"
            : "[&:first-child[data-selected=true]_button]:rounded-l-md",
          defaultClassNames.day
        ),
        range_start: cn(
          "rounded-l-md bg-accent",
          defaultClassNames.range_start
        ),
        range_middle: cn("rounded-none", defaultClassNames.range_middle),
        range_end: cn("rounded-r-md bg-accent", defaultClassNames.range_end),
        today: cn(
          "rounded-md bg-accent text-accent-foreground data-[selected=true]:rounded-none",
          defaultClassNames.today
        ),
        outside: cn(
          "text-muted-foreground aria-selected:text-muted-foreground",
          defaultClassNames.outside
        ),
        disabled: cn(
          "text-muted-foreground opacity-50",
          defaultClassNames.disabled
        ),
        hidden: cn("invisible", defaultClassNames.hidden),
        ...classNames,
      }}
      components={{
        Root: ({ className, rootRef, ...props }) => {
          return (
            <div
              data-slot="calendar"
              ref={rootRef}
              className={cn(className)}
              {...props}
            />
          )
        },
        Chevron: ({ className, orientation, ...props }) => {
          if (orientation === "left") {
            return (
              <ChevronLeftIcon className={cn("size-4", className)} {...props} />
            )
          }

          if (orientation === "right") {
            return (
              <ChevronRightIcon
                className={cn("size-4", className)}
                {...props}
              />
            )
          }

          return (
            <ChevronDownIcon className={cn("size-4", className)} {...props} />
          )
        },
        DayButton: CalendarDayButton,
        WeekNumber: ({ children, ...props }) => {
          return (
            <td {...props}>
              <div className="flex size-(--cell-size) items-center justify-center text-center">
                {children}
              </div>
            </td>
          )
        },
        ...components,
      }}
      {...props}
    />
  )
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>) {
  const defaultClassNames = getDefaultClassNames()

  const ref = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus()
  }, [modifiers.focused])

  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon"
      // 기존 toLocaleDateString()(기본 로케일·옵션 없음)과 같은 출력 — "default" 태그는
      // 미지원 로케일로 판정돼 기본 로케일로 폴백한다(ECMA-402 ResolveLocale, WP-2799).
      data-day={cachedDateFormatter("default", {}).format(day.date)}
      data-selected-single={
        modifiers.selected &&
        !modifiers.range_start &&
        !modifiers.range_end &&
        !modifiers.range_middle
      }
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      // WP-3228: 선택·범위 날짜(bg-primary 등 채움)에 포커스가 오면 링이 채움에 붙으므로, 포커스된 날짜에만(group-data focused) 배경색 틈 2px 을 둔다.
      className={cn(
        "flex aspect-square size-auto w-full min-w-(--cell-size) flex-col gap-1 leading-none font-normal group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:border-ring group-data-[focused=true]/day:ring-[3px] group-data-[focused=true]/day:ring-ring group-data-[focused=true]/day:ring-offset-2 data-[range-end=true]:rounded-md data-[range-end=true]:rounded-r-md data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:rounded-md data-[range-start=true]:rounded-l-md data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground dark:hover:text-accent-foreground [&>span]:text-xs [&>span]:opacity-70",
        RING_OFFSET_SURFACE,
        defaultClassNames.day,
        className
      )}
      {...props}
    />
  )
}

export { Calendar, CalendarDayButton }
