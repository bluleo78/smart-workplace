// 글자 없는 아이콘의 이름 보기 — 마우스는 hover·키보드 포커스 툴팁, 터치(pointer: coarse)는 hover 가 없어 탭 팝오버로 보인다(WP-991).
// 관계 줄 상태 아이콘처럼 이름 글자를 빼고 아이콘만 남긴 곳이 쓴다. 아이콘 자체의 aria-label 은 그대로 두고 눈에 보이는 이름만 더한다.
// 마우스·키보드 분기의 포커스 자리는 role=button 이고 이름은 내용에서 얻는다(내용 이름이 없으면 label). 이름이 이미 읽은 글은 설명에서 뺀다 —
// 이름이 label 을 담으면(또는 label 이 이름이면) 설명은 detail 글만, 남은 설명마저 이름에 담겼거나 비면 설명(aria-describedby)을 끈다(WP-2841).
// 툴팁 글은 툴팁이 열린 동안만 그려진 내용에서 잰다(Radix 는 열렸을 때만 설명을 잇는다) — 숨은 사본을 따로 그리지 않아 읽음 표시처럼 많이 그려지는 곳의 DOM 을 늘리지 않는다.
import { type ReactNode, useCallback, useId, useLayoutEffect, useRef, useState } from 'react'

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
  // 열린 툴팁의 눈에 보이는 내용(전체 글)과 그 안의 detail — Radix 는 같은 내용을 화면 읽기용 사본(role=tooltip)에 한 번 더 그리므로
  // 사본 안의 요소는 잡지 않는다(콜백 ref). 툴팁이 닫히면 요소가 빠지고, 마지막으로 잰 글은 남겨 둔다.
  // 툴팁 열기는 Radix 안쪽 상태라 IconHint 가 다시 그려지지 않으므로, 내용이 붙는 순간(콜백 ref)에 잰다. detail 은 그 안에서 찾는다.
  const [ownName, setOwnName] = useState<string | null>(null)
  const [measured, setMeasured] = useState<{ full: string; detail: string } | null>(null)
  // 눈에 보이는 툴팁의 detail 자리 id — 이름이 label 을 읽을 때 설명을 이 자리(살아 있는 글)로 잇는다.
  const detailId = useId()
  // 툴팁이 열린 동안의 상태 — detail 자리로 설명을 이을 때 닫힌 동안 없는 id 를 가리키지 않게 한다.
  const [open, setOpen] = useState(false)
  // 처음 붙을 때만 잰다(콜백이 바뀌지 않게) — 많이 그려지는 읽음 표시에서 다시 그릴 때마다 글을 다시 돌지 않게.
  const measureContent = useCallback((el: HTMLElement | null) => {
    if (!el || el.closest('[role="tooltip"]')) return
    const full = iconHintTriggerName(el)
    const detailNode = el.querySelector('[data-icon-hint-detail]')
    const detailText = detailNode ? iconHintTriggerName(detailNode) : ''
    setMeasured((prev) => (prev && prev.full === full && prev.detail === detailText ? prev : { full, detail: detailText }))
  }, [])
  // 의존성을 일부러 두지 않는다 — 내용(children)이 바뀌어도 이름을 다시 읽어야 하고, 같은 값이면 React 가 다시 그리지 않아 무한 갱신이 아니다.
  // 한계: 이름은 IconHint 가 다시 그려질 때만 잰다 — 자식이 스스로 aria-label 을 바꾸면(부모 갱신 없이) 낡을 수 있다.
  // 의존성 없는 effect 경고는 위 이유로 끈다(상태 값이 같으면 다시 그리지 않는다).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (triggerRef.current) setOwnName(iconHintTriggerName(triggerRef.current))
  })
  const labelText = label.replace(/\s+/g, ' ').trim()
  // 이름이 label 을 읽는가 — 내용 이름이 비면 label 이 이름이고, 아니면 내용 이름이 label 을 낱말 단위로 담을 때.
  const nameHasLabel = ownName === '' || (ownName !== null && nameRepeatsText(ownName, labelText))
  // 설명을 어떻게 둘지 — srLabel 이 있으면 늘 끈다(WP-2836 — 긴 label 은 호출처가 다른 곳에서 읽는다).
  const mode: DescriptionMode | null = shortName
    ? 'off'
    : ownName === null
      ? null
      : descriptionMode(ownName === '' ? labelText : ownName, nameHasLabel, detail ? measured : undefined)
  // 이름이 label 을 읽고 detail 이 있으면 설명은 눈에 보이는 detail 자리(id)로 잇는다 — 글이 스스로 바뀌어도(상대 시각 등) 설명이 따라간다.
  // 그때 Radix 의 화면 읽기용 사본은 쓰이지 않으므로 글자 하나(label)로 줄여, 내용 사본이 겹쳐 그려져 detail 의 id·testid 가 둘이 되지 않게 한다.
  const tooltipAriaLabel = shortName ?? (detail && nameHasLabel ? label : undefined)
  // 트리거에 넘길 aria-describedby — 끌 때 undefined, detail 자리로 이을 때는 열린 동안만 그 id(닫히면 그 요소가 없다).
  // 그 밖은 넘기지 않아 Radix 값(열렸을 때 툴팁)을 둔다 — undefined 라도 넘기면 Radix 값을 덮는다.
  const describedBy =
    mode === 'off' ? { 'aria-describedby': undefined } : mode === 'detail' ? { 'aria-describedby': open ? detailId : undefined } : {}
  const content = detail ? (
    <>
      <span className="block font-medium">{label}</span>
      <span id={detailId} data-icon-hint-detail="" className="contents">
        {detail}
      </span>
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
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          {/* 이름 글자가 없으므로 키보드로도 닿게 포커스를 받는다(포커스 때 툴팁이 뜬다).
              role=button 으로 이름을 갖게 한다. srLabel 이거나 같은 글을 되읽으면 설명을 끈다. aria-describedby 는 끌 때·detail 만 이을 때만 넘긴다 — undefined 라도 넘기면 Radix 값을 덮는다. */}
          <span
            ref={triggerRef}
            role="button"
            tabIndex={0}
            aria-label={ownName === '' ? label : undefined}
            {...describedBy}
            className="flex shrink-0 items-center rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            data-testid={testId}
          >
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent aria-label={tooltipAriaLabel}>
          {/* 글을 재려고 감싼다(display: contents 라 모양은 그대로). */}
          <span ref={measureContent} className="contents">
            {content}
          </span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

/** 설명을 두는 방식 — 끔 · detail 자리만 · 툴팁 전체(Radix 기본). */
type DescriptionMode = 'off' | 'detail' | 'tooltip'

/**
 * 이름이 이미 읽은 글은 설명에서 빼고 고른다. measured 가 undefined 면 detail 이 없는 것, null 이면 아직 재지 않은 것(null 을 돌려준다).
 * 이름이 label 을 읽으면 남는 설명은 detail 글뿐이고, 그마저 비었거나 이름이 담았으면 끈다. 아니면 툴팁 전체 글을 이름이 담았을 때만 끈다.
 */
function descriptionMode(
  name: string,
  nameHasLabel: boolean,
  measured: { full: string; detail: string } | null | undefined,
): DescriptionMode | null {
  if (measured === undefined) return nameHasLabel ? 'off' : 'tooltip'
  if (measured === null) return null
  if (nameHasLabel) return !measured.detail || nameRepeatsText(name, measured.detail) ? 'off' : 'detail'
  return nameRepeatsText(name, measured.full) ? 'off' : 'tooltip'
}
