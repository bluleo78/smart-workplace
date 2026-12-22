// 위젯 본문 렌더(WP-161 에서 Dashboard.tsx 로부터 분리) — 카탈로그 본문 지연 로딩(Suspense) + 시스템/카탈로그 분기, 시스템 본문 아홉 개는 registry 에 정적 import(WP-2076).
import { createElement, memo, Suspense } from 'react'

import { Skeleton } from '@/components/ui/skeleton'

import { getChatWidget } from '../widgets/chatWidgetRegistry'
import { type WidgetHeadingLevel, WidgetHeadingLevelProvider } from '../widgets/WidgetFrame'
import type { ResolvedEntry } from './resolvedEntry'

/** 카탈로그 위젯 본문 — chatWidgetRegistry 의 기존 컴포넌트를 재사용. 미등록 타입은 아무것도 렌더하지 않는다(방어적). */
function CatalogWidgetBody({
  type,
  params,
  headingLevel,
}: {
  type: string
  params?: Record<string, unknown> | null
  headingLevel: WidgetHeadingLevel
}) {
  const ChatComponent = getChatWidget(type)
  if (!ChatComponent) return null
  // JSX(`<ChatComponent .../>`)로 렌더하면 react-hooks/static-components 가 "렌더 중 컴포넌트 생성"으로 오탐(false
  // positive)한다 — getChatWidget 은 매 호출 동일 lazy 참조를 반환하는 안정 레지스트리 조회일 뿐 신규 생성이 아니다.
  // createElement 로 우회(AIChatPanel 의 동일 레지스트리 조회 패턴과 동등한 동작).
  // 위젯 제목(WidgetFrame)의 헤딩 레벨은 놓인 카드가 정한다 — 카드 제목(h2) 아래면 3(WP-1888).
  return (
    <WidgetHeadingLevelProvider level={headingLevel}>
      {/* 캘린더 위젯만 홈 카드에서 캘린더 표시 설정을 따른다(WP-2199) — AI 채팅 패널의 같은 위젯은 AI 가 말한 일정이 그대로 보여야 한다. */}
      {createElement(ChatComponent, { params: params ?? undefined, ...(type === 'calendar' ? { followCalendarLayers: true } : {}) })}
    </WidgetHeadingLevelProvider>
  )
}

/** 카드 제목(h2) 아래 위젯 제목의 기본 헤딩 레벨 — 렌더 기본값과 메모 비교가 같은 값을 쓴다(WP-2929). */
const DEFAULT_HEADING_LEVEL: WidgetHeadingLevel = 3

type EntryBodyProps = {
  entry: ResolvedEntry
  frameHeadingLevel?: WidgetHeadingLevel
}

/**
 * EntryBody 의 메모 비교(WP-2929) — 본문이 받는 입력이 모두 같으면 같은 props 로 본다.
 * 편집 전환 때 enterEdit 의 cfg 복사·resolveEntries 로 entry 가 값은 같은 새 객체가 되어 위젯 본문 전부가 다시 그려졌다
 * (저사양에서 「편집」 진입이 느린 원인). entry 참조가 아니라 본문이 실제로 쓰는 값만 비교해 그 재렌더를 없앤다.
 * 비교 항목(frameHeadingLevel·kind·def·cfg.type·cfg.count·cfg.params)이 본문이 받는 입력 전부다.
 * ⚠️ 본문에 새 입력(cfg 의 다른 필드 등)을 넘기게 되면 여기 비교에도 반드시 더해야 한다 — 빠뜨리면 값이 바뀌어도 화면이 갱신되지 않는다.
 * frameHeadingLevel 기본값(DEFAULT_HEADING_LEVEL)은 비교 전에 맞춰 undefined 와 3 을 같게 본다.
 */
function sameEntryBodyProps(a: EntryBodyProps, b: EntryBodyProps): boolean {
  return (
    (a.frameHeadingLevel ?? DEFAULT_HEADING_LEVEL) === (b.frameHeadingLevel ?? DEFAULT_HEADING_LEVEL) &&
    a.entry.kind === b.entry.kind &&
    a.entry.def === b.entry.def &&
    a.entry.cfg.type === b.entry.cfg.type &&
    a.entry.cfg.count === b.entry.cfg.count &&
    // params 는 참조 비교 — 얕은 복사한 cfg 는 같은 params 참조를 유지하고, 설정 변경은 새 객체를 만든다.
    a.entry.cfg.params === b.entry.cfg.params
  )
}

/**
 * 위젯 본문(카탈로그 본문 지연 로딩 Suspense + 시스템/카탈로그 분기 — 시스템 본문 아홉 개는 registry 에 정적 import, WP-2076) — 데스크톱·모바일 카드(보기·편집)가 공통으로 쓴다.
 * frameHeadingLevel: 카탈로그 위젯 제목(WidgetFrame)의 헤딩 레벨.
 */
function EntryBodyImpl({ entry, frameHeadingLevel = DEFAULT_HEADING_LEVEL }: EntryBodyProps) {
  // 시스템 본문 아홉 개는 registry 에 정적 import 라 지연 로딩이 없어 Suspense 가 필요 없다 — 감싸면
  // 공짜 폴백(h-20) 자리만 더해 둔다(WP-2076 리뷰 후속 ④). 카탈로그 본문만 lazy 라 그때만 멈춘다.
  // ⚠️ 훗날 시스템 본문에 lazy·suspend 요소를 넣으면 이 분기에도 Suspense 가 필요하다 — 그때 없애면
  // 폴백이 라우트 수준(페이지 전체)으로 새므로 함께 되돌려야 한다.
  if (entry.kind === 'system') return <entry.def.Component count={entry.cfg.count} />
  return (
    <Suspense fallback={<Skeleton className="h-20 w-full" />}>
      <CatalogWidgetBody type={entry.cfg.type} params={entry.cfg.params} headingLevel={frameHeadingLevel} />
    </Suspense>
  )
}

/** 위젯 본문 — 입력(sameEntryBodyProps 비교 항목)이 같으면 다시 그리지 않는다(WP-2929). */
export const EntryBody = memo(EntryBodyImpl, sameEntryBodyProps)
