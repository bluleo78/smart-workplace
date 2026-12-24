// 앱 공용 Select — shadcn ui/select 를 그대로 내보내되 Select(열 때 배치 고정)·SelectContent(탭바 피하기)·SelectTrigger(값 칸 말줄임)만 감싼다(WP-806·WP-2575).
// 왜 감싸나: overlay/popover.tsx 머리말과 같다(ui/* 직접 수정 금지·뒤집기는 숫자 충돌 여백으로만 가능).
import { type ComponentProps, createContext, useContext, useState } from 'react'

import { Select as UiSelect, SelectContent as UiSelectContent, SelectTrigger as UiSelectTrigger } from '@/components/ui/select'
import { LOCKED_FIELD_CLASS } from '@/lib/busyControl'
import { useMobileTabBarHeight, withTabBarCollisionPadding } from '@/lib/mobileTabBar'
import { cn } from '@/lib/utils'

export {
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectValue,
} from '@/components/ui/select'

// 선택 칸 클래스 — 트리거 자체는 max-w-full 로 부모 폭을 넘지 않게 한다(w-fit 인 칸이 긴 값 때문에 대화상자 밖으로 자라지 않게, WP-2579).
// 값 칸(data-slot=select-value) 클래스 — 값 칸은 기본 block truncate 로 긴 값을 말줄임표(…)로 자른다(WP-2575·WP-2579).
// 왜: ui/select 는 같은 칸에 line-clamp-1(display:-webkit-box 가 있어야 동작)과 flex 를 함께 걸어 line-clamp 가 무력화돼 …없이 잘렸다.
// 두 모드:
//  1) 직접 자식에 .truncate(min-w-0 truncate 이름 span)가 있는 값(IssueStatusSelect·StatusDeleteDialog: 아이콘 + 이름)은 flex 로 둔다 —
//     ui 의 items-center·gap-2 가 그대로 정렬·간격을 맡고, 이름 span 이 아이콘을 뺀 남은 폭만 차지해 자기 …로 잘린다.
//     (inline-block 이면 이름 span 이 칸 폭 100% 로 잡혀 아이콘+간격만큼 칸 밖으로 나가 통째로 숨겨지고 …만 남는다.)
//  2) 그 밖의 값(맨 글자·아이콘+맨 글자·배지·단독 inline-flex)은 block 을 유지한다 — flex 면 text-overflow 가 칸 안쪽 글자에 먹지 않는다.
//     요소 자식은 인라인으로 두고 세로 가운데(align-middle), 칸 폭을 넘지 않게(max-w-full) 한다. 자식에 overflow-hidden 은 걸지 않는다
//     (ring·그림자 배지가 잘린다) — 그래서 요소 안의 긴 글자는 호출부가 min-w-0 truncate span 으로 감싸야 …로 잘린다(IssueStatusSelect·IssueDraftFields 처럼).
//     flex·grid·block·hidden·contents 가 아닌 자식만 inline-block 으로 둔다(svg 는 preflight 가 block 이라 필요 — 그 자식은 자기 display 유지).
//     간격(mr-2)은 뒤에 형제 요소가 있는 자식에만 준다(:not(:last-child)) — 마지막 요소 뒤(단독 래퍼 포함)에는 여백이 없다(flex 모드는 gap 이 맡아 제외).
//     한계: 요소 뒤에 맨 글자가 따라오는 값은 CSS 가 텍스트 노드를 못 골라 그 요소에 간격이 안 붙는다. flex·block·grid 클래스를 가진 자식은
//     inline-block 대상이 아니라 줄이 바뀔 수 있다(지금 값 칸에 그런 자식은 없다).
// twMerge 가 지우는 것은 ui 쪽의 같은 변형 flex 뿐이고 line-clamp-1·items-center·gap-2 는 남는다 —
// display: block 은 Tailwind 가 line-clamp-1 뒤에 내보내는 순서로 이기고, has-[>.truncate]:flex 는 :has 때문에 우선순위가 높아 순서와 상관없이 이긴다(어긋나면 E2E 의 단언이 잡는다).
const VALUE_CELL_CLASS =
  'max-w-full *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate *:data-[slot=select-value]:has-[>.truncate]:flex *:data-[slot=select-value]:[&>*:not(.inline-flex,.flex,.grid,.inline-grid,.block,.hidden,.contents)]:inline-block *:data-[slot=select-value]:[&>*]:max-w-full *:data-[slot=select-value]:[&>*]:align-middle *:data-[slot=select-value]:[&:not(:has(>.truncate))>*:not(:last-child)]:mr-2'

// Radix Select popper 의 기본 충돌 여백(CONTENT_MARGIN) — 여백을 넘기면 기본값이 사라지므로 같은 값에서 출발한다.
const SELECT_DEFAULT_COLLISION_PADDING = 10

// 목록을 열 때 탭바가 보였는가 — Select 가 열림 이벤트에서 찍어 SelectContent 에 넘긴다. null = 아직 연 적 없음(지금 값을 쓴다).
const OpenedWithTabBarContext = createContext<boolean | null>(null)

// 저장하는 동안 잠긴 선택 창인가 — Select 의 locked 를 SelectTrigger 에 넘긴다(WP-3427).
const LockedContext = createContext(false)

/**
 * 선택 창 루트 — 열리는 순간의 탭바 유무를 찍어 둔다.
 * 왜: 배치(popper/item-aligned)를 탭바 높이의 현재 값으로 고르면, 열린 채로 탭바가 나타나거나 사라질 때 배치가 바뀌어
 * Radix 가 목록을 다시 마운트한다(스크롤·포커스가 날아감). 열 때 정한 배치를 닫을 때까지 유지한다.
 * 열림을 부모가 open 으로만 바꾸면(onOpenChange 없이) 찍을 기회가 없어 지금 값을 쓴다.
 *
 * locked — 저장하는 동안 잠근다(WP-3427). disabled 는 칸의 초점을 잃게 하므로, 목록이 열리지 않게 하고 값 변경을 무시한다
 * (닫힌 칸에서 글자를 쳐도 Radix 가 값을 바꾼다). 잠글 수 있는 칸은 처음부터 true/false 로 넘긴다 — 넘기면 열림을 여기서 제어한다.
 */
export function Select({
  open,
  onOpenChange,
  onValueChange,
  locked,
  ...props
}: ComponentProps<typeof UiSelect> & { locked?: boolean }) {
  const tabBar = useMobileTabBarHeight()
  const [openedWithTabBar, setOpenedWithTabBar] = useState<boolean | null>(null)
  // locked 를 받은 칸의 열림 — 부모가 open 을 주지 않아도 잠긴 동안 닫아 둘 수 있게 한다.
  const [innerOpen, setInnerOpen] = useState(false)
  const handleOpenChange = (next: boolean) => {
    if (next && locked) return
    if (next) setOpenedWithTabBar(tabBar > 0)
    setInnerOpen(next)
    onOpenChange?.(next)
  }
  return (
    <OpenedWithTabBarContext.Provider value={openedWithTabBar}>
      <LockedContext.Provider value={!!locked}>
        <UiSelect
          open={locked === undefined ? open : (open ?? innerOpen) && !locked}
          onOpenChange={handleOpenChange}
          onValueChange={locked ? undefined : onValueChange}
          {...props}
        />
      </LockedContext.Provider>
    </OpenedWithTabBarContext.Provider>
  )
}

/** 선택 칸 — ui 의 SelectTrigger 에 값 칸 말줄임 클래스(VALUE_CELL_CLASS)와 잠긴 모양(Select 의 locked)만 더한다. 호출부 className 이 말줄임 클래스보다 뒤에 와서 우선한다. */
export function SelectTrigger({ className, ...props }: ComponentProps<typeof UiSelectTrigger>) {
  const locked = useContext(LockedContext)
  return (
    <UiSelectTrigger
      aria-disabled={locked || undefined}
      className={cn(VALUE_CELL_CLASS, className, locked && LOCKED_FIELD_CLASS)}
      {...props}
    />
  )
}

/**
 * 선택 창 내용 — 모바일 하단 탭바가 보이면 트리거 아래(popper)에 펼치고 탭바를 화면 아래 끝처럼 피한다.
 * 왜 popper 로 바꾸나: 기본 배치(item-aligned)는 충돌 여백을 쓰지 않고 창 끝(10px)까지 펼쳐, 화면 아래쪽 칸에서 연 목록이
 * 탭바 자리까지 내려왔다. 탭바가 없으면(데스크톱·상세 화면) 호출부가 고른 배치 그대로다.
 * 배치는 열 때 찍은 값(Select)으로 고르고, 충돌 여백은 지금 값을 쓴다(여백이 바뀌면 위치만 다시 잡힌다).
 */
export function SelectContent({ position, collisionPadding, ...props }: ComponentProps<typeof UiSelectContent>) {
  const tabBar = useMobileTabBarHeight()
  const withTabBar = useContext(OpenedWithTabBarContext) ?? tabBar > 0
  return (
    <UiSelectContent
      position={position ?? (withTabBar ? 'popper' : undefined)}
      collisionPadding={withTabBarCollisionPadding(collisionPadding, tabBar, SELECT_DEFAULT_COLLISION_PADDING)}
      {...props}
    />
  )
}
