import { Link } from 'react-router-dom'

import { AiIcon } from './AiIcon'
import { aiSignalBadgeClass, type AiSignalVariant } from './aiMarker'

/** 배지 안의 AI 표식 — ✨ 아이콘은 장식(aria-hidden)이고, AI 판단 신호임은 sr-only 글자로 스크린리더에 전한다
 *  (action 배지처럼 children 에 "AI"가 없는 경우에도 SR 사용자가 AI 표식을 인지). 링크 하나를 유지해야 해 배지를 쓰지 못하는
 *  AI별 보기 칩(WP-3423)도 이것을 쓴다. */
export function AiSignalMark({ hideIcon }: { hideIcon?: boolean }) {
  return (
    <>
      <span className="sr-only">AI </span>
      {!hideIcon && <AiIcon className="h-3 w-3" aria-hidden="true" />}
    </>
  )
}

// ③ AI 판단신호 배지 — AI가 기존 콘텐츠에 매긴 라벨(회신필요/분류/확인필요 등).
// icon-led: action/info 둘 다 미니 ✨ 보유(아이콘 유무로 비-AI 신호와 구분). reason 있으면 호버 툴팁(title).
// to 주어지면 <Link>(페이지 이동 — ctrl/cmd/가운데 클릭 새 탭 등 기본 동작 유지), onClick 이면 <button>(필터 등 인터랙션), 아니면 <span>.
export function AiSignalBadge({
  variant,
  reason,
  onClick,
  to,
  id,
  className,
  children,
  hideIcon,
  'data-testid': testId,
}: {
  variant: AiSignalVariant
  reason?: string
  onClick?: (e: React.MouseEvent) => void
  to?: string
  // WP-1899: 접근 설명(aria-describedby) 참조용 id — 주어지면 root 요소(Link/button/span)에 그대로 단다.
  id?: string
  className?: string
  // WP-2636: 아이콘 없이 글자만(AI 상자 안처럼 컨테이너가 이미 AI 표식을 가진 곳). sr-only 'AI' 안내는 유지한다.
  hideIcon?: boolean
  children: React.ReactNode
  'data-testid'?: string
}) {
  const cls = className
    ? `${aiSignalBadgeClass(variant)} ${className}`
    : aiSignalBadgeClass(variant)
  const inner = (
    <>
      <AiSignalMark hideIcon={hideIcon} />
      {children}
    </>
  )
  if (to) {
    return (
      <Link to={to} id={id} data-testid={testId} title={reason} className={`${cls} hover:opacity-90`}>
        {inner}
      </Link>
    )
  }
  if (onClick) {
    return (
      <button type="button" id={id} data-testid={testId} title={reason} onClick={onClick} className={`${cls} hover:opacity-90`}>
        {inner}
      </button>
    )
  }
  return (
    <span id={id} data-testid={testId} title={reason} className={cls}>
      {inner}
    </span>
  )
}
