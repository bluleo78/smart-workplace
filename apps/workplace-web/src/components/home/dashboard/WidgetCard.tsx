// 홈 대시보드 보기 모드 위젯 카드(데스크톱 열 배치의 카드 하나, WP-161 에서 Dashboard.tsx 로부터 분리).
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { useInboxActions } from '@/components/layout/InboxContext'
import { bodySectionTitleClass } from '@/components/layout/sidebar-link'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { HIT_AREA_Y_COARSE } from '@/lib/hitArea'

import { entryDeepLink, entryTitle, frameIsCardHeading, isInlineEntry, type ResolvedEntry } from './resolvedEntry'

/** 위젯 카드(일반 뷰) — 카드 프레임(헤더 클릭 시 딥링크 또는 인박스 패널) + 격리된 본문.
 * 높이는 내용만큼이고, 폭·자리는 layoutBlocks 가 정한다(WP-3327). */
export function WidgetCard({ entry, body }: { entry: ResolvedEntry; body: ReactNode }) {
  const Icon = entry.def.icon
  const title = entryTitle(entry)
  const deepLink = entryDeepLink(entry)
  // 알림처럼 deepLink 가 없는 위젯은 헤더 클릭 시 AppRail 의 인박스 패널을 연다(#274).
  const { openInbox } = useInboxActions()
  // 머리말 링크는 글자 높이(20px)만큼만 눌려 터치에서는 위아래로 눌림 영역을 넓힌다(WP-734).
  const headerClassName = `flex items-center gap-2 text-muted-foreground hover:text-ai-accent ${HOME_FOCUS_RING} rounded-sm ${HIT_AREA_Y_COARSE}`
  const headerInner = (
    <>
      {/* shrink-0: 표시 이름이 길어 두 줄이 돼도 아이콘이 flex 축소로 찌그러지지 않게(WP-519). */}
      <Icon className="h-4 w-4 shrink-0" />
      {/* WP-1885: CardTitle(div) 대신 span — 헤딩 의미는 바깥 h2 가 맡는다.
          WP-1941: 글꼴 클래스는 두지 않는다 — h2 의 섹션 제목 토큰을 상속(span 이 덮으면 토큰이 무력화).
          WP-3529: 한글은 낱말 단위로 줄을 바꾸고(break-keep), 띄어쓰기 없는 긴 이름만 어디서든 끊어 카드를 넘지 않게(wrap-anywhere). */}
      <span data-slot="card-title" className="wrap-anywhere break-keep">
        {title}
      </span>
      {entry.kind === 'system' && entry.def.HeaderBadge && <entry.def.HeaderBadge />}
    </>
  )
  // 제목을 숨긴(chromeless) 카탈로그 카드는 위젯 자체 제목이 h2 로 카드 제목을 대신한다 — sr-only h2 를 따로 두면
  // 같은 제목이 두 번 읽힌다(WP-1888). 카탈로그 위젯은 오류·빈 상태까지 늘 WidgetFrame 제목을 그린다는 전제다.
  // 시스템 위젯은 자체 제목이 없어 sr-only h2 를 둔다.
  // 본문은 호스트(WidgetBodyHost)가 그리고 body 로 받는다(WP-2077) — 본문에 줄 헤딩 레벨은 호스트 쪽 headingLevelFor 가 같은 규칙(frameIsCardHeading)으로 정한다.
  const cardHeadingIsFrame = frameIsCardHeading(entry)

  // chromeless: 테두리·제목 헤더 없이 본문만 렌더(새로 만들기처럼 자체 설명적인 위젯용).
  if (entry.cfg.chromeless) {
    return (
      <div
        data-testid="dashboard-widget"
        data-widget={entry.cfg.type}
        data-widget-id={entry.cfg.id}
        data-chromeless="true"
      >
        {/* WP-1885: 제목 헤더를 숨겨도 헤딩 탐색에서는 위젯이 잡히도록 보이지 않는 h2 를 둔다. */}
        {!cardHeadingIsFrame && <h2 className="sr-only">{title}</h2>}
        {body}
      </div>
    )
  }

  // WP-1885: 위젯 제목을 h2 로 — 링크·단추를 헤딩이 감싼다(단추 안에 헤딩 금지). 글꼴은 h2 가 정하고 안쪽 span 은 상속.
  // 링크 없는 머리는 헤딩 안이라 div 대신 flex span(헤딩 안에는 구문 콘텐츠만 허용).
  // h2 는 grid — 자식(알림 단추 등)이 이전처럼 폭 전체로 늘어 눌림 영역이 줄지 않게.
  // WP-1941: 글꼴은 섹션 제목 토큰(14px/20px/600) — 이전엔 본문 상속 16px/400 이라 홈 제목보다 컸다.
  // 링크·단추·span 은 글꼴을 상속하므로 h2 한 곳에서 정한다.
  const heading = (
    <h2 className={`grid ${bodySectionTitleClass}`}>
      {deepLink ? (
        <Link to={deepLink} className={headerClassName}>
          {headerInner}
        </Link>
      ) : entry.cfg.type === 'notifications' ? (
        <button type="button" onClick={(e) => openInbox(e.currentTarget)} className={headerClassName}>
          {headerInner}
        </button>
      ) : (
        <span className="flex items-center gap-2 text-muted-foreground">{headerInner}</span>
      )}
    </h2>
  )
  // 카드 식별 속성 — 두 모양(한 줄·위아래)이 같게 쓴다.
  const cardAttrs = {
    'data-testid': 'dashboard-widget',
    'data-widget': entry.cfg.type,
    'data-widget-id': entry.cfg.id,
  }

  // inline(새로 만들기): 본문이 단추 몇 개뿐이라 제목과 한 줄에 둔다. 좁아지면 본문이 아래로 넘어간다.
  if (isInlineEntry(entry)) {
    return (
      <Card className="flex-row flex-wrap items-center gap-4 px-4 py-3" {...cardAttrs}>
        {heading}
        {body}
      </Card>
    )
  }

  return (
    <Card className="gap-3 py-4" {...cardAttrs}>
      <CardHeader className="px-4">{heading}</CardHeader>
      <CardContent className="px-4">{body}</CardContent>
    </Card>
  )
}
