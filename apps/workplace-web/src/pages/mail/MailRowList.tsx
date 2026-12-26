// MailRowList — 메일 목록(role=list)의 창 렌더링(WP-3280). 100통을 넘으면 화면 근처 행과 고정 행만 그리고 나머지는 빈 자리(spacer)로 둔다.
// 행 JSX 는 페이지가 renderRow 로 준다(행에 붙는 동작은 페이지의 것).
import { Fragment, type ReactNode, useMemo, useState } from 'react'

import { isConversationRow } from '@/lib/mailConversation'
import type { EmailMessageSummary } from '@/types/mailMessage'

import { useMailRowWindow } from './useMailRowWindow'

type Props = {
  /** 화면 순서의 목록 행. */
  messages: readonly EmailMessageSummary[]
  /** 목록을 감싼 스크롤 요소. */
  scrollEl: HTMLElement | null
  /** 바뀌면(다른 메일함·검색) 옛 스크롤 앵커를 버린다. */
  resetKey: string
  /** 범위 밖이어도 그릴 메일 id. */
  pinnedIds: readonly number[]
  /** 펼친 대화의 대표 메일 id — 펼친 높이와 접힌 높이를 따로 기억한다. 바뀔 때만 새 집합을 준다. */
  expandedIds: ReadonlySet<number>
  /** 아직 재지 않은 행의 어림 높이 — 렌더마다 새로 만들지 않는 함수를 준다. */
  estimate: (m: EmailMessageSummary) => number
  /** 행 하나 — position(0부터)·setSize 는 창 렌더링이 켜졌을 때만 온다. 반환 요소에 key 는 필요 없다. */
  renderRow: (m: EmailMessageSummary, position?: number, setSize?: number) => ReactNode
}

/** 메일 행 목록을 그린다 — 100통 이하면 전부, 넘으면 보이는 행만. */
export function MailRowList({ messages, scrollEl, resetKey, pinnedIds, expandedIds, estimate, renderRow }: Props) {
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  // 키·어림 높이·고정 키는 메모한다 — 렌더마다 새 배열이면 스크롤 구독이 다시 걸리거나(키·높이) 그릴 행을 다시 계산한다(고정 키).
  const keys = useMemo(() => messages.map((m) => String(m.id)), [messages])
  // 펼친 채 다른 보기로 갔다 오면 접혀 있다 — 펼친 때 잰 높이를 접힌 행에 쓰면 그만큼 빈 자리가 남는다.
  const heightKeys = useMemo(
    () => messages.map((m) => (isConversationRow(m) && expandedIds.has(m.id) ? `${m.id}:expanded` : String(m.id))),
    [messages, expandedIds],
  )
  const estimates = useMemo(() => messages.map(estimate), [messages, estimate])
  const pinned = pinnedIds.join(',')
  const pinnedKeys = useMemo(() => (pinned === '' ? [] : pinned.split(',')), [pinned])
  const { segments, offsets, onFocusCapture, onBlurCapture } = useMailRowWindow({
    keys,
    heightKeys,
    estimates,
    scrollEl,
    listEl,
    pinnedKeys,
    resetKey,
  })
  return (
    // WP-3162 행만 목록으로 감싼다 — 목록 끝·빈 상태 등은 list 밖(직계 자식은 listitem 만). 블록 div 라 스크롤·레이아웃은 그대로.
    <div
      ref={setListEl}
      role="list"
      aria-label="메일 목록"
      data-testid="mail-list-items"
      onFocusCapture={onFocusCapture}
      onBlurCapture={onBlurCapture}
    >
      {segments
        ? segments.map((s) =>
            s.kind === 'row' ? (
              <Fragment key={messages[s.index].id}>{renderRow(messages[s.index], s.index, messages.length)}</Fragment>
            ) : (
              <div
                key={`spacer-${s.from}`}
                aria-hidden="true"
                data-testid="mail-list-spacer"
                style={{ height: offsets[s.to] - offsets[s.from] }}
              />
            ),
          )
        : messages.map((m) => <Fragment key={m.id}>{renderRow(m)}</Fragment>)}
    </div>
  )
}
