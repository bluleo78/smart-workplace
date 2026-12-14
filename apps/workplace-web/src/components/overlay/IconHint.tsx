// 글자 없는 아이콘의 이름 보기 — 마우스는 hover·키보드 포커스 툴팁, 터치(pointer: coarse)는 hover 가 없어 탭 팝오버로 보인다(WP-991).
// 관계 줄 상태 아이콘처럼 이름 글자를 빼고 아이콘만 남긴 곳이 쓴다. 아이콘 자체의 aria-label 은 그대로 두고 눈에 보이는 이름만 더한다.
// 마우스·키보드 분기의 포커스 자리는 role=button 이고 이름은 내용에서 얻는다(내용 이름이 없으면 label). 내용 이름이 툴팁 전체 글
// (label + detail 의 글자)을 낱말 단위로 이미 담고 있으면 툴팁 설명(aria-describedby)을 꺼 같은 글을 두 번 읽지 않는다(WP-2841).
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { iconHintTriggerName, nameRepeatsText } from '@/components/overlay/iconHintTriggerName'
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
  /**
   * 화면 읽기용 짧은 이름 — 터치 팝오버 대화상자 이름이 되고, 마우스·키보드에서는 툴팁 설명(aria-describedby)을 끈다(WP-2836).
   * 아이콘(children)이 같은 짧은 이름을 aria-label 로 갖고, 긴 label 은 호출처가 다른 곳(줄의 화면 읽기 글 등)에서 읽혀야 한다 —
   * 마우스·키보드에서 label 은 눈으로만 보인다. 빈 문자열은 없는 것으로 본다.
   */
  srLabel?: string
  /** 이름 아래에 덧붙일 내용(읽음 표시의 읽은 시각·사람 목록, WP-1176). 없으면 이름만. */
  detail?: ReactNode
  /** 이름을 붙일 아이콘. */
  children: ReactNode
  'data-testid'?: string
}) {
  const isCoarse = useIsCoarsePointer()
  // 빈 문자열 srLabel 은 없는 것으로 맞춘다 — 터치(이름)·마우스(설명 끄기) 분기가 같은 판정을 쓰게.
  const shortName = srLabel || undefined
  // 정밀 분기 트리거의 내용 이름 — 그린 뒤 DOM 에서 읽는다. 훅 규칙상 분기 앞에서 부르며 터치 분기에서는 ref 가 비어 아무것도 안 한다.
  const triggerRef = useRef<HTMLSpanElement>(null)
  // detail 이 있을 때만 쓰는 툴팁 전체 글의 숨은 사본 — hidden 이라 접근성 트리에서 빠지고, 글자만 재는 데 쓴다.
  // detail 이 없으면 전체 글은 label 그대로라 사본을 그리지 않는다(읽음 표시·관계 줄처럼 많이 그려지는 곳의 DOM 을 늘리지 않게).
  const fullRef = useRef<HTMLSpanElement>(null)
  const [ownName, setOwnName] = useState<string | null>(null)
  const [measuredFull, setMeasuredFull] = useState<string | null>(null)
  // 의존성을 일부러 두지 않는다 — 내용(children)이 바뀌어도 이름을 다시 읽어야 하고, 같은 값이면 React 가 다시 그리지 않아 무한 갱신이 아니다.
  // 한계: 이름은 IconHint 가 다시 그려질 때만 잰다 — 자식이 스스로 aria-label 을 바꾸면(부모 갱신 없이) 낡을 수 있다.
  // 의존성 없는 effect 경고는 위 이유로 끈다(상태 값이 같으면 다시 그리지 않는다).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (triggerRef.current) setOwnName(iconHintTriggerName(triggerRef.current))
    if (fullRef.current) setMeasuredFull(iconHintTriggerName(fullRef.current))
  })
  const fullText = detail ? measuredFull : label.replace(/\s+/g, ' ').trim()
  // srLabel 이 있으면 늘 설명을 끈다(WP-2836 — 긴 label 은 호출처가 다른 곳에서 읽는다).
  // 그 밖에 내용 이름이 비면 label 이 이름이 되므로 detail 이 없을 때만 설명을 끈다. 이름이 있으면 툴팁 전체 글이 이름에 낱말 단위로 담겼을 때 끈다.
  const suppressDescription =
    !!shortName ||
    (ownName !== null && (ownName === '' ? !detail : nameRepeatsText(ownName, fullText ?? '')))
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
        <PopoverContent aria-label={shortName ?? label} className="w-auto px-3 py-1.5 text-xs">{content}</PopoverContent>
      </Popover>
    )
  }

  return (
    // 앱 루트에 툴팁 공급자가 없어 직접 감싼다(DisabledReasonTooltip 과 같은 방식).
    // 목록을 훑는 마우스에 툴팁이 줄마다 번쩍이지 않게 IssueSidebar 와 같은 200ms 지연을 둔다.
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* 이름 글자가 없으므로 키보드로도 닿게 포커스를 받는다(포커스 때 툴팁이 뜬다).
              role=button 으로 이름을 갖게 한다. srLabel 이거나 같은 글을 되읽으면 설명을 끈다. aria-describedby 는 끌 때만 넘긴다 — undefined 라도 넘기면 Radix 값을 덮는다. */}
          <span
            ref={triggerRef}
            role="button"
            tabIndex={0}
            aria-label={ownName === '' ? label : undefined}
            {...(suppressDescription ? { 'aria-describedby': undefined } : {})}
            className="flex shrink-0 items-center rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            data-testid={testId}
          >
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent aria-label={shortName}>{content}</TooltipContent>
      </Tooltip>
      {/* 글자를 재는 사본은 body 로 포털한다 — 행 안에 두면 행의 textContent 에 툴팁 글이 섞인다. */}
      {detail &&
        createPortal(
          <span ref={fullRef} hidden>
            {content}
          </span>,
          document.body,
        )}
    </TooltipProvider>
  )
}
