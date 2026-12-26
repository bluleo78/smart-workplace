// 노트 접속자 목록 → 사람 카드(WP-1768) — 이름·아바타를 누르면 카드, 커서 이동은 편집 중인 사람의 ⌖ 단추만.
import { act, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import type { PresencePerson } from '@/lib/collab/presence'
import { renderScreen } from '@/test/renderScreen'

import { WikiPresence, WikiPresenceList } from './WikiPresence'
import { CHOI, KIM, PARK, PeopleHarness, presenceHandlers as handlers } from './wikiPresenceTestKit'

const BOT: PresencePerson = { userId: 9, name: '리뷰봇', aiWriting: true, editing: false, clientIds: [3] }


test('접속자 이름을 누르면 사람 카드가 열리고 커서로 이동하지 않는다', async () => {
  const onSelect = vi.fn()
  const { user } = renderScreen(<WikiPresenceList people={[KIM, PARK]} onSelect={onSelect} />, { handlers })
  await user.click(within(screen.getByTestId('wiki-presence-row-2')).getByTestId('person-card-trigger-2'))
  expect(await screen.findByTestId('person-card')).toBeInTheDocument()
  expect(onSelect).not.toHaveBeenCalled()
})

test('편집 중인 사람에게만 「커서로 이동」 단추가 있고 누르면 onSelect 가 불린다', async () => {
  const onSelect = vi.fn()
  const { user } = renderScreen(<WikiPresenceList people={[KIM, PARK, BOT]} onSelect={onSelect} />, { handlers })
  await user.click(screen.getByRole('button', { name: '김철수 커서로 이동' }))
  expect(onSelect).toHaveBeenCalledWith(KIM)
  expect(screen.getByRole('button', { name: '리뷰봇 커서로 이동' })).toBeInTheDocument()
})

test('보는 중인 사람에게는 이동 단추가 없다', () => {
  renderScreen(<WikiPresenceList people={[PARK]} onSelect={vi.fn()} />, { handlers })
  expect(screen.queryByRole('button', { name: /커서로 이동/ })).not.toBeInTheDocument()
  expect(screen.getByText('보는 중')).toBeInTheDocument()
})

test('카드 안을 눌러도 접속자 팝오버가 닫히지 않는다', async () => {
  const { user } = renderScreen(<WikiPresence people={[KIM, PARK]} compact={false} stale={false} onJump={vi.fn()} />, { handlers })
  await user.click(screen.getByTestId('wiki-presence'))
  await user.click(await screen.findByTestId('person-card-trigger-3'))
  const card = await screen.findByTestId('person-card')
  await user.click(card)
  expect(screen.getByTestId('wiki-presence-popover')).toBeInTheDocument()
  expect(screen.getByTestId('person-card')).toBeInTheDocument()
})

const LEE: PresencePerson = { userId: 5, name: '이영희', aiWriting: true, editing: false, clientIds: [5] }

test('접속자가 넷이면 아바타 셋과 「+1」, AI 작성 중인 사람이 ✦ 배지와 함께 맨 앞이고, 누르면 목록 팝오버가 열린다', async () => {
  // derivePeople 이 AI 작성 중인 사람을 맨 앞으로 정렬해 넘긴다 — 이 화면은 받은 순서대로 앞 3명만 그린다.
  const people = [LEE, KIM, PARK, CHOI]
  const { user } = renderScreen(<WikiPresence people={people} compact={false} stale={false} onJump={vi.fn()} />, { handlers })
  const header = screen.getByTestId('wiki-presence')
  const avatars = within(header).getAllByTestId(/^wiki-presence-avatar-/)
  expect(avatars).toHaveLength(3)
  expect(within(header).getByTestId('wiki-presence-more')).toHaveTextContent('+1')
  expect(avatars[0]).toHaveAttribute('data-testid', 'wiki-presence-avatar-5')
  expect(within(header).getByTestId('wiki-presence-ai-5')).toBeInTheDocument()

  await user.click(header)
  const pop = await screen.findByTestId('wiki-presence-popover')
  expect(pop).toHaveTextContent('이 노트를 보고 있는 사람 4')
  expect(within(pop).getByTestId('wiki-presence-row-5')).toHaveTextContent('AI 작성 중')
  expect(within(pop).getByTestId('wiki-presence-row-3')).toHaveTextContent('보는 중')
})


test('줄인 모양(condensed)은 한 명이면 아바타, 둘 이상이면 인원수 동그라미 하나이고 이름·목록은 같다(WP-3644)', async () => {
  const one = renderScreen(<WikiPresence people={[PARK]} compact={false} condensed stale={false} onJump={vi.fn()} />, { handlers })
  expect(screen.getByTestId('wiki-presence-avatar-3')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-presence-count')).not.toBeInTheDocument()
  one.unmount()

  const { user } = renderScreen(<WikiPresence people={[LEE, KIM, PARK, CHOI]} compact={false} condensed stale={false} onJump={vi.fn()} />, { handlers })
  const header = screen.getByRole('button', { name: '이 노트를 보고 있는 사람 4명 — 목록 보기' })
  expect(within(header).queryAllByTestId(/^wiki-presence-avatar-/)).toHaveLength(0)
  expect(within(header).queryByTestId('wiki-presence-more')).not.toBeInTheDocument()
  expect(within(header).getByTestId('wiki-presence-count')).toHaveTextContent(/^4$/)
  await user.click(header)
  const pop = await screen.findByTestId('wiki-presence-popover')
  expect(within(pop).getAllByTestId(/^wiki-presence-row-/)).toHaveLength(4)
})

test('목록을 연 채 접속자가 모두 나가면 팝오버가 닫히고, 다른 사람이 다시 들어와도 저절로 열리지 않는다', async () => {
  let setPeople: (p: PresencePerson[]) => void = () => {}
  const { user } = renderScreen(<PeopleHarness initial={[PARK]} compact={false} expose={(f) => (setPeople = f)} />, { handlers })
  await user.click(screen.getByTestId('wiki-presence'))
  expect(await screen.findByTestId('wiki-presence-popover')).toBeInTheDocument()

  act(() => setPeople([]))
  expect(screen.queryByTestId('wiki-presence')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-presence-popover')).not.toBeInTheDocument()

  act(() => setPeople([CHOI]))
  expect(screen.getByTestId('wiki-presence-avatar-4')).toBeInTheDocument()
  // 열림 상태가 남아 있으면 새 접속자가 오는 순간 누르지도 않은 팝오버가 열린다.
  expect(screen.queryByTestId('wiki-presence-popover')).not.toBeInTheDocument()
})
