// 새 탭 본문 링크 하나 — 평문 링크(LinkedText)와 앱 링크 칩(AppLinkAnchor)이 같이 쓴다.
import type { MouseEvent, ReactNode } from 'react'

/** 본문 링크 기본 모양 — 밑줄, 공백 없는 긴 URL 도 줄바꿈. */
export const LINK_CLASS = 'text-primary underline underline-offset-2 break-all'

/**
 * 새 탭 링크(noopener). click 은 위로 올려 보내지 않는다(채팅 행 클릭·탭 툴바 노출과 겹치지 않게).
 * 채팅 목록의 길게 누르기 뒤 click 은 목록이 캡처 단계에서 먼저 삼키므로(useMessageListLongPress) 여기 stopPropagation 과 충돌하지 않는다.
 */
export function TextLink({
  href,
  children,
  className = LINK_CLASS,
  testId,
}: {
  href: string
  children: ReactNode
  /** 주면 기본 모양을 통째로 바꾼다. */
  className?: string
  testId?: string
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-testid={testId}
      onClick={(e: MouseEvent) => e.stopPropagation()}
      className={className}
    >
      {children}
    </a>
  )
}
