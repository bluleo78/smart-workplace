import type { ComponentProps } from 'react'

import { SandboxedHtmlFrame } from '@/components/SandboxedHtmlFrame'
import { useDisplayPreferences } from '@/hooks/queries/useDisplayPreferences'
import { mailHtmlBaseFontPx } from '@/lib/bodyFontSize'

/**
 * 메일 HTML 본문 iframe — 본문 글자 크기 설정(WP-2269)을 여기서만 구독한다.
 * iframe 은 앱 CSS 변수를 못 읽어 기본 크기(16px×배율)를 문서에 넣는다(보통이면 넣지 않는다).
 * 패널 전체가 설정 변경에 다시 그려지지 않게 구독을 이 얇은 래퍼로 좁혔다.
 *
 * 설정을 처음 조회하는 동안은 iframe 을 만들지 않고 같은 자리·크기의 빈 칸만 둔다.
 * sandbox 라 문서 바깥 CSS 를 넣을 수 없어 크기는 srcDoc 에 박아야 하는데, 조회가 늦게 끝나 srcDoc 이 바뀌면
 * iframe 이 다시 만들어져 깜빡이고 스크롤 위치를 잃는다. 조회가 실패하거나 로그인 전(비활성)이면 기다릴 것이 없으니 기본 크기로 바로 그린다.
 */
export function MailHtmlFrame(props: Omit<ComponentProps<typeof SandboxedHtmlFrame>, 'baseFontPx'>) {
  const { data, isPending, fetchStatus } = useDisplayPreferences()
  if (isPending && fetchStatus !== 'idle') return <div data-testid="mail-html-frame-pending" aria-busy="true" className={props.className} />
  return <SandboxedHtmlFrame {...props} baseFontPx={mailHtmlBaseFontPx(data?.bodyFontSize)} />
}
