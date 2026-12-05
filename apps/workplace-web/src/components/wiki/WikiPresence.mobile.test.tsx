// 노트 접속자 — 모바일 시트 경로(WP-1768). 뷰포트는 파일당 하나라 데스크톱 파일(personCard)과 나눠 둔다.
import { act, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import type { PresencePerson } from '@/lib/collab/presence'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { WikiPresence } from './WikiPresence'
import { CHOI, KIM, PARK, PeopleHarness, presenceHandlers as handlers } from './wikiPresenceTestKit'

// 이 파일은 전부 모바일 폭 — compact 시트 경로를 탄다.
mockViewport()

test('모바일 시트 설명 문구', async () => {
  const { user } = renderScreen(<WikiPresence people={[KIM]} compact stale={false} onJump={vi.fn()} />, { handlers })
  await user.click(screen.getByTestId('wiki-presence'))
  expect(await screen.findByText('이름을 누르면 사람 카드, ⌖ 를 누르면 커서 위치로 이동')).toBeInTheDocument()
})


test('모바일: 시트를 연 채 접속자가 모두 나가면 시트가 닫히고, 다른 사람이 다시 들어와도 저절로 열리지 않는다', async () => {
  let setPeople: (p: PresencePerson[]) => void = () => {}
  const { user } = renderScreen(<PeopleHarness initial={[PARK]} compact expose={(f) => (setPeople = f)} />, { handlers })
  await user.click(screen.getByTestId('wiki-presence'))
  expect(await screen.findByTestId('wiki-presence-sheet')).toBeInTheDocument()

  act(() => setPeople([]))
  expect(screen.queryByTestId('wiki-presence')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-presence-sheet')).not.toBeInTheDocument()

  act(() => setPeople([CHOI]))
  expect(screen.getByTestId('wiki-presence-avatar-4')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-presence-sheet')).not.toBeInTheDocument()
})
