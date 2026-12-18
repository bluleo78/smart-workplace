// 메일 할 일 완료 계열 카드의 「인용 · 시각 · 이슈 키」 한 줄(WP-2394·WP-2395) — 「완료」·「완료된 듯」·「직접 완료」 카드가 같이 쓴다.
import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { formatListTime } from '@/lib/formatters'
import { issueKeyPath } from '@/lib/mailTodo'

/**
 * (앞머리)·근거 인용(없으면 생략)·시각(없으면 생략)·이슈 키(없으면 생략)를 「 · 」로 잇는 한 줄. 인용은 근거 메일 경로가 있으면 그 메일 링크로 만든다.
 * 직접 완료 카드(WP-2973)는 인용 대신 앞머리(보낸 사람 · 메일 제목 링크)를 싣고 시각 표기를 바꿔 쓴다.
 */
export function MailTodoMetaLine({
  lead,
  quoteLabel = '',
  excerpt,
  mailUrl,
  mailLinkTestId = '',
  at,
  formatAt = formatListTime,
  issueKey,
}: {
  /** 줄 맨 앞에 싣는 조각(예: 보낸 사람 · 메일 제목 링크) — 없으면 생략. */
  lead?: ReactNode
  /** 인용 앞 머리말(예: 「받은 답장:」). 인용이 있을 때만 쓴다. */
  quoteLabel?: string
  excerpt?: string | null
  /** 근거 메일 앱 내 경로 — 없으면 링크 없이 글자만. */
  mailUrl?: string | null
  mailLinkTestId?: string
  /** 표시 시각(ISO) — 없으면 생략. */
  at: string | null | undefined
  /** 시각 표기 — 기본은 목록 시간(formatListTime). */
  formatAt?: (at: string) => string
  issueKey: string | null | undefined
}) {
  const issueHref = issueKey ? issueKeyPath(issueKey) : null
  const parts: ReactNode[] = []
  if (lead) parts.push(lead)
  if (excerpt) {
    const quote = `「${excerpt}」`
    parts.push(
      <>
        {quoteLabel}{' '}
        {mailUrl ? (
          <Link to={mailUrl} data-testid={mailLinkTestId} className="rounded hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            {quote}
          </Link>
        ) : (
          quote
        )}
      </>,
    )
  }
  if (at) parts.push(formatAt(at))
  if (issueKey) {
    parts.push(
      issueHref ? (
        <Link to={issueHref} className="font-medium text-primary hover:underline">
          {issueKey}
        </Link>
      ) : (
        issueKey
      ),
    )
  }
  return (
    <p className="mt-1.5 pl-6 text-xs text-muted-foreground break-words">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && ' · '}
          {part}
        </Fragment>
      ))}
    </p>
  )
}
