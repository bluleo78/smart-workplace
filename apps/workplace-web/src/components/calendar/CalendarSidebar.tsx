// 캘린더 2차 사이드바 — 미니 캘린더 + 개인 캘린더별 토글 + 기타(이슈 마감/초대 일정) 토글.
import { CalendarCheck, CalendarDays, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { memo, useMemo } from 'react'

import { miniCalendarLabels } from '@/components/calendar/calendarGridLabels'
import { CalendarTagSection } from '@/components/calendar/CalendarTagSection'
import { miniCalendarDotClass, miniRestDayClassNames, miniRestDayModifiers } from '@/components/calendar/miniCalendarClass'
import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { LoadErrorState } from '@/components/LoadErrorState'
import { useCloseSheetAfterMenu } from '@/components/mobile/MobileSidebarSheetContext'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Checkbox } from '@/components/ui/checkbox'
import { useCalendars, useDefaultCalendarId, useUpdateCalendarSettings } from '@/hooks/queries/useCalendars'
import {
  type CalendarLayers,
  groupCalendarsBySource,
  isCalendarVisible,
  providerLabel,
} from '@/lib/calendar'
import { resolvePalette } from '@/lib/calendarPalette'
import { HIT_AREA_COARSE, HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea'
import { failedWithoutData } from '@/lib/queryFailure'
import { EMPTY_HOLIDAYS, type HolidayMap, holidayName } from '@/lib/restDays'
import type { Calendar as CalendarType, CalendarTag } from '@/types/calendar'

interface CalendarSidebarProps {
  onNew: () => void
  /** 미니 캘린더 선택일/표시 월 = 본문 anchor. */
  anchor: Date
  /** 미니 캘린더에서 날짜/월 선택 시 본문 anchor 이동. */
  onSelectDate: (date: Date) => void
  /** 미니 달력의 ‹ › 로 달을 넘김(그 달 1일) — 날을 고른 것과 구분한다. */
  onMonthChange: (month: Date) => void
  /** 사이드바 표시 레이어 상태. */
  layers: CalendarLayers
  /** issueDues / invited 토글 변경. */
  onToggleLayer: (key: keyof Pick<CalendarLayers, 'issueDues' | 'invited'>, value: boolean) => void
  /** 내 캘린더 목록. */
  calendars: CalendarType[]
  /** 캘린더별 표시 토글. */
  onToggleCalendar: (id: number) => void
  /** 새 캘린더 추가 다이얼로그 열기. */
  onAddCalendar: () => void
  /** 캘린더 편집 다이얼로그 열기. */
  onEditCalendar: (c: CalendarType) => void
  /** 캘린더 모든 일정 삭제(강제 리셋) 확인 흐름 시작. */
  onResetCalendar: (c: CalendarType) => void
  /** 새 태그 만들기 다이얼로그 열기. */
  onAddTag: () => void
  /** 태그 이름·색 바꾸기 다이얼로그 열기. */
  onEditTag: (tag: CalendarTag) => void
  /** 태그 지우기 확인 흐름 시작. */
  onDeleteTag: (tag: CalendarTag) => void
  /** 태그 구독 주소 창 열기. */
  onOpenTagFeed: (tag: CalendarTag) => void
  /** 일정/마감이 있어 점(dot)을 찍을 날짜들. */
  markedDates: Date[]
  /** 작은 달력 범위의 공휴일(WP-3033) — 없으면 토·일 색만. */
  holidays?: HolidayMap
  /**
   * 미니 캘린더 숨김 — 모바일 ☰ 시트 전용(WP-136). 모바일은 날짜 이동을 헤더 제목 버튼의 미니 달력이 맡아,
   * 시트에는 [새 일정]과 캘린더 토글만 남겨 스크롤 없이 한 번에 보이게 한다. 데스크톱 사이드바는 기본값(표시) 그대로.
   */
  hideMiniCalendar?: boolean
}

/** 캘린더 2차 사이드바 — 타이틀 + 새 일정 + 미니 캘린더 + 캘린더별 토글 + 기타 토글.
 *  React.memo — CalendarPage 가 다시 그려져도(일정 창 열기·주소 전이) 사이드바 prop 이 그대로면 미니 달력까지 다시 그리지 않는다(WP-2799). */
export const CalendarSidebar = memo(function CalendarSidebar({
  onNew,
  anchor,
  onSelectDate,
  onMonthChange,
  layers,
  onToggleLayer,
  calendars,
  onToggleCalendar,
  onAddCalendar,
  onEditCalendar,
  onResetCalendar,
  onAddTag,
  onEditTag,
  onDeleteTag,
  onOpenTagFeed,
  markedDates,
  holidays = EMPTY_HOLIDAYS,
  hideMiniCalendar = false,
}: CalendarSidebarProps) {
  // 캘린더 목록 조회 상태(WP-3053) — 페이지와 같은 캐시를 구독한다. 첫 조회가 실패해 목록이 없으면 「내 캘린더」 아래를 실패 안내로 바꾼다.
  // isError 가 아니라 failedWithoutData 라 다시 부르는 동안에도 안내가 남는다(WP-881). 다른 사이드바(그룹 트리 등)와 같은 모양이다.
  const calendarsQuery = useCalendars()
  const calendarsFailed = failedWithoutData(calendarsQuery)
  // 모바일 시트 안에서 시트 밖 다이얼로그를 여는 동작은 시트를 닫는다 — 남으면 다이얼로그를 닫은 뒤에도 본문을 덮는다(WP-578).
  // 버튼은 data-sheet-dismiss, ⋯ 메뉴 항목은 메뉴가 닫힌 뒤 닫는다. 캘린더·레이어 토글은 시트 안에서 이어 고르므로 둔다.
  const rowMenu = useCloseSheetAfterMenu()
  // 새 일정 기본 캘린더(WP-2169) — 서버 실효값, 설정을 아직 모르거나 조회가 실패하면 Works(isDefault) 캘린더. 그 줄에 「기본」 배지를 단다.
  // 쓰기 가능한 캘린더만 — 동기화로 기본 캘린더가 읽기 전용이 되면 설정을 다시 읽기 전에도 배지가 Works 로 옮긴다(새 일정 창과 같은 기준).
  const defaultCalendarId = useDefaultCalendarId(calendars, { writableOnly: true })
  const setDefault = useUpdateCalendarSettings()
  // 미니 달력 점 표식 — 리터럴로 매 렌더 새 prop 을 만들지 않게 markedDates 참조가 같을 땐 다시 계산하지 않는다(WP-2799).
  // 쉬는 날 색(WP-3033)도 같은 modifier 묶음에 — 공휴일 맵이 바뀔 때만 다시 만든다.
  const modifiers = useMemo(() => ({ hasItems: markedDates, ...miniRestDayModifiers(holidays) }), [markedDates, holidays])
  return (
    // 랜드마크 이름(WP-1774) — 스크린리더가 사이드바를 구분하도록 접근 이름을 붙인다.
    <aside aria-label="캘린더 사이드바" className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
      <SidebarTitle icon={<CalendarDays className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />}>캘린더</SidebarTitle>
      {/* 제목 줄 아래만 스크롤한다 — aside 전체가 스크롤이면 접기·고정 버튼이 함께 밀려 올라간다(WP-3398). */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="p-3">
          <Button data-testid="calendar-new-event" className="w-full gap-1" data-sheet-dismiss onClick={onNew}>
            <Plus className="h-4 w-4" /> 새 일정
          </Button>
        </div>

        {/* 미니 월 캘린더 — 선택일=anchor, 날짜/월 선택 시 본문 날짜 이동(양방향). 모바일 시트에선 숨김(헤더 미니 달력이 대신). */}
        {!hideMiniCalendar && (
          <div data-testid="calendar-mini">
            <Calendar
              mode="single"
              // required — 이미 고른 날을 다시 눌러도 선택이 풀리지 않고 onSelect 가 와서 본문이 그 날 자리로 돌아간다(WP-3699).
              required
              selected={anchor}
              month={anchor}
              onSelect={onSelectDate}
              onMonthChange={onMonthChange}
              // WP-3176: 본문 월 뷰 grid 와 이름이 겹치지 않게 「미니 달력 …」으로 구분
              labels={miniCalendarLabels}
              // WP-3142: 클릭 타겟 32px — 칸 높이 2rem(--cell-size), 폭은 사이드바 기본 폭 240 에서 (240-8)/7≈33px. 좌우 패딩은 px-1 로 줄여 폭을 확보한다.
              className="w-full px-1 pb-2 [--cell-size:2rem]"
              // classNames 는 키 단위로 통째 덮어쓰므로 ui/calendar 의 기본 day 클래스(group/day·w-full·고른 날 모서리)를 그대로 싣고 aspect-square 만 h-8 로 바꾼다.
              classNames={{ day: 'group/day relative h-8 w-full p-0 text-center select-none [&:first-child[data-selected=true]_button]:rounded-l-md [&:last-child[data-selected=true]_button]:rounded-r-md' }}
              modifiers={modifiers}
              modifiersClassNames={{ hasItems: miniCalendarDotClass, ...miniRestDayClassNames }}
              dayHoliday={(d) => holidayName(d, holidays)}
            />
          </div>
        )}

        {/* 캘린더 목록 — 로컬("내 캘린더") + 계정별 연동 섹션으로 그룹핑 */}
        {(() => {
          const { local, accounts } = groupCalendarsBySource(calendars)
          // 캘린더 1행 — 체크박스 + 색 점 + 이름 + (읽기전용 배지 | hover 편집). 로컬·연동 공용.
          const renderItem = (c: CalendarType) => {
            const palette = resolvePalette(c.color)
            const visible = isCalendarVisible(layers, c.id)
            const isDefaultTarget = c.id === defaultCalendarId
            return (
              <div
                key={c.id}
                data-testid={`calendar-list-item-${c.id}`}
                // 삭제 뒤 이웃 행으로 초점을 옮기는 표식(WP-3566) — 추가 단추의 data-focus-add 도 같다
                data-focus-row={`calendar-${c.id}`}
                // WP-3142: 행 높이 32px(label·⋮ 모두 32px 이상) — 아래 간격 mb-1 은 행 높이에 흡수한다.
                className="group flex min-h-8 items-center gap-2 text-sm"
              >
                {/* 체크박스·색 점·이름을 label 로 묶어 이름을 눌러도 토글된다(기타 그룹 행과 같은 구조) — 전엔 16px 체크박스만 눌렸다.
                    세로로 행을 채워(self-stretch) 모바일 ☰ 시트의 44px 행 전체가 탭 영역이 된다. 케밥·배지는 label 밖(중첩 상호작용 방지). */}
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch">
                  <Checkbox
                    // label 왼쪽 끝에 붙은 16px 체크박스 — 터치에서 왼쪽으로도 눌리게 넓힌다(WP-734).
                    className={HIT_AREA_COARSE_TIGHT}
                    data-testid={`calendar-toggle-${c.id}`}
                    checked={visible}
                    onCheckedChange={() => onToggleCalendar(c.id)}
                    aria-label={`캘린더 표시: ${c.name}`}
                  />
                  {/* 캘린더 색 점 */}
                  <span
                    className={`size-2.5 shrink-0 rounded-sm ${palette.dotClass}`}
                    aria-hidden="true"
                  />
                  {/* 긴 이름은 말줄임 — 배지·케밥 자리를 남기고, 전체 이름은 title 로 보인다(WP-2169) */}
                  <span className="min-w-0 flex-1 truncate" title={c.name}>
                    {c.name}
                  </span>
                </label>
                {/* 오른쪽 한 칸(WP-2226) — 데스크톱은 칩(기본·읽기 전용)과 케밥을 grid 한 칸에 겹쳐 칩 오른쪽 끝을 맞추고,
                    hover·포커스·메뉴 열림 때 케밥이 칩 자리에 나온다. 칩은 케밥 뒤(DOM 순서)여야 peer 변형이 먹는다.
                    터치는 케밥이 늘 보이므로 flex 로 칩을 케밥 왼쪽에 나란히 둔다. */}
                <div
                  data-testid={`calendar-row-slot-${c.id}`}
                  className="grid shrink-0 items-center justify-items-end pointer-coarse:flex pointer-coarse:gap-2 [&>*]:[grid-area:1/1]"
                >
                  {/* 외부 동기화 캘린더는 케밥 메뉴 없음, 읽기 전용 배지는 아래 (이슈 #501) */}
                  {!c.isReadOnly && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          // focus-visible 노출 추가(키보드 포커스 시 opacity-0로 완전 비가시 상태였음) +
                          // 24x24 최소 터치 타겟(WCAG 2.5.8) 충족을 위해 h-6 w-6로 상향(#709).
                          // 터치 기기(pointer: coarse)는 hover 가 없으므로 상시 노출 + 44px 터치 영역(WP-237).
                          className="peer size-8 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100"
                          data-testid={`calendar-menu-${c.id}`}
                          // 데스크톱에서 케밥에 포커스·메뉴가 열리면 「기본」 칩이 visibility:hidden 으로 접근성 트리에서도 빠지므로,
                          // 기본 캘린더라는 사실을 케밥 이름에 실어 스크린리더 사용자가 잃지 않게 한다(WP-2226 리뷰).
                          aria-label={`${c.name} 메뉴${isDefaultTarget ? ' (기본)' : ''}`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      {/* 이름 쪽으로 펼친다(align=start) — 좁은 사이드바에서 메뉴가 화면 밖으로 밀리지 않게(WP-2169) */}
                      <DropdownMenuContent align="start" onCloseAutoFocus={rowMenu.onCloseAutoFocus}>
                        {/* 새 일정 기본 캘린더로 지정(WP-2169) — 쓰기 가능 캘린더만(읽기 전용은 메뉴 자체가 없다), 이미 기본이면 숨긴다 */}
                        {!isDefaultTarget && (
                          <DropdownMenuItem
                            data-testid={`calendar-set-default-${c.id}`}
                            onClick={() => {
                              rowMenu.closeAfterMenu()
                              setDefault.mutate(c.id)
                            }}
                          >
                            <CalendarCheck className="mr-2 h-3.5 w-3.5" /> 기본으로 지정
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          data-testid={`calendar-edit-${c.id}`}
                          onClick={() => {
                            rowMenu.closeAfterMenu()
                            onEditCalendar(c)
                          }}
                        >
                          <Pencil className="mr-2 h-3.5 w-3.5" /> 편집
                        </DropdownMenuItem>
                        {/* 로컬 캘린더(accountEmail 없음)만 일정 일괄 삭제 허용 */}
                        {!c.accountEmail && (
                          <DropdownMenuItem
                            data-testid={`calendar-reset-${c.id}`}
                            className="text-destructive focus:text-destructive"
                            onClick={() => {
                              rowMenu.closeAfterMenu()
                              onResetCalendar(c)
                            }}
                          >
                            <Trash2 className="mr-2 h-3.5 w-3.5" /> 모든 일정 삭제
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {/* 새 일정 기본 캘린더 표시(WP-2169) — label 밖이라 눌러도 표시 토글과 겹치지 않는다.
                      마우스·트랙패드(pointer: fine)에서만 케밥이 나올 때 invisible(자리 유지)로 가린다 — 터치는 케밥과 나란히 늘 보인다(WP-2226).
                      케밥과 같은 길이로 흐려져 엇갈려 바뀌고(칸이 비지 않게), 흐려지는 동안에도 클릭은 케밥이 받는다(pointer-events-none).
                      「기본」은 케밥 이름이 전하므로 칩은 스크린리더에서 뺀다(aria-hidden). */}
                  {isDefaultTarget && (
                    <Badge
                      variant="secondary"
                      aria-hidden="true"
                      className="h-4 shrink-0 px-1 text-[10px] pointer-events-none transition-[opacity,visibility] pointer-fine:group-hover:invisible pointer-fine:group-hover:opacity-0 pointer-fine:peer-focus-visible:invisible pointer-fine:peer-focus-visible:opacity-0 pointer-fine:peer-data-[state=open]:invisible pointer-fine:peer-data-[state=open]:opacity-0 pointer-coarse:order-first"
                      data-testid="calendar-default-badge"
                    >
                      기본
                    </Badge>
                  )}
                  {c.isReadOnly && (
                    <>
                      <Badge
                        variant="secondary"
                        className="h-4 shrink-0 px-1 text-[10px]"
                        data-testid="calendar-readonly-badge"
                      >
                        읽기 전용
                      </Badge>
                      {/* 터치 전용 빈 칸(WP-2226) — 케밥이 없는 행도 44px 를 비워 칩 오른쪽 끝을 케밥 있는 행과 맞춘다. 데스크톱은 숨김. */}
                      <span aria-hidden="true" className="hidden size-11 pointer-coarse:block" />
                    </>
                  )}
                </div>
              </div>
            )
          }

          return (
            <>
              {/* 내 캘린더(로컬) 섹션 */}
              <div className="mt-2 px-3 pb-2">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    내 캘린더
                  </span>
                  {/* 새 캘린더 추가 버튼 */}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    // 32px 버튼(WP-3142, icon-sm = size-8) — 제목 줄 높이는 음수 마진으로 유지. 터치에서는 눌림 영역만 넓힌다(WP-734).
                    className={`-my-1.5 -mr-1 ${HIT_AREA_COARSE}`}
                    data-testid="calendar-add"
                    data-focus-add
                    aria-label="캘린더 추가"
                    data-sheet-dismiss
                    onClick={onAddCalendar}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </div>
                {/* 목록 조회 실패는 0건이 아니라 모르는 상태 — 빈 목록처럼 두지 않고 안내와 다시 시도를 보인다(WP-3053) */}
                {calendarsFailed ? (
                  <LoadErrorState
                    variant="inline"
                    title="캘린더를 불러오지 못했습니다"
                    queries={[calendarsQuery]}
                    testId="calendar-list-error"
                    // 모바일 ☰ 시트에서도 쓰므로 터치에서는 눌림 높이를 옆 행과 맞춘다(WP-1820).
                    retryClassName="pointer-coarse:h-11"
                  />
                ) : (
                  local.map(renderItem)
                )}
              </div>

              {/* 계정별 연동 섹션 — 헤더: 이메일(일반 표기) + 공급자 회색 pill */}
              {accounts.map((acct) => (
                <div
                  key={acct.email}
                  data-testid={`calendar-account-section-${acct.email}`}
                  className="border-t px-3 pb-2 pt-2"
                >
                  <div className="mb-1.5 flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-muted-foreground">
                      {acct.email}
                    </span>
                    {/* 공급자 pill — "읽기 전용" 배지와 동일 톤 */}
                    <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">
                      {providerLabel(acct.provider)}
                    </Badge>
                  </div>
                  {acct.calendars.map(renderItem)}
                </div>
              ))}
            </>
          )
        })()}

        {/* 태그 — 일정에 붙인 내 분류(Outlook 범주 포함). 걸러 보기는 없고 관리만(WP-714) */}
        <CalendarTagSection
          onAddTag={onAddTag}
          onEditTag={onEditTag}
          onDeleteTag={onDeleteTag}
          onOpenTagFeed={onOpenTagFeed}
          hasLinkedAccount={calendars.some((c) => !!c.accountEmail)}
        />

        {/* 기타 그룹 — 이슈 마감일 + 초대받은 일정 */}
        <div className="px-3 pb-4">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            기타
          </div>
          <label className="mb-1.5 flex cursor-pointer items-center gap-2 text-sm">
            {/* 줄 높이 20px 라 체크박스 눌림 영역을 터치에서 24px 로 넓힌다(WP-734). */}
            <Checkbox
              className={HIT_AREA_COARSE_TIGHT}
              data-testid="calendar-layer-issue-dues"
              checked={layers.issueDues}
              onCheckedChange={(v) => onToggleLayer('issueDues', v === true)}
              aria-label="내 이슈 마감일"
            />
            {/* 이슈 마감일 = 점선 아웃라인 칩과 동일 톤 */}
            <span className="size-2.5 shrink-0 rounded-sm border border-dashed border-primary/60" aria-hidden="true" />
            내 이슈 마감일
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              className={HIT_AREA_COARSE_TIGHT}
              data-testid="calendar-layer-invited"
              checked={layers.invited}
              onCheckedChange={(v) => onToggleLayer('invited', v === true)}
              aria-label="초대받은 일정"
            />
            {/* 초대받은 일정 = 회색 점 */}
            <span className="size-2.5 shrink-0 rounded-sm bg-muted-foreground/50" aria-hidden="true" />
            초대받은 일정
          </label>
        </div>
      </div>
    </aside>
  )
})
