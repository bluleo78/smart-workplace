// 글자 없는 아이콘의 이름 보기 — 마우스는 hover·키보드 포커스 툴팁, 터치(pointer: coarse)는 hover 가 없어 탭 팝오버로 보인다(WP-991).
// 관계 줄 상태 아이콘처럼 이름 글자를 빼고 아이콘만 남긴 곳이 쓴다. 아이콘 자체의 aria-label 은 그대로 두고 눈에 보이는 이름만 더한다.
import type { ReactNode } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsCoarsePointer } from '@/hooks/useIsCoarsePointer'

export function IconHint({
  label,
  srLabel,
  detail,
  children,
  'data-testid': testId,
}: {
  /** 툴팁·팝오버에 보일 이름. */
  label: string
  /** 화면 읽기용 짧은 이름(팝오버 대화상자 이름·툴팁이 읽히는 글). 없으면 label — 긴 label 이 두 번 읽히지 않게(WP-2836). */
  srLabel?: string
  /** 이름 아래에 덧붙일 내용(읽음 표시의 읽은 시각·사람 목록, WP-1176). 없으면 이름만. */
  detail?: ReactNode
  /** 이름을 붙일 아이콘. */
  children: ReactNode
  'data-testid'?: string
}) {
  const isCoarse = useIsCoarsePointer()
  const content = detail ? (
    <>
      <span className="block font-medium">{label}</span>
      {detail}
    </>
  ) : (
    label
  )

  if (isCoarse) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          {/* 14px 아이콘만으론 옆 링크를 잘못 누르기 쉽다 — 음수 여백으로 줄 높이는 그대로 두고 탭 영역만 넓힌다(옆 간격 8px 안쪽). */}
          <button
            type="button"
            className="-my-2.5 -ml-1.5 -mr-1 flex shrink-0 items-center py-2.5 pl-1.5 pr-1"
            data-testid={testId}
          >
            {children}
          </button>
        </PopoverTrigger>
        {/* 팝오버 대화상자가 이름을 갖게 label 을 준다(detail 은 이름에 섞지 않는다, WP-2075). */}
        <PopoverContent aria-label={srLabel ?? label} className="w-auto px-3 py-1.5 text-xs">{content}</PopoverContent>
      </Popover>
    )
  }

  return (
    // 앱 루트에 툴팁 공급자가 없어 직접 감싼다(DisabledReasonTooltip 과 같은 방식).
    // 목록을 훑는 마우스에 툴팁이 줄마다 번쩍이지 않게 IssueSidebar 와 같은 200ms 지연을 둔다.
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* 이름 글자가 없으므로 키보드로도 닿게 포커스를 받는다(포커스 때 툴팁이 뜬다). */}
          <span
            tabIndex={0}
            className="flex shrink-0 items-center rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            data-testid={testId}
          >
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent aria-label={srLabel}>{content}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
