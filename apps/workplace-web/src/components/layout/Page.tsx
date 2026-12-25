// 페이지 틀 — 헤더(Page.Header)와 본문(Page.Body)이 같은 여백(16px)·폭 기준을 공유한다.
// 왜: 헤더·본문 여백/폭을 화면마다 따로 정해 넓은 화면·읽기 폭 화면에서 좌우 축이 어긋났다(이슈 상세 372px 등).
import { createContext, type ReactNode, type Ref, useContext, useRef } from 'react'
import { useLocation } from 'react-router-dom'

import { HEADER_DOCK_ATTR, HEADER_TITLE_ATTR } from '@/components/layout/headerDensity'
import { useHeaderDensity, useHeaderDensityHeader } from '@/components/layout/HeaderDensityContext'
import { SidebarOpenButton } from '@/components/layout/sidebar/SidebarOpenButton'
import { appTitleTextClass } from '@/components/layout/sidebar-link'
import { useAiChipClamp } from '@/components/layout/useAiChipClamp'
import { mobileRootHeaderClass, mobileRootTitleClass } from '@/components/mobile/headerClass'
import { useMobileChrome } from '@/components/mobile/MobileChromeContext'
import { MobileDetailBar } from '@/components/mobile/MobileDetailBar'
import { useMobileDetailHeader } from '@/components/mobile/MobileDetailContext'
import { MobileHeaderMore } from '@/components/mobile/MobileHeaderMore'
import { MobileHelpButton } from '@/components/mobile/MobileHelpButton'
import { MobileSearchButton } from '@/components/mobile/MobileSearchButton'
import { MobileSidebarSheetTrigger } from '@/components/mobile/MobileSidebarSheetTrigger'
import { NotificationBell } from '@/components/mobile/NotificationBell'
import { useIsMobile } from '@/hooks/useIsMobile'
import { isTabRoot } from '@/lib/mobile/routes'
import { cn } from '@/lib/utils'

type PageWidth = 'full' | 'reading' | 'settings' | 'home'

/** 페이지 좌우 여백 — 헤더·본문·자체 레이아웃 본문의 행이 공유하는 유일한 값. */
export const pageGutterClass = 'px-4'

/** 기본 본문(Page.Body)의 안쪽 여백 — 좌우 페이지 여백 + 상하 16px. 본문 밖에서 같은 모양을 그리는 skeleton 등이 공유. */
export const pageBodyInsetClass = `${pageGutterClass} py-4`

/** reading 폭 — 왼쪽 정렬 768px 제한(mx-auto 금지: 헤더 시작선과 맞추기 위해). */
export const pageReadingWidthClass = 'max-w-3xl'

/** settings 폭 — 설정·관리 폼 전용 왼쪽 정렬 1024px 제한(mx-auto 금지 — reading 과 같은 이유). @container 라 주석 섹션이 본문 폭(뷰포트 아님)으로 2단↔스택을 정한다. */
export const pageSettingsWidthClass = 'max-w-5xl @container'

/**
 * home 폭 — 홈 전용. 제목 줄과 본문을 함께 가운데 1440px 로 모은다(1472 = 1440 + 좌우 페이지 여백 32). 데스크톱에서만 적용.
 * 다른 폭과 달리 mx-auto 를 쓴다 — 제목 줄과 본문이 같은 스크롤바 자리(pageHomeGutterClass)를 비워 기준 폭이 같으므로 시작선이 어긋나지 않는다.
 */
export const pageHomeWidthClass = 'lg:max-w-[1472px] lg:mx-auto'

/**
 * home 폭의 스크롤바 자리 — 제목 줄과 본문 스크롤 영역에 함께 준다. 본문이 넘치든 말든 양쪽이 같은 폭을 오른쪽에서 비워
 * 「편집」 끝과 카드 끝이 맞는다. 8px 같은 고정값 대신 scrollbar-gutter 를 써 플랫폼의 실제 스크롤바 폭(겹침형이면 0)을 따른다.
 * 제목 줄은 자리를 잡으려면 스크롤 컨테이너여야 해 overflow-hidden 을 함께 둔다(h-14 안의 32px 단추라 포커스 링은 잘리지 않는다). 데스크톱에서만.
 */
const pageHomeGutterClass = 'lg:[scrollbar-gutter:stable]'

/** 본문 안 보조 칸(스레드·개인 작업 패널) 상단 소제목 줄 — 페이지 헤더가 아니므로 낮고 옅은 선. */
export const subPaneHeaderClass =
  `flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-border/60 ${pageGutterClass} text-xs font-semibold`

/** 페이지 폭 기준 — Page 가 정하고 Page.Body 가 읽는다(각 폭은 pageReadingWidthClass·pageSettingsWidthClass 참고). */
const PageWidthContext = createContext<PageWidth>('full')

/**
 * 페이지 루트 — 헤더 + 본문을 세로로 쌓는 전체 높이 틀. 폭 기준(width)을 본문에 내려준다.
 */
function PageRoot({
  width = 'full',
  className,
  children,
  'data-testid': testId,
}: {
  width?: PageWidth
  className?: string
  children: ReactNode
  'data-testid'?: string
}) {
  return (
    <PageWidthContext.Provider value={width}>
      <div data-testid={testId} className={cn('flex h-full min-h-0 flex-col overflow-hidden', className)}>
        {children}
      </div>
    </PageWidthContext.Provider>
  )
}

interface PageHeaderProps {
  /** 좌측 제목 — 사이드바 타이틀과 동일한 무게(appTitleTextClass). 생략 시 제목 영역 미렌더(다른 위치 표시자로 대체 가능 — 예: 드라이브의 브레드크럼). */
  title?: ReactNode
  /**
   * 선택: 보이는 제목(title)이 없는 데스크톱 화면의 화면 이름 — 눈에 보이지 않는 h1 로만 둔다(WP-816).
   * 브레드크럼·검색만 있는 헤더(드라이브 등)도 스크린리더의 제목 이동으로 지금 화면을 알 수 있게 한다. title 이 있으면 쓰지 않는다.
   */
  srTitle?: string
  /** 선택: 제목 앞 아이콘/컨트롤(사이드바 타이틀 아이콘과 대칭). 데스크톱 전용 — 모바일 헤더는 제목 폭을 위해 그리지 않는다. */
  icon?: ReactNode
  /** 선택: 제목 옆 보조 메타(키·멤버수·뱃지 등). */
  meta?: ReactNode
  /** 선택: 우측 액션 슬롯(버튼·검색 등). */
  actions?: ReactNode
  /**
   * 선택: 접을 수 있는 보조 단추(사이클·버전·타임라인·설정 등). 제목 자리가 160px보다 좁으면 ⋯ 로 접힌다(WP-1415).
   * actions (주 단추)와 달리 접을 수 있다. 생략하면 접을 것이 없다(기존 actions 만 쓰는 화면은 그대로).
   */
  auxiliaryActions?: ReactNode
  className?: string
  /** 선택: 제목 앞/대신 오는 위치 표시(이슈 ←+브레드크럼, 위키 경로). 데스크톱 전용 — 모바일은 title 사용. */
  leading?: ReactNode
  /**
   * 선택: 좌측 그룹(leading 포함)이 남는 폭을 모두 받게 한다(flex-1). 공용 Breadcrumb 처럼 받은 폭을 재 접기를 정하는 leading 이 켠다(WP-977).
   * 내용 폭만 차지하면 한 번 접힌 경로가 넓어진 창에서 다시 펼쳐질 때를 알 수 없다. 기존 leading(노트·이슈 경로)은 끄고 둔다 — 그들의 @container 판정 폭이 바뀌지 않게.
   */
  leadingGrow?: boolean
  /** 기존 테스트 호환용 testid override(기본 'page-header'). */
  'data-testid'?: string
  /** 모바일 전용: ⋯ 메뉴 밖에 인라인으로 둘 주 액션 하나(보통 ＋ 아이콘 버튼). */
  mobilePrimaryAction?: ReactNode
  /** 모바일 전용: ⬆︎ 공유 버튼(ShareSheetButton, WP-1234) — 주 액션 앞에 둔다. 링크를 딸 수 있는 상세 화면만 넘긴다. */
  mobileShare?: ReactNode
  /**
   * 모바일 전용: ⋯ 메뉴에 담을 내용. 생략하면 actions 전체를 담는다. null 이면 ⋯ 를 두지 않는다
   * (주 액션이 actions 와 같은 버튼일 때 — 같은 testid 가 두 번 렌더되지 않게 페이지가 나눠서 넘긴다).
   */
  mobileActions?: ReactNode
  /** 모바일 전용: ☰(사이드바 시트) 트리거 숨김 — 시트에 볼 것이 없는 화면(메일 계정 없음, U3-R12). */
  mobileHideSheetTrigger?: boolean
  /** 모바일 병합 상세 헤더의 ‹ 동작 재정의(이슈 상세의 출발 화면 복귀 등). */
  mobileOnBack?: () => void
  /**
   * 모바일(lg 미만) 헤더 표시 — 'bar'(기본)는 모바일 헤더(탭 루트/병합 상세)를 그리고, 'hidden' 은 아무것도 그리지 않는다.
   * hidden 이면 상세 헤더로 등록하지도 않아 모듈 레이아웃의 뒤로가기 바가 그대로 남는다(내 작업·첨부 모아보기 등).
   */
  mobile?: 'bar' | 'hidden'
}

/** 모바일 헤더 전용 — 탭 루트에서만 🔍(전체 검색, WP-1354)·「?」(도움말, WP-1505)·🔔 를 이 순서로 보인다. useLocation 구독을 모바일 분기에 가둬 데스크톱 헤더가 경로 변경마다 재렌더되지 않게 분리. */
function MobileTabRootActions() {
  const { pathname } = useLocation()
  const chrome = useMobileChrome()
  return isTabRoot(pathname, chrome?.slots) ? (
    <>
      <MobileSearchButton />
      <MobileHelpButton />
      <NotificationBell />
    </>
  ) : null
}

/**
 * 컨텐츠 영역 표준 헤더 바 — 모바일/데스크톱 헤더로 분기만 한다.
 * 분기를 컴포넌트 경계로 나눠 AI 칩 클램프·AI 가용성 구독은 데스크톱에서만, 상세 헤더 등록은 모바일에서만 돈다.
 */
function PageHeaderImpl({ mobile = 'bar', ...props }: PageHeaderProps) {
  const isMobile = useIsMobile()
  if (!isMobile) return <DesktopPageHeader {...props} />
  return mobile === 'hidden' ? null : <MobilePageHeader {...props} />
}

/**
 * 모바일 헤더 — 탭 루트 헤더(큰 제목 + 🔍·🔔) 또는 모바일 상세 안의 병합 상세 헤더(‹ + 제목 + ✦).
 * 우측 클러스터 [⬆︎ 공유] [주 액션] [⋯ 메뉴(나머지 actions)] [☰ 사이드바 시트]. icon·leading·meta 는 모바일에서 렌더하지 않음.
 */
function MobilePageHeader({
  title,
  actions,
  className,
  mobilePrimaryAction,
  mobileShare,
  mobileActions,
  mobileHideSheetTrigger = false,
  mobileOnBack,
  'data-testid': testId = 'page-header',
}: Omit<PageHeaderProps, 'mobile'>) {
  // 모바일 상세(ResponsiveModuleLayout 상세 분기) 안이면 등록 → 레이아웃의 뒤로가기 바 대신 이 헤더가 ‹·✦ 를 품는다(U1-1).
  const detail = useMobileDetailHeader(true)
  // 액션을 가로 스크롤 줄로 늘어놓지 않고 ⋯ 로 접어 제목 폭을 지킨다(U1-2).
  const menu = mobileActions === undefined ? actions : mobileActions
  const cluster = (
    <>
      {mobileShare}
      {mobilePrimaryAction}
      {menu != null && menu !== false && (
        <MobileHeaderMore>{menu}</MobileHeaderMore>
      )}
      {!mobileHideSheetTrigger && <MobileSidebarSheetTrigger />}
    </>
  )
  if (detail) {
    // 병합 상세 헤더: ‹ + 제목(17px) + 클러스터 + ✦. 페이지 icon(프로젝트로 돌아가기 등)은 ‹ 가 대신하므로 그리지 않는다.
    return (
      <MobileDetailBar
        data-testid={testId}
        className={className}
        title={title ?? detail.title}
        trailing={cluster}
        onBack={mobileOnBack}
      />
    )
  }
  // 탭 루트 헤더: MobileListHeader 와 같은 규격(h-14·좌16·22px bold) + 우측 [클러스터] [🔍] [?] [🔔] (U1-3·WP-1354, 「?」 도움말은 WP-1505).
  // 하단 구분선 없음 — MobileListHeader(채팅·작업)와 같게, 큰 제목 헤더는 본문과 한 면으로 보인다(U3-R3).
  return (
    <header data-testid={testId} className={cn('relative z-[45] bg-background', mobileRootHeaderClass, className)}>
      {/* icon 은 모바일에서 생략 — 장식 아이콘은 제목 폭을 위해, 인터랙티브 컨트롤(캘린더 이동)은 페이지가 헤더 아래 도구 줄로 옮긴다. */}
      {title != null ? <h1 className={mobileRootTitleClass}>{title}</h1> : <div className="flex-1" />}
      {cluster}
      <MobileTabRootActions />
    </header>
  )
}

/**
 * 데스크톱 헤더 바 — h-14·border-b 고정 바로 사이드바 헤더(sidebarTitleClass)와 한 선 정렬.
 * 페이지가 필요할 때만 둔다(옵션). 홈 canvas-header 패턴을 컴포넌트화한 것.
 */
function DesktopPageHeader({
  title,
  srTitle,
  icon,
  leading,
  leadingGrow = false,
  meta,
  actions,
  auxiliaryActions,
  className,
  'data-testid': testId = 'page-header',
}: Omit<PageHeaderProps, 'mobile'> & { auxiliaryActions?: ReactNode }) {
  // 상단 가운데 틀(AI 칩, 비서가 없으면 검색 트리거 — WP-1324·WP-1353)이 있으면 좌측 그룹을 그 경계 앞에서 자른다(위치 실측).
  // 틀이 없으면(모바일) 훅이 제한을 푼다.
  const leftGroupRef = useRef<HTMLDivElement>(null)
  // 제목 자리가 160px보다 좁으면 보조 단추를 ⋯ 로 접는다(WP-1415).
  // 그래도 모자라 상단 가운데 단추가 헤더 안으로 들어오면(docked, WP-1611) 틀이 좌측 그룹 위에 없으므로 자르기를 푼다.
  const { folded, docked } = useHeaderDensity()
  const width = useContext(PageWidthContext)
  useAiChipClamp(leftGroupRef, docked)
  const registerHeader = useHeaderDensityHeader()
  // 오른쪽 액션 묶음이 있는지 — 헤더 넣기 자리의 오른쪽 간격도 이것으로 정한다(WP-1611).
  const hasActions = Boolean(actions || auxiliaryActions)
  return (
    <header
      ref={registerHeader}
      data-ai-has-auxiliary-actions={auxiliaryActions != null}
      data-testid={testId}
      // relative z-45 — Sonner 토스트(index.css 에서 z-index:40 으로 하향)보다 위에 오도록 해
      // 헤더 우측 액션 버튼(검색/업로드 등)이 토스트에 클릭을 뺏기지 않게 함 (#715).
      // Dialog/Popover/Select 등 오버레이(z-50)보다는 낮게 유지해 모달이 헤더에 가리지 않게 함.
      className={cn(
        'relative z-[45] flex h-14 shrink-0 items-center border-b bg-background',
        width === 'home' && ['lg:overflow-hidden', pageHomeGutterClass],
        className,
      )}
    >
      {/* 내부 정렬 래퍼 — 본문과 같은 페이지 여백(pageGutterClass) 축. 넓은 화면에서도 가운데로 몰리지 않는다(#880). */}
      {/* home 폭만 예외 — 래퍼를 본문과 같은 식으로 좁혀 함께 가운데로 모은다(구분선을 가진 header 는 그대로 끝까지). */}
      <div
        className={cn(
          'flex w-full min-w-0 items-center justify-between gap-2',
          pageGutterClass,
          width === 'home' && pageHomeWidthClass,
        )}
      >
        {/* AI 칩은 fixed(레일·옆 패널 폭에 따라 이동) — 좌측 그룹이 칩 좌측 경계를 넘지 않게 useAiChipClamp 가 max-width 를 실측해 둔다.
            줄어드는 것은 제목·위치 표시(truncate/min-w-0)이고, icon 슬롯(캘린더 이동 버튼 등)은 shrink-0 로 온전히 남긴다. */}
        {/* leadingGrow 면 좌측 그룹이 남는 폭을 모두 받는다(flex-1) — 공용 Breadcrumb 가 그 폭을 재 접을지 정한다(WP-977). 오른쪽 actions 는 shrink-0 이라 위치가 같다. */}
        {/* 헤더 넣기 단계(docked, WP-1611)에서는 좌측 그룹이 자기 내용보다 좁아질 수 있다 — 경로의 줄어들지 않는 조각(구분자·「…」)이
            그룹 밖으로 넘쳐 헤더 단추 밑에 비치지 않게 그룹 경계에서 자른다. overflow-clip-margin 4px 는 ← 단추의 포커스 링(3px)이 잘리지 않을 여유. */}
        <div
          ref={leftGroupRef}
          data-ai-left-group
          className={cn('flex min-w-0 items-center gap-2', leadingGrow && 'flex-1', docked && 'overflow-clip [overflow-clip-margin:4px]')}
        >
          {/* 숨긴 앱 메뉴를 여는 버튼(WP-3398) — 이 그룹 밖에 두면 상단 가운데 단추를 피하는 계산이 옛 값으로 남는다. */}
          <SidebarOpenButton />
          {icon != null && <div className="flex shrink-0 items-center">{icon}</div>}
          {leading}
          {/* 말줄임으로 잘린 제목은 호버 시 전체 값을 툴팁으로 보인다(WP-3137) — 문자열 제목만 title 속성에 쓸 수 있고, 노드 제목은 그대로 둔다. */}
          {/* leading 이 없는 제목에만 표식을 단다 — 밀도 측정이 제목 앞 요소(사이드바 여는 단추·icon 슬롯) 폭을 빼고 제목 자리를 잰다(WP-3539).
              leading(경로)은 자리에 따라 스스로 줄어 앞 폭이 배치 결과를 따라 바뀌므로 빼지 않는다. */}
          {title != null && (
            <h1
              {...(leading == null && { [HEADER_TITLE_ATTR]: '' })}
              className={cn(appTitleTextClass, 'truncate')}
              title={typeof title === 'string' ? title : undefined}
            >
              {title}
            </h1>
          )}
          {/* 숨김 h1 도 다른 화면의 h1 과 같은 페이지 제목 타이포 규격(15px/700)을 유지해 getComputedStyle 일관성을 지킨다(WP-3101). */}
          {title == null && srTitle && <h1 className={cn(appTitleTextClass, 'sr-only')}>{srTitle}</h1>}
          {meta}
        </div>
        {/* 상단 가운데 단추 자리(WP-1611) — 제목 자리가 모자라면 TopCenterSlot 이 AI 동그라미·검색·「?」 상자를 여기로 옮긴다(다시 마운트 없이 — 포커스·검색 팔레트 유지).
            [data-ai-actions] 밖 형제라 --ai-actions-width(숨긴 떠 있는 틀의 위치)에 들지 않는다 — 숨긴 틀이 돌아갈 자리에 남아 복귀를 판정한다.
            ml-auto: 좌측 그룹이 자기 폭만 차지해도 단추가 액션 바로 앞에 붙는다. mr-2(8px) + 헤더 gap-2(8px) = 액션 앞 16px — 떠 있을 때의 정지선 간격과 같다.
            액션이 없으면 이 자리가 맨 끝이라 mr-2 를 빼 오른쪽 끝을 페이지 여백 축(액션이 있었다면 그 끝)에 맞춘다.
            평소에는 hidden(display:none)이라 gap·폭을 차지하지 않는다. 표식은 HEADER_DOCK_ATTR 하나로 쓴다(선택자 중복 방지). */}
        <div
          {...{ [HEADER_DOCK_ATTR]: '' }}
          className={cn('ml-auto flex shrink-0 items-center gap-2', hasActions && 'mr-2', !docked && 'hidden')}
        />
        {hasActions && (
          <div data-ai-actions className="flex shrink-0 items-center gap-2">
            {auxiliaryActions != null && (folded ? <MobileHeaderMore>{auxiliaryActions}</MobileHeaderMore> : auxiliaryActions)}
            {actions}
          </div>
        )}
      </div>
    </header>
  )
}

interface PageBodyCommon {
  children: ReactNode
  'data-testid'?: string
}

/**
 * Page.Body props — padded 여부로 갈리는 판별 유니온.
 * padded=false 는 스크롤 요소를 화면이 소유하므로 scrollRef 를 받지 않는다(넘기면 조용히 무시되던 것을 타입 오류로 막음).
 */
export type PageBodyProps =
  | (PageBodyCommon & {
      padded?: true
      /** 안쪽 여백(pageBodyInsetClass) 여부 — false 면 스크롤·폭은 그대로 두고 여백만 비운다(행이 끝까지 닿는 띠 목록 등). */
      inset?: boolean
      /** 스크롤 영역(바깥 div) ref — 무한 스크롤 sentinel root 등. */
      scrollRef?: Ref<HTMLDivElement>
      /** 안쪽 내용 div(page-body-content)에 붙는다. */
      className?: string
    })
  | (PageBodyCommon & {
      padded: false
      inset?: never
      scrollRef?: never
      /** 바깥 flex 컨테이너에 붙는다. */
      className?: string
    })

/**
 * 페이지 본문 — padded(기본)면 스크롤 영역 + pageBodyInsetClass 여백(inset=false 면 여백 없음) + 페이지 폭 상한.
 * padded=false 는 자체 레이아웃 본문(마스터-디테일·그리드·채팅) — 스크롤·여백은 화면이 소유하고 행은 pageGutterClass 를 쓴다.
 */
function PageBody({ padded = true, inset = true, scrollRef, className, children, 'data-testid': testId }: PageBodyProps) {
  const width = useContext(PageWidthContext)
  if (!padded) {
    return <div data-testid={testId} className={cn('flex min-h-0 flex-1', className)}>{children}</div>
  }
  return (
    <div
      ref={scrollRef}
      data-testid={testId ?? 'page-body'}
      className={cn('min-h-0 flex-1 overflow-y-auto', width === 'home' && pageHomeGutterClass)}
    >
      <div
        data-testid="page-body-content"
        className={cn(
          inset && pageBodyInsetClass,
          width === 'reading' && pageReadingWidthClass,
          width === 'settings' && pageSettingsWidthClass,
          width === 'home' && pageHomeWidthClass,
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

/** 페이지 틀 — `<Page width>` + `Page.Header` + `Page.Body`. */
export const Page = Object.assign(PageRoot, { Header: PageHeaderImpl, Body: PageBody })
