// 평문 안의 URL 을 새 탭 링크로 그리는 공용 컴포넌트 — 채팅 본문(WP-874)·캘린더 일정 설명이 같이 쓴다.
// 어떤 문자열을 링크로 볼지는 규칙 묶음(lib/textLinks 의 CHAT_LINK_RULES·CALENDAR_LINK_RULES)이 정한다.
import { Fragment, type ReactNode, useMemo } from 'react'

import { AppLinkAnchor } from '@/components/links/AppLinkAnchor'
import { createAppLinkChipGate } from '@/components/links/appLinkChipCap'
import { LINK_CLASS, TextLink } from '@/components/links/TextLink'
import { useAppHostsWhen } from '@/hooks/queries/useAppLinks'
import { isBareLink, splitAppLinks } from '@/lib/bareLink'
import { CHAT_LINK_RULES, type LinkRules, splitLinks } from '@/lib/textLinks'

/**
 * 평문 한 조각 — URL 만 링크로 바꾸고 나머지(줄바꿈 포함)는 그대로 둔다. 기본 규칙은 채팅.
 * renderPlain 을 주면 URL 이 아닌 글자 조각을 그 함수로 그린다 — 채팅 본문의 이슈 키 링크(WP-1237)가 URL 안의 「WP-12」를 건드리지 않게.
 */
export function LinkedText({
  text,
  rules = CHAT_LINK_RULES,
  linkTestId,
  renderPlain,
  appLinkChips = false,
}: {
  text: string
  rules?: LinkRules
  linkTestId?: string
  renderPlain?: (text: string, key: string) => ReactNode
  /** 주소 그대로인 앱 링크를 제목 칩으로 보인다(WP-3174). 카드 조회가 필요해 켠 곳에서만 동작한다. */
  appLinkChips?: boolean
}) {
  const appHosts = useAppHostsWhen(appLinkChips)
  const segments = useMemo(() => (appHosts ? splitAppLinks(text, rules, appHosts) : splitLinks(text, rules)), [text, rules, appHosts])
  // 칩으로 보일 조각 번호 — 주소 그대로인 앱 링크를 문서 순서로 상한까지.
  const chipIndexes = useMemo(() => {
    const out = new Set<number>()
    if (!appHosts) return out
    const allow = createAppLinkChipGate(appHosts)
    segments.forEach((s, i) => {
      if (s.type === 'link' && isBareLink(s.href, s.text) && allow(s.href)) out.add(i)
    })
    return out
  }, [segments, appHosts])
  return (
    <>
      {segments.map((s, i) => {
        if (s.type === 'text') return renderPlain ? <Fragment key={i}>{renderPlain(s.text, `p${i}`)}</Fragment> : s.text
        return chipIndexes.has(i) ? (
          <AppLinkAnchor key={i} href={s.href} className={LINK_CLASS} testId={linkTestId}>
            {s.text}
          </AppLinkAnchor>
        ) : (
          <TextLink key={i} href={s.href} testId={linkTestId}>
            {s.text}
          </TextLink>
        )
      })}
    </>
  )
}
