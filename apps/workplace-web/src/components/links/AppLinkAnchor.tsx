// 읽기 화면용 앱 링크 칩 앵커(WP-3174) — 보는 사람 권한으로 받은 카드로 제목을 그린다. 저장된 글은 바꾸지 않고 화면에서만 칩으로 보인다.
import type { ReactNode } from 'react'

import { isAppLinkDenied, shareCardDrivePath } from '@/api/appLinks'
import { useAppHosts, useAppLinkCard } from '@/hooks/queries/useAppLinks'
import { type AppLink, parseAppLink } from '@/lib/appLinks'

import { AppLinkChipLabel } from './AppLinkChipLabel'
import { shownKind } from './shownKind'
import { TextLink } from './TextLink'

interface AppLinkAnchorProps {
  href: string
  /** 칩을 보일 수 없을 때(앱 링크 아님·받는 중·볼 수 없음·조회 실패) 링크 안에 그대로 둘 원래 글자. */
  children: ReactNode
  /** 그때의 링크 모양. */
  className: string
  testId?: string
}

/** 앱 링크 하나 — 카드를 받으면 칩, 아니면 원래 링크. 앵커 요소는 그대로 두고 주소·모양·속 내용만 바꾼다(키보드 초점 유지). */
function ChipAnchor({ link, ...plain }: AppLinkAnchorProps & { link: AppLink }) {
  const { data: card, error } = useAppLinkCard(link)
  // 전에 받은 카드가 있어도 이제 볼 수 없는 대상이면 제목을 거둔다. 일시 오류면 받은 카드를 그대로 쓴다.
  const shown = card && !isAppLinkDenied(error) ? card : null
  return (
    <TextLink
      // 공유 링크를 보는 사람이 공간 구성원이면 드라이브의 그 파일·폴더로 간다 — 채팅 카드·노트 칩과 같은 경로.
      href={(shown && shareCardDrivePath(shown)) ?? plain.href}
      testId={shown ? 'app-link-chip' : plain.testId}
      className={shown ? 'inline-flex max-w-full align-bottom no-underline' : plain.className}
    >
      {shown ? <AppLinkChipLabel kind={shownKind(link, shown)} issueKey={shown.issueKey} title={shown.title} /> : plain.children}
    </TextLink>
  )
}

/** 우리 앱 주소면 칩, 그 밖은 카드를 묻지 않고 원래 링크 그대로. */
export function AppLinkAnchor(props: AppLinkAnchorProps) {
  const link = parseAppLink(props.href, useAppHosts())
  return link ? <ChipAnchor link={link} {...props} /> : <TextLink {...props} />
}
