// 공용 브레드크럼 — 데스크톱 Page.Header 의 leading(제목 자리)에 「지금 어디인가」를 경로로 보인다(05-page-patterns §B-1 「브레드크럼」).
// 왜: 앱마다 경로를 직접 그리면 구분자·무게·접기가 제각각이 된다. 연락처 조직도(WP-977)에서 만들고 메일·드라이브·노트·이슈(WP-979)로 넓힌다.
import { ChevronRight, MoreHorizontal } from 'lucide-react'
import { Fragment, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { cn } from '@/lib/utils'

import { type BreadcrumbItem,collapseBreadcrumbItems } from './breadcrumb.helpers'

export type { BreadcrumbItem } from './breadcrumb.helpers'

/** 항목 수 기준 접기 상한 — 이보다 많으면(4단계 초과) 시작·마지막만 남기고 가운데를 「…」로 접는다(§B-1 「접기」). */
const DEFAULT_MAX_ITEMS = 4
/** 접은 뒤에도 현재 항목이 받아야 할 최소 폭(px) — 이것도 안 되면 시작점까지 접는다(몇 글자는 보이게, WP-304·WP-979). */
const CURRENT_MIN_WIDTH = 56
/** 시작점을 접으면 빠지는 구분자 하나(14)와 간격 둘(6×2) — 「… › 현재」의 고정 폭은 collapsedWidth 에서 이것을 뺀 값이다. */
const START_SEPARATOR_WIDTH = 26
/** 「… ›」 옆에서 현재 항목이 받아야 할 최소 폭(px) — 이것도 안 되면 currentOnlyWhenTight 화면은 「… ›」도 접는다(WP-3644). */
const CURRENT_TIGHT_WIDTH = 40

/** 경로 줄의 모양 — title: Page.Header 의 제목 자리(기본), row: 본문의 작은 경로 줄. */
type BreadcrumbVariant = 'title' | 'row'

/** 조상 단계가 함께 쓰는 모양 — 긴 이름은 말줄임해 마지막(현재) 항목 자리를 지킨다. */
const ancestorBase = 'block max-w-48 truncate'
// row 의 조상은 줄 높이를 채워 누를 자리를 넓히고 32px 아래로 좁아지지 않는다. 링크·글자도 글자가 세로 가운데여야 하는데,
// flex 로 바꾸면 말줄임이 사라져 block 그대로 content-center 를 쓴다(renderItem 이 className 만 받아도 같은 모양).
const rowAncestor = 'min-w-8 self-stretch content-center'
/** 마지막(현재) 항목 — 제목 무게. 폭이 모자라면 이 항목이 마지막으로 말줄임된다. */
const currentBase = 'block min-w-0 truncate font-semibold text-foreground'
/** 누를 수 있는 단계의 초점 테두리 — 현재 항목도 단추일 수 있어(onSelect) 조상·현재가 함께 쓴다. */
const focusRing = 'rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** 모양별 클래스 조합. */
function variantStyle({ text, ancestor = '', stretch = '', more, collapsedWidth }: {
  /** 글자 크기. */
  text: string
  /** 조상 단계에 더하는 모양. */
  ancestor?: string
  /** nav·ol·li 가 부모 줄 높이를 채울지(row). */
  stretch?: string
  /** 「…」 단추의 크기. */
  more: string
  /** 시작·「…」·현재 줄에서 두 항목을 뺀 고정 폭(px) — 「…」 + 구분자 둘(14×2) + 간격 넷(6×4). */
  collapsedWidth: number
}) {
  return {
    /** 이동 링크(조상 단계) — 옅게, hover 때 진하게. */
    link: cn(
      text,
      ancestorBase,
      focusRing,
      'text-muted-foreground transition-colors hover:text-foreground',
      ancestor,
    ),
    /** 시작점 등 이동할 곳이 없는 항목 — 링크와 같은 색이지만 hover 반응이 없다. */
    plain: cn(text, ancestorBase, 'text-muted-foreground', ancestor),
    current: cn(text, currentBase, focusRing),
    stretch,
    more,
    collapsedWidth,
  }
}

const VARIANTS: Record<BreadcrumbVariant, ReturnType<typeof variantStyle>> = {
  // 제목 자리라 앱 제목(appTitleTextClass)과 같은 15px. 무게는 항목별로 다르다. 「…」 28px → 28 + 28 + 24 = 80.
  title: variantStyle({ text: 'text-[15px] tracking-tight', more: 'h-7 w-7', collapsedWidth: 80 }),
  // 본문 줄은 작은 글자. 「…」 44px(lg 28px) → 44 + 28 + 24 = 96(넓은 쪽 모바일 값으로 셈한다).
  row: variantStyle({
    text: 'text-sm',
    ancestor: rowAncestor,
    stretch: 'self-stretch',
    more: 'w-11 self-stretch lg:w-7',
    collapsedWidth: 96,
  }),
}

function Separator() {
  return (
    <li aria-hidden className="flex shrink-0 items-center">
      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
    </li>
  )
}

/**
 * 항목을 앱이 직접 그리는 훅(WP-979) — 드라이브처럼 경로 항목이 끌어다 놓을 곳이어야 할 때 쓴다.
 * className 은 그 자리의 기본 글자 모양(링크·현재)이라 그대로 붙이면 다른 앱과 같은 모양이 된다. null 을 돌려주면 기본으로 그린다.
 */
export type BreadcrumbRenderItem = (item: BreadcrumbItem, ctx: { current: boolean; className: string }) => ReactNode | null

/**
 * 경로 항목 하나 — onSelect 가 있으면 버튼(현재면 aria-current 를 달고 눌러도 이동하지 않는다), 없으면 현재는 글자(aria-current)·to 는 링크(이력에 쌓이는 이동)·그 밖은 글자만.
 * 현재와 조상을 한 컴포넌트로 그려, 같은 항목이 둘 사이를 오갈 때 renderItem 이 같은 요소를 돌려주면 다시 만들지 않는다 —
 * 누른 상위 단계가 현재가 되어도 같은 단추라 키보드 초점이 남는다(WP-3589).
 */
function PathItem({
  item,
  variant,
  renderItem,
  current,
  shrink = false,
}: {
  item: BreadcrumbItem
  variant: BreadcrumbVariant
  renderItem?: BreadcrumbRenderItem
  /** 지금 위치인 항목. */
  current: boolean
  /** 마지막 자리의 조상(currentMissing) — 최대 폭 없이 남는 폭을 쓰고, 모자라면 줄어들어 말줄임된다(WP-3589). */
  shrink?: boolean
}) {
  const style = VARIANTS[variant]
  const link = cn(style.link, shrink && 'max-w-none')
  // 직접 그리는 현재 항목은 aria-current 도 그쪽이 단다(드라이브 DriveCrumbDropButton).
  const custom = renderItem?.(item, { current, className: current ? style.current : link })
  return (
    <li className={cn('flex min-w-0 items-center', !current && !shrink && 'shrink-0', style.stretch)}>
      {custom != null ? (
        custom
      ) : item.onSelect != null ? (
        <button
          type="button"
          onClick={current ? undefined : item.onSelect}
          aria-current={current ? 'page' : undefined}
          title={item.title}
          data-testid={item.testId}
          className={cn(current ? style.current : link, 'text-left')}
        >
          {item.label}
        </button>
      ) : current ? (
        <span aria-current="page" title={item.title} data-testid={item.testId} className={style.current}>
          {item.label}
        </span>
      ) : item.to != null ? (
        <Link to={item.to} title={item.title} data-testid={item.testId} className={link}>
          {item.label}
        </Link>
      ) : (
        <span title={item.title} data-testid={item.testId} className={cn(style.plain, shrink && 'max-w-none')}>
          {item.label}
        </span>
      )}
    </li>
  )
}

/** 가운데 접힌 단계 — 「…」 버튼을 누르면 접힌 조상을 위에서 아래 순서로 메뉴에 보인다. */
function CollapsedItems({ items, variant }: { items: BreadcrumbItem[]; variant: BreadcrumbVariant }) {
  const navigate = useNavigate()
  const style = VARIANTS[variant]
  return (
    <li className={cn('flex shrink-0 items-center', style.stretch)}>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid="breadcrumb-more"
          aria-label={`숨은 경로 ${items.length}단계 보기`}
          className={cn(
            'flex items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            style.more,
          )}
        >
          <MoreHorizontal className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-w-72">
          {items.map((item) => (
            <DropdownMenuItem
              key={item.key}
              data-testid={item.testId}
              title={item.title}
              disabled={item.to == null && item.onSelect == null}
              onSelect={() => (item.onSelect != null ? item.onSelect() : item.to != null && navigate(item.to))}
            >
              <span className="truncate">{item.label}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}

/** 항목 목록을 한 줄로 그린다 — 접기 판정용 측정 사본과 실제 표시가 같은 마크업을 쓰도록 분리. */
function BreadcrumbRow({
  items,
  hidden,
  variant,
  renderItem,
  currentMissing,
}: {
  items: BreadcrumbItem[]
  hidden: BreadcrumbItem[] | null
  variant: BreadcrumbVariant
  renderItem?: BreadcrumbRenderItem
  currentMissing: boolean
}) {
  const last = items.length - 1
  const out: ReactNode[] = []
  items.forEach((item, i) => {
    if (i > 0) out.push(<Separator key={`sep-${item.key}`} />)
    // 접힌 상태면 시작점 바로 뒤에 「…」을 끼운다. 시작점까지 접혔으면(현재만 남음) 맨 앞에 끼운다.
    if (i === (items.length === 1 ? 0 : 1) && hidden != null && hidden.length > 0) {
      out.push(<CollapsedItems key="collapsed" items={hidden} variant={variant} />, <Separator key="sep-collapsed" />)
    }
    out.push(
      <PathItem key={item.key} item={item} variant={variant} renderItem={renderItem} current={i === last && !currentMissing} shrink={i === last && currentMissing} />,
    )
  })
  return <Fragment>{out}</Fragment>
}

/**
 * 공용 브레드크럼. items 는 시작점(앱 안 최상위 단위)부터 현재까지 순서이고, 마지막 항목이 현재 위치다(currentMissing 이면 상위 단계).
 * - 구분자는 ChevronRight 14px muted 하나(`›`·`/` 글자 금지).
 * - 마지막 항목만 제목 무게(onSelect 가 있으면 같은 모양의 단추), 나머지는 to 가 있으면 링크(Link — 이력에 쌓인다).
 * - maxItems 를 넘거나 폭이 모자라면 시작·마지막만 남기고 가운데를 「…」 메뉴로 접는다. 그래도 현재 항목이 몇 글자도 못 받을 만큼
 *   좁으면(헤더 왼쪽이 AI 런처 앞까지로 줄어든 1024px 등) 시작점까지 접어 「… › 현재」만 남긴다. 그 뒤로는 마지막 항목이 말줄임된다.
 * - currentWhole 이면 현재 항목(이슈 키 같은 식별자)은 최소 폭 대신 전체 폭으로 판정하고, 「… › 현재」도 안 들어가면 「…」를 빼고 현재만 남긴다(WP-3649).
 * currentOnlyWhenTight 를 켠 화면은 현재 항목이 40px 도 못 받으면 「… ›」까지 접어 현재만 남긴다(WP-3644).
 * variant='row' 는 본문의 작은 경로 줄(Page.Header 제목 자리가 아닌 곳)에 쓴다 — 작은 글자에 조상·「…」이 줄 높이를 채운다.
 * 높이는 부모(가로 flex 줄)가 정한다.
 * 폭 판정을 하려면 nav 가 남는 폭을 받아야 한다(flex-1 min-w-0) — Page.Header 에 leadingGrow 를 함께 넘겨 좌측 그룹을 남는 폭만큼 늘린다.
 */
export function Breadcrumb({
  items,
  maxItems = DEFAULT_MAX_ITEMS,
  className,
  'aria-label': ariaLabel = '경로',
  'data-testid': testId = 'breadcrumb',
  renderItem,
  trailing,
  variant = 'title',
  currentMissing = false,
  currentWhole = false,
  currentOnlyWhenTight = false,
}: {
  items: BreadcrumbItem[]
  /**
   * 「… › 현재」로도 현재 항목이 40px 을 못 받을 만큼 좁으면 「… ›」까지 접는다(WP-3644, 노트 머리 줄) — 상위 단계로 갈 길이
   * 경로 밖에도 있는 화면(노트는 왼쪽 페이지 나무)만 켠다.
   */
  currentOnlyWhenTight?: boolean
  /**
   * 지금 위치를 아직(또는 끝내) 모를 때 true — items 의 마지막도 상위 단계이므로 조상 모양으로 그리고 aria-current 를 달지 않는다
   * (폴더를 옮긴 직후·경로 조회 실패, WP-3589).
   */
  currentMissing?: boolean
  /** 현재 항목이 식별자라 말줄임하면 안 될 때 true — 자리를 내려고 시작점, 그다음 「…」까지 뺀다(WP-3649). */
  currentWhole?: boolean
  /** 모양 — 기본은 제목 자리용 'title'. */
  variant?: BreadcrumbVariant
  /** 항목을 직접 그릴 때(끌어다 놓기 대상 등) — 측정 사본은 늘 기본 모양으로 그린다(폭만 재면 된다). */
  renderItem?: BreadcrumbRenderItem
  /**
   * 경로 바로 뒤에 붙는 표식(노트의 AI 생성 배지 등, WP-979). nav 안에 두어야 접기 판정이 그 폭까지 셈한다 —
   * nav 밖 형제로 두고 nav 를 내용 폭으로 줄이면, 한 번 접힌 뒤 nav 폭이 접힌 줄 폭이 되어 넓혀도 다시 펼치지 않는다.
   */
  trailing?: ReactNode
  maxItems?: number
  className?: string
  'aria-label'?: string
  'data-testid'?: string
}) {
  const navRef = useRef<HTMLElement>(null)
  const measureRef = useRef<HTMLOListElement>(null)
  const trailingRef = useRef<HTMLDivElement>(null)
  // 폭 부족 단계 — 0: 다 펼침, 1: 시작·현재만(가운데 접기), 2: 「… › 현재」(시작점까지 접기), 3: 현재만(「…」도 접기 — currentWhole·currentOnlyWhenTight 만).
  // 항목 수로 접히는 경우와 별개로, 다 펼친 사본의 폭이 nav 폭을 넘으면 1, 시작점을 남기면 현재가 필요한 폭(최소 폭, currentWhole 이면 전체 폭)을
  // 못 받으면 2, 「… › 현재」에서도 현재가 필요한 폭(currentWhole 이면 전체 폭, currentOnlyWhenTight 면 40px)을 못 받으면 3.
  const [narrow, setNarrow] = useState<0 | 1 | 2 | 3>(0)
  // 다시 잴 때를 정하는 열쇠 — 보이는 내용(단계 key·글자 이름)이 바뀔 때만. items 배열은 렌더마다 새로 만들어지고
  // to 에는 검색어(q)가 실려, 이들로 잡으면 검색 입력 한 글자마다 다시 잰다.
  const hasTrailing = trailing != null
  const layoutKey = items.map((it) => `${it.key}:${typeof it.label === 'string' ? it.label : ''}`).join('|')

  useLayoutEffect(() => {
    const nav = navRef.current
    const measure = measureRef.current
    if (!nav || !measure || typeof ResizeObserver === 'undefined') return
    // 다 펼친 사본(보이지 않음)의 폭과 nav 가 받은 폭을 비교한다 — 접힌 화면 자체를 재면 다시 펼칠 때를 알 수 없다.
    // 뒤 표식이 있으면 그 폭과 간격(gap-2 = 8px)까지 더한다.
    const trailingWidth = () => (trailingRef.current ? trailingRef.current.offsetWidth + 8 : 0)
    const check = () => {
      const room = nav.clientWidth + 0.5 - trailingWidth()
      if (measure.scrollWidth <= room) return setNarrow(0)
      // 시작·「…」·현재 줄의 폭 — 시작점 li 폭 + 고정 폭(「…」·구분자·간격, 모양별) + 현재 최소 폭(56, currentWhole 이면 전체 폭).
      // offsetWidth 는 소수점을 반올림한다 — 전체 폭은 1px 을 더해, 실제 폭이 조금 커서 경계에서 키가 말줄임되지 않게 한다.
      const { collapsedWidth } = VARIANTS[variant]
      const startWidth = (measure.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0
      const currentFull = (measure.lastElementChild as HTMLElement | null)?.offsetWidth ?? 0
      const besideStart = currentWhole ? currentFull + 1 : CURRENT_MIN_WIDTH
      if (startWidth + collapsedWidth + besideStart <= room) return setNarrow(1)
      // 「… ›」 옆에서 현재가 받아야 할 폭 — 이름이 40px 보다 짧으면 그 폭만 있으면 된다. 사본에서 재므로 「…」을 접었다 폈다 해도 판정이 바뀌지 않는다.
      const besideMore = currentWhole ? currentFull + 1 : Math.min(CURRENT_TIGHT_WIDTH, currentFull)
      const canDropMore = currentWhole || currentOnlyWhenTight
      setNarrow(canDropMore && collapsedWidth - START_SEPARATOR_WIDTH + besideMore > room ? 3 : 2)
    }
    // 즉시 잼을 하지 않는다 — 브라우저가 먼저 레이아웃을 계산한 뒤 ResizeObserver 가 알려 주므로 강제 재레이아웃이 없다(WP-2793).
    const ro = new ResizeObserver(check)
    ro.observe(nav)
    ro.observe(measure)
    if (trailingRef.current) ro.observe(trailingRef.current)
    return () => ro.disconnect()
  }, [layoutKey, hasTrailing, variant, currentWhole, currentOnlyWhenTight])

  const collapsed = collapseBreadcrumbItems(items, narrow > 0 ? 2 : maxItems, { keepStart: narrow < 2 })
  const { visible } = collapsed
  // 3단계는 「…」 자리도 없어 접힌 조상을 보이지 않는다.
  const hidden = narrow === 3 ? null : collapsed.hidden

  return (
    <nav ref={navRef} aria-label={ariaLabel} data-testid={testId} className={cn('relative flex min-w-0 flex-1 items-center gap-2', VARIANTS[variant].stretch, className)}>
      <ol className={cn('flex min-w-0 items-center gap-1.5 whitespace-nowrap', VARIANTS[variant].stretch)}>
        <BreadcrumbRow items={visible} hidden={hidden} variant={variant} renderItem={renderItem} currentMissing={currentMissing} />
      </ol>
      {hasTrailing && (
        <div ref={trailingRef} className="flex shrink-0 items-center">
          {trailing}
        </div>
      )}
      {/* 접기 판정용 측정 사본 — 다 펼친 경로를 보이지 않게 그려 필요한 폭만 잰다(접근성 트리·탭 순서에서 뺀다). */}
      {/* 사본은 0 폭 상자 안에 가둔다 — 그대로 두면 다 펼친 폭만큼 nav·조상 스크롤 폭이 늘어 가로 넘침이 생긴다. */}
      <div aria-hidden inert className="pointer-events-none invisible absolute inset-0 overflow-hidden">
        <ol ref={measureRef} className="flex w-max items-center gap-1.5 whitespace-nowrap">
          <BreadcrumbRow items={items.map((it) => ({ ...it, testId: undefined }))} hidden={null} variant={variant} currentMissing={currentMissing} />
        </ol>
      </div>
    </nav>
  )
}
