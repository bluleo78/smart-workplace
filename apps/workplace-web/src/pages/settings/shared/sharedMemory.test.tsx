// 설정 › AI 비서 › 메모리 「공용 메모리」 탭(SharedMemoryTab, WP-386) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 공간 묶음·개수·공간 검색칸(10개 초과), 서버 검색(q)·일치 개수, 직접 추가 payload·행 메타, 권한별 고치기(PATCH)·지우기(DELETE), 조직 읽기 전용,
// 공간 없음, 가득 찬 공간, 기록 대화상자(동작·행위자·undoable·되돌리기·409 두 종·로딩·실패·다시 시도)는 브라우저 없이 판정되므로
// e2e/pages/settings/ai-shared-memory.spec.ts·ai-shared-memory-history.spec.ts 에서 옮겼다.
// 탭 전환·딥링크 배선(@wiring)·인피니트 스크롤·좁은 폭 선택 상자(@layout)는 ai-shared-memory.spec.ts 에 남는다.
// 탭만 renderScreen 으로 띄운다 — 고른 공간은 주소(?space=)로 준다. jsdom 은 컨테이너 쿼리가 없어 공간 목록·선택 상자가 함께 그려진다.
import { onlineManager } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { LIST_PAUSED_LABEL, NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { controlIntersection } from '@/test/kits/layout'
import { showElementsWithin } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { nextFrames } from '@/test/nextFrames'
import { controlOnline, pausedAnnounced, reachEnd } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { SharedMemoryOrigin } from '@/types/sharedAiMemory'

import { gate, sharedChange, sharedItem, sharedMemoryApi, sharedSpace } from '../memoryTestkit-b7'
import { SharedMemoryTab } from './SharedMemoryTab'

const ORG = sharedSpace({ type: 'ORG', id: null, key: null, name: '조직', label: '조직', canAdd: false, canManage: false })
const WP = sharedSpace({})
const NOTE = sharedSpace({ type: 'WIKI_SPACE', id: 3, key: null, name: '개발팀 노트', label: '개발팀 노트', canAdd: true })

/** 공용 메모리 탭을 띄운다 — space 를 주면 그 공간을 고른 채(딥링크). */
async function openShared(opts: Parameters<typeof sharedMemoryApi>[0], space?: string) {
  const api = sharedMemoryApi(opts)
  const q = new URLSearchParams({ memoryTab: 'shared', ...(space ? { space } : {}) })
  const view = renderScreen(<SharedMemoryTab />, { path: `/settings/assistant?${q.toString()}`, handlers: api.handlers })
  // 공간 목록을 받은 뒤(공간이 있으면 목록 몸통까지) 단언한다.
  if (opts.spaces.length > 0) await screen.findByTestId('shared-space-body')
  return { ...view, api }
}

type User = Awaited<ReturnType<typeof openShared>>['user']
const rows = () => screen.queryAllByTestId('shared-memory-row')
const spaceItem = (text: string) => screen.getAllByTestId('shared-space-item').find((el) => el.textContent?.includes(text))!

async function fill(user: User, el: HTMLElement, value: string) {
  await user.clear(el)
  if (value) await user.paste(value)
}

describe('공용 메모리 목록', () => {
  test('딥링크로 고른 공간의 목록을 그 공간 쿼리로 받아 보이고, 다른 공간을 고르면 주소가 바뀐다', async () => {
    const { user, api, location } = await openShared(
      { spaces: [ORG, WP, NOTE], items: { 'WIKI_SPACE:3': [sharedItem(1, { content: '용어집은 이 스페이스에 둔다' })] } },
      'WIKI_SPACE:3',
    )
    expect(document.querySelector('[data-testid="shared-space-item"][aria-current="true"]')).toHaveAttribute('data-space', 'WIKI_SPACE:3')
    expect(screen.getByTestId('shared-space-title')).toHaveTextContent('개발팀 노트')
    await waitFor(() => expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('용어집은 이 스페이스에 둔다')]))
    const last = api.lists().at(-1)!.url
    expect([last.searchParams.get('spaceType'), last.searchParams.get('spaceId')]).toEqual(['WIKI_SPACE', '3'])

    await user.click(spaceItem('Smart Workplace(WP)'))
    await waitFor(() => expect(location()).toContain('space=PROJECT%3A12'))
  })

  test('공간은 조직·프로젝트·노트 스페이스로 묶이고 개수를 보이며, 10개를 넘을 때만 공간 검색칸이 생긴다', async () => {
    await openShared({ spaces: [ORG, WP, NOTE], items: { 'PROJECT:12': [sharedItem(1), sharedItem(2)] } })
    const list = screen.getByTestId('shared-space-list')
    // 시안 v2: 묶음 소제목은 「조직」, 그 안의 공간 이름이 「조직 지침」(거꾸로가 아니다).
    expect(list.querySelector('p')).toHaveTextContent('조직')
    expect(screen.getAllByTestId('shared-space-item')[0]).toHaveTextContent('조직 지침')
    expect(list).toHaveTextContent('프로젝트')
    expect(list).toHaveTextContent('노트 스페이스')
    expect(spaceItem('Smart Workplace(WP)')).toHaveTextContent('2')
    expect(screen.queryByTestId('shared-space-search')).not.toBeInTheDocument()
  })

  test('공간이 10개를 넘으면 공간 검색칸으로 공간을 거른다', async () => {
    const many = Array.from({ length: 11 }, (_, i) => sharedSpace({ id: 20 + i, key: `P${i}`, name: `프로젝트 ${i}`, label: `프로젝트 ${i}(P${i})` }))
    const { user } = await openShared({ spaces: [ORG, ...many] })
    await fill(user, screen.getByTestId('shared-space-search'), 'P10')
    await waitFor(() => expect(screen.getAllByTestId('shared-space-item').map((el) => el.textContent)).toEqual([expect.stringMatching(/프로젝트 10\(P10\)/)]))
  })

  test('검색어는 서버 q 로 보내고 일치 개수·없음 문구를 보인다', async () => {
    const { user, api } = await openShared(
      { spaces: [WP], items: { 'PROJECT:12': [sharedItem(1, { content: '배포는 API 먼저 한다' }), sharedItem(2, { content: '배포 전날 기능 동결' }), sharedItem(3, { content: '회의록은 당일에' })] } },
      'PROJECT:12',
    )
    await waitFor(() => expect(rows()).toHaveLength(3))
    await fill(user, screen.getByTestId('shared-memory-search'), '배포')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.getByTestId('shared-memory-matched')).toHaveTextContent('2개 일치')
    expect(api.lists().at(-1)!.url.searchParams.get('q')).toBe('배포')
    await fill(user, screen.getByTestId('shared-memory-search'), '없는말')
    await waitFor(() => expect(screen.getByTestId('shared-memory-matched')).toHaveTextContent("'없는말'과 일치하는 공용 메모리가 없습니다."))
  })

  test('직접 추가는 그 공간으로 보내고 새 항목이 맨 위에 「내 이름 직접 추가」로 보이며 공간 개수가 는다', async () => {
    const { user, api } = await openShared({ spaces: [WP], items: { 'PROJECT:12': [sharedItem(1)] } }, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(1))
    await user.click(screen.getByTestId('shared-memory-add'))
    await fill(user, screen.getByTestId('shared-memory-add-input'), '  이슈 본문은 배경·할 일·완료 조건 순서로 쓴다 ')
    await user.click(screen.getByTestId('shared-memory-add-submit'))
    await waitFor(() => expect(within(rows()[0]).getByTestId('shared-memory-content')).toHaveTextContent('이슈 본문은 배경·할 일·완료 조건 순서로 쓴다'))
    expect(api.creates().map((c) => c.body)).toEqual([{ spaceType: 'PROJECT', spaceId: 12, content: '이슈 본문은 배경·할 일·완료 조건 순서로 쓴다' }])
    expect(within(rows()[0]).getByTestId('shared-memory-meta')).toHaveTextContent('양동희 직접 추가')
    await waitFor(() => expect(spaceItem('Smart Workplace(WP)')).toHaveTextContent('2'))
  })

  test('고치기·지우기는 canEdit 인 행에만 보이고, 고치기는 PATCH·지우기는 DELETE 다', async () => {
    const { user, api } = await openShared(
      {
        spaces: [WP],
        items: {
          'PROJECT:12': [
            sharedItem(2, { content: '내가 요청한 규칙', origin: 'USER_REQUESTED', author: { name: '양동희' }, canEdit: true }),
            sharedItem(1, { content: '남의 규칙', origin: 'USER_ADDED', author: { name: '김철수' } }),
          ],
        },
      },
      'PROJECT:12',
    )
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(within(rows()[0]).getByTestId('shared-memory-edit')).toBeInTheDocument()
    expect(within(rows()[1]).queryByTestId('shared-memory-edit')).not.toBeInTheDocument()
    expect(within(rows()[1]).queryByTestId('shared-memory-delete')).not.toBeInTheDocument()

    await user.click(within(rows()[0]).getByTestId('shared-memory-edit'))
    await fill(user, screen.getByTestId('shared-memory-edit-input'), '고친 규칙')
    await user.click(screen.getByTestId('shared-memory-edit-submit'))
    await waitFor(() => expect(within(rows()[0]).getByTestId('shared-memory-content')).toHaveTextContent('고친 규칙'))
    expect(api.updates().map((c) => c.body)).toEqual([{ content: '고친 규칙' }])

    await user.click(within(rows()[0]).getByTestId('shared-memory-delete'))
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(api.deletes().map((c) => c.url.pathname)).toEqual(['/api/v1/shared-ai-memories/2'])
    expect(await screen.findByText('지웠어요. 기록에서 되돌릴 수 있어요')).toBeInTheDocument()
  })

  test('조직 지침은 관리자가 아니면 읽기만 — 추가 버튼·행 아이콘이 없다', async () => {
    await openShared({ spaces: [ORG], items: { ORG: [sharedItem(1, { content: '고객 이름은 문서에 쓰지 않는다', origin: 'USER_ADDED', author: { name: '관리자' } })] } }, 'ORG')
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(screen.getByTestId('shared-space-title')).toHaveTextContent('조직 지침')
    expect(screen.queryByTestId('shared-memory-full-hint')).not.toBeInTheDocument()
    expect(screen.getByTestId('shared-space-hint')).toHaveTextContent('관리자만 바꿀 수 있습니다')
    expect(screen.queryByTestId('shared-memory-add')).not.toBeInTheDocument()
    expect(screen.queryByTestId('shared-memory-edit')).not.toBeInTheDocument()
  })

  // WP-3516: 추가 버튼이 없는 사람에게 「직접 추가해 보세요」라고 권하지 않는다(AI 비서 저장도 같은 권한으로 막힌다).
  test.each([
    ['보기 전용 멤버의 프로젝트', sharedSpace({ canAdd: false, canManage: false }), 'PROJECT:12'],
    ['관리자가 아닌 사람의 조직 지침', ORG, 'ORG'],
  ])('추가할 수 없는 빈 공간은 없다는 안내만 보인다 — %s', async (_, space, param) => {
    const { user } = await openShared({ spaces: [space] }, param)
    expect((await screen.findByTestId('shared-memory-empty')).textContent).toBe('아직 이 공간에 공용 메모리가 없습니다.')
    // 바로 위 설명 줄도 적어 달라고 하지 않는다.
    expect(screen.getByTestId('shared-space-hint')).not.toHaveTextContent('적어 주세요')
    expect(screen.queryByTestId('shared-memory-add')).not.toBeInTheDocument()
    await fill(user, screen.getByTestId('shared-memory-search'), '없는말')
    await screen.findByTestId('shared-memory-matched')
    expect(screen.queryByTestId('shared-memory-empty')).not.toBeInTheDocument()
  })

  test('조직 지침의 빈 안내는 관리자에게 직접 추가만 권한다', async () => {
    await openShared({ spaces: [{ ...ORG, canAdd: true, canManage: true }] }, 'ORG')
    expect((await screen.findByTestId('shared-memory-empty')).textContent).toBe('아직 이 공간에 공용 메모리가 없습니다. 직접 추가해 보세요.')
    expect(screen.getByTestId('shared-memory-add')).toBeInTheDocument()
  })

  test('추가할 수 있는 빈 공간은 추가하는 방법을 함께 안내한다', async () => {
    await openShared({ spaces: [WP] }, 'PROJECT:12')
    expect((await screen.findByTestId('shared-memory-empty')).textContent).toBe(
      '아직 이 공간에 공용 메모리가 없습니다. AI 비서에게 「이건 팀 규칙으로 기억해」라고 말하거나 직접 추가해 보세요.',
    )
  })

  test('행 메타 — 요청·직접 추가는 이름, AI 정리·대화에서 기억은 이름 없이', async () => {
    await openShared(
      {
        spaces: [WP],
        items: {
          'PROJECT:12': [
            sharedItem(4, { origin: 'USER_REQUESTED', author: { name: '김철수' }, updatedAt: '2026-10-14T12:00:00Z' }),
            sharedItem(3, { origin: 'USER_ADDED', author: { name: '이영희' }, updatedAt: '2026-10-13T12:00:00Z' }),
            sharedItem(2, { origin: 'AI_CLEANED', updatedAt: '2026-10-12T12:00:00Z' }),
            sharedItem(1, { origin: 'AI_EXTRACTED', updatedAt: '2026-10-11T12:00:00Z' }),
          ],
        },
      },
      'PROJECT:12',
    )
    await waitFor(() =>
      expect(screen.getAllByTestId('shared-memory-meta').map((el) => el.textContent)).toEqual([
        '김철수 요청 · 2026-10-14',
        '이영희 직접 추가 · 2026-10-13',
        'AI가 정리 · 2026-10-12',
        '대화에서 AI가 기억 · 2026-10-11',
      ]),
    )
  })

  test('읽을 공간이 하나도 없으면 안내만 보인다', async () => {
    await openShared({ spaces: [] })
    expect(await screen.findByText('아직 볼 수 있는 공용 메모리 공간이 없습니다.')).toBeInTheDocument()
  })

  test('가득 찬 공간은 추가 버튼이 꺼지고 이유 한 줄을 잇는다', async () => {
    const full = Array.from({ length: 50 }, (_, i) => sharedItem(i + 1))
    await openShared({ spaces: [sharedSpace({ count: 50 })], items: { 'PROJECT:12': full } }, 'PROJECT:12')
    await waitFor(() => expect(screen.getByTestId('shared-space-count')).toHaveTextContent('50 / 50'))
    expect(screen.getByTestId('shared-memory-add')).toBeDisabled()
    expect(screen.getByTestId('shared-memory-full-hint')).toHaveTextContent(/가득 찼습니다 — 지우거나 합친 뒤 추가할 수 있습니다/)
    expect(screen.getByTestId('shared-memory-add')).toHaveAttribute('aria-describedby', 'shared-memory-full-hint')
  })

  test('한 칸 남은 공간은 추가 버튼이 켜지고 가득 참 안내가 없다', async () => {
    const items = Array.from({ length: 49 }, (_, i) => sharedItem(i + 2))
    await openShared({ spaces: [sharedSpace({ count: 49 })], items: { 'PROJECT:12': items } }, 'PROJECT:12')
    await waitFor(() => expect(screen.getByTestId('shared-space-count')).toHaveTextContent('49 / 50'))
    expect(screen.getByTestId('shared-memory-add')).toBeEnabled()
    expect(screen.queryByTestId('shared-memory-full-hint')).not.toBeInTheDocument()
  })
})

// WP-3408 — 다음 묶음·재조회 실패는 받은 목록을 지우지 않고, 첫 실패만 목록 자리를 오류 안내로 바꾼다.
describe('공용 메모리 목록 — 불러오기 실패 (WP-3408)', () => {
  const ERROR = '공용 메모리를 불러오지 못했습니다.'
  const opts = { spaces: [WP], items: { 'PROJECT:12': Array.from({ length: 45 }, (_, i) => sharedItem(45 - i)) } }

  /** 실패가 화면에 반영될 틈을 준다 — 쿼리 알림은 타이머로 묶여 나간다. */
  const flush = () => act(() => new Promise((r) => setTimeout(r, 0)))

  test('처음부터 실패하면 오류 안내를 보이고, 다시 부르는 동안에도 남는다', async () => {
    const api = sharedMemoryApi(opts)
    api.failListWhen(() => true)
    const { queryClient } = renderScreen(<SharedMemoryTab />, { path: '/settings/assistant?memoryTab=shared&space=PROJECT:12', handlers: api.handlers })
    expect(await screen.findByText(ERROR)).toBeInTheDocument()
    expect(rows()).toHaveLength(0)

    const held = gate()
    api.failListWhen(() => true, held.p)
    const before = api.lists().length
    act(() => void queryClient.refetchQueries({ queryKey: ['sharedAiMemories', 'space'] }))
    await waitFor(() => expect(api.lists().length).toBe(before + 1))
    expect(screen.getByText(ERROR)).toBeInTheDocument()
    await act(async () => held.release())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.getByText(ERROR)).toBeInTheDocument()
  })

  test('받은 뒤 다시 읽기가 실패하면 목록과 일치 개수를 두고 위에서 알리며, 다시 시도하면 안내가 사라진다', async () => {
    const { user, api, queryClient } = await openShared(opts, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(30))
    await fill(user, screen.getByTestId('shared-memory-search'), '공용')
    await waitFor(() => expect(rows()).toHaveLength(45))

    api.failListWhen(() => true)
    const before = api.lists().length
    await act(() => queryClient.refetchQueries({ queryKey: ['sharedAiMemories', 'space'], type: 'active' }))
    expect(api.lists().length).toBe(before + 1)
    await flush()
    expect(rows()).toHaveLength(45)
    expect(screen.getByTestId('shared-memory-matched')).toHaveTextContent('45개 일치')
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
    const stale = screen.getByTestId('shared-memory-stale')
    expect(stale).toHaveTextContent('최신 목록을 불러오지 못했습니다')

    api.failListWhen(null)
    await user.click(within(stale).getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(screen.queryByTestId('shared-memory-stale')).not.toBeInTheDocument())
    expect(rows()).toHaveLength(45)
  })

  test('다시 읽기가 404(볼 수 없게 된 공간)면 받아 둔 목록을 남기지 않는다', async () => {
    const { api, queryClient } = await openShared(opts, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(30))
    api.failListWhen(() => true, undefined, 404)
    await act(() => queryClient.refetchQueries({ queryKey: ['sharedAiMemories', 'space'], type: 'active' }))
    expect(await screen.findByText(ERROR)).toBeInTheDocument()
    expect(rows()).toHaveLength(0)
    expect(screen.queryByTestId('shared-memory-stale')).not.toBeInTheDocument()
    expect(screen.queryByTestId('shared-memory-sentinel')).not.toBeInTheDocument()
  })

  test('다음 묶음을 받지 못하면 받은 목록을 두고 목록 끝에서 알리며, 다시 시도하면 그 묶음부터 이어 받는다', async () => {
    const FAILED = '불러오지 못했습니다 — 다시 시도'
    const io = controlIntersection()
    const { user, api } = await openShared(opts, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(30))
    const cursorLists = () => api.lists().filter((c) => c.url.searchParams.has('cursor'))
    const isNext = (url: URL) => url.searchParams.has('cursor')
    api.failListWhen(isNext)
    await io.setUntil(() => expect(screen.getByRole('button', { name: FAILED })).toBeInTheDocument())
    expect(screen.getAllByRole('status').map((el) => el.textContent)).toContain(FAILED)
    expect(rows()).toHaveLength(30)
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
    // 목록 끝에서만 알린다 — 위쪽 「최신 목록」 안내와 겹치지 않는다.
    expect(screen.queryByTestId('shared-memory-stale')).not.toBeInTheDocument()

    // 응답을 붙든 채 다시 시도 — 같은 단추가 남아 초점을 지키고, 또 눌러도 요청이 겹치지 않는다.
    const held = gate()
    api.failListWhen(isNext, held.p)
    const button = screen.getByRole('button', { name: FAILED })
    const before = cursorLists().length
    await user.click(button)
    await waitFor(() => expect(button).toHaveAccessibleName('불러오는 중…'))
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    await waitFor(() => expect(cursorLists()).toHaveLength(before + 1))
    await user.click(button)
    await flush()
    expect(cursorLists()).toHaveLength(before + 1)

    api.failListWhen(null)
    await act(async () => held.release())
    await waitFor(() => expect(rows()).toHaveLength(45))
    expect(cursorLists().at(-1)!.url.searchParams.get('cursor')).toBe('30')
    expect(screen.queryByRole('button', { name: FAILED })).not.toBeInTheDocument()
  })

  test('다시 읽기가 실패해 있는 동안은 목록 끝에 닿아도 다음 묶음을 받지 않고, 다시 읽은 뒤 이어 받는다', async () => {
    const io = controlIntersection()
    const { user, api, queryClient } = await openShared(opts, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(30))
    api.failListWhen(() => true)
    await act(() => queryClient.refetchQueries({ queryKey: ['sharedAiMemories', 'space'], type: 'active' }))
    const stale = await screen.findByTestId('shared-memory-stale')

    // 다음 묶음은 성공할 수 있다 — 받으면 첫 묶음은 낡은 채 안내만 사라진다.
    api.failListWhen(null)
    const before = api.lists().length
    io.set(() => true)
    await flush()
    expect(api.lists()).toHaveLength(before)
    expect(stale).toBeInTheDocument()

    await user.click(within(stale).getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(screen.queryByTestId('shared-memory-stale')).not.toBeInTheDocument())
    await io.setUntil(() => expect(rows()).toHaveLength(45))
  })

  test('다음 묶음이 실패한 뒤 다시 읽는 동안에는 위쪽 안내가 뜨지 않고, 그 다시 읽기까지 실패하면 뜬다', async () => {
    const io = controlIntersection()
    const { user, api, queryClient } = await openShared(opts, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(30))
    api.failListWhen((url) => url.searchParams.has('cursor'))
    await io.setUntil(() => expect(screen.getByRole('button', { name: '불러오지 못했습니다 — 다시 시도' })).toBeInTheDocument())

    // 추가·고치기·지우기 뒤와 같은 다시 읽기 — 응답을 붙들어 도는 중을 본다.
    const held = gate()
    api.failListWhen(() => true, held.p)
    const before = api.lists().length
    act(() => void queryClient.invalidateQueries({ queryKey: ['sharedAiMemories', 'space'] }))
    await waitFor(() => expect(api.lists()).toHaveLength(before + 1))
    await flush()
    expect(screen.queryByTestId('shared-memory-stale')).not.toBeInTheDocument()

    await act(async () => held.release())
    const stale = await screen.findByTestId('shared-memory-stale')

    // 이번에는 마지막 실패가 다시 읽기라, 다시 시도하는 동안에도 안내와 단추가 남아 초점을 지킨다.
    const again = gate()
    api.failListWhen(() => true, again.p)
    const retry = within(stale).getByRole('button', { name: '다시 시도' })
    await user.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toHaveFocus()
    await act(async () => again.release())
  })

  test('다시 읽기가 실패한 공간을 떠났다 돌아오면 또 읽는 동안에도 안내가 남는다', async () => {
    const { user, api, queryClient } = await openShared({ spaces: [WP, NOTE], items: opts.items }, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(30))
    api.failListWhen((url) => url.searchParams.get('spaceType') === 'PROJECT')
    await act(() => queryClient.invalidateQueries({ queryKey: ['sharedAiMemories', 'space'] }))
    await screen.findByTestId('shared-memory-stale')
    await user.click(spaceItem('개발팀 노트'))
    await waitFor(() => expect(screen.queryByTestId('shared-memory-stale')).not.toBeInTheDocument())

    const held = gate()
    api.failListWhen((url) => url.searchParams.get('spaceType') === 'PROJECT', held.p)
    const before = api.lists().length
    await user.click(spaceItem('Smart Workplace(WP)'))
    await waitFor(() => expect(api.lists()).toHaveLength(before + 1))
    expect(rows()).toHaveLength(30)
    expect(screen.getByTestId('shared-memory-stale')).toBeInTheDocument()
    await act(async () => held.release())
  })

  test('다음 묶음이 실패한 뒤 다시 읽기가 연결 끊김으로 멈추면 위에서 알린다', async () => {
    const io = controlIntersection()
    const { api, queryClient } = await openShared(opts, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(30))
    api.failListWhen((url) => url.searchParams.has('cursor'))
    await io.setUntil(() => expect(screen.getByRole('button', { name: '불러오지 못했습니다 — 다시 시도' })).toBeInTheDocument())
    api.failListWhen(null)
    onlineManager.setOnline(false)
    try {
      act(() => void queryClient.invalidateQueries({ queryKey: ['sharedAiMemories', 'space'] }))
      expect(await screen.findByTestId('shared-memory-stale')).toBeInTheDocument()
    } finally {
      act(() => onlineManager.setOnline(true))
    }
    await waitFor(() => expect(screen.queryByTestId('shared-memory-stale')).not.toBeInTheDocument())
  })

  test('공간 목록을 다시 읽다 실패해도 받은 목록과 검색어가 남는다', async () => {
    const { user, api, queryClient } = await openShared(opts, 'PROJECT:12')
    await fill(user, screen.getByTestId('shared-memory-search'), '공용')
    await waitFor(() => expect(rows()).toHaveLength(45))

    api.failSpaces()
    await act(() => queryClient.refetchQueries({ queryKey: ['sharedAiMemories', 'spaces'] }))
    await flush()
    expect(queryClient.getQueryCache().find({ queryKey: ['sharedAiMemories', 'spaces'], exact: false })?.state.status).toBe('error')
    expect(rows()).toHaveLength(45)
    expect(screen.getByTestId('shared-memory-search')).toHaveValue('공용')
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument()
  })

  test('공간 목록을 처음부터 받지 못하면 오류 안내를 보이고, 다시 부르는 동안에도 남는다', async () => {
    const api = sharedMemoryApi(opts)
    api.failSpaces()
    const { queryClient } = renderScreen(<SharedMemoryTab />, { path: '/settings/assistant?memoryTab=shared', handlers: api.handlers })
    expect(await screen.findByText(ERROR)).toBeInTheDocument()

    const held = gate()
    api.failSpaces(held.p)
    act(() => void queryClient.refetchQueries({ queryKey: ['sharedAiMemories', 'spaces'] }))
    await waitFor(() => expect(queryClient.isFetching()).toBe(1))
    await flush()
    expect(screen.getByText(ERROR)).toBeInTheDocument()
    await act(async () => held.release())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.getByText(ERROR)).toBeInTheDocument()
  })

  test('더 받을 묶음이 없으면 목록 끝에 아무것도 없다', async () => {
    await openShared({ spaces: [WP], items: { 'PROJECT:12': [sharedItem(2), sharedItem(1)] } }, 'PROJECT:12')
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(screen.queryByTestId('shared-memory-sentinel')).not.toBeInTheDocument()
  })
})

// WP-386 공용 메모리 기록(대화상자) — 동작 문구·행위자, 출처 대화 링크 없음, 서버 undoable 만 되돌리기, 되돌리기 → 되돌림 표시·목록 다시 읽기, 409 두 종.
describe('공용 메모리 기록', () => {
  const READER = sharedSpace({ canManage: false })
  const snap = (id: number, content: string, origin: SharedMemoryOrigin = 'AI_EXTRACTED') => ({ id, content, origin })
  const logItems = () => within(screen.getByTestId('shared-memory-history-dialog')).queryAllByTestId('memory-log-item')

  async function openHistory(user: User) {
    await user.click(screen.getByTestId('shared-memory-history-open'))
    return screen.findByTestId('shared-memory-history-dialog')
  }

  test('기록 보기는 그 공간 기록을 동작·행위자와 함께 보이고 출처 대화 링크는 없으며 서버가 허락한 기록에만 되돌리기가 있다', async () => {
    const { user, api } = await openShared(
      {
        spaces: [READER],
        changes: {
          'PROJECT:12': [
            sharedChange(5, { action: 'MERGED', memory: snap(9, '회의록은 당일에 올리고 요약은 다음 날', 'AI_CLEANED'), before: [snap(9, '회의록은 당일에'), snap(8, '요약은 다음 날')], undoable: false }),
            sharedChange(4, { action: 'ADDED', actor: { kind: 'USER', name: '이영희' }, memory: snap(7, '회의록은 당일에 올린다', 'USER_ADDED'), undoable: false }),
            sharedChange(3, { action: 'ADDED', actor: { kind: 'USER', name: '양동희' }, memory: snap(6, '이슈 본문은 배경부터', 'USER_REQUESTED'), undoable: true }),
          ],
        },
      },
      'PROJECT:12',
    )
    const dialog = await openHistory(user)
    await waitFor(() => expect(logItems()).toHaveLength(3))
    const url = api.changeLists().at(-1)!.url
    expect([url.searchParams.get('spaceType'), url.searchParams.get('spaceId')]).toEqual(['PROJECT', '12'])
    expect(dialog).toHaveTextContent('내가 추가했거나 요청한 항목은 되돌릴 수 있습니다')
    expect(within(dialog).getAllByTestId('memory-log-label').map((el) => el.textContent)).toEqual(['합침', '직접 추가함', '새로 기억함'])
    // 행위자는 동작 문구 바로 뒤(「합침 · AI · 시각」).
    expect(logItems()[0].querySelector('p')).toHaveTextContent('합침 · AI ·')
    expect(logItems()[0]).toHaveTextContent('합치기 전')
    expect(logItems()[1].querySelector('p')).toHaveTextContent('직접 추가함 · 이영희 ·')
    expect(within(dialog).queryByTestId('memory-log-source')).not.toBeInTheDocument()
    expect(within(logItems()[0]).queryByTestId('memory-log-undo')).not.toBeInTheDocument()
    expect(within(logItems()[1]).queryByTestId('memory-log-undo')).not.toBeInTheDocument()
    expect(within(logItems()[2]).getByTestId('memory-log-undo')).toBeInTheDocument()
  })

  test('되돌리면 그 기록이 되돌림으로 바뀌고 목록·개수를 다시 읽는다', async () => {
    const { user, api } = await openShared(
      { spaces: [READER], changes: { 'PROJECT:12': [sharedChange(3, { memory: snap(6, '이슈 본문은 배경부터', 'USER_REQUESTED') })] } },
      'PROJECT:12',
    )
    await waitFor(() => expect(api.lists().length).toBeGreaterThan(0))
    const listsBefore = api.lists().length
    await openHistory(user)
    await waitFor(() => expect(logItems()).toHaveLength(1))
    await user.click(within(logItems()[0]).getByTestId('memory-log-undo'))
    expect(await within(logItems()[0]).findByTestId('memory-log-undone')).toBeInTheDocument()
    expect(api.undos().map((c) => c.url.pathname)).toEqual(['/api/v1/shared-ai-memories/changes/3/undo'])
    expect(await screen.findByText('되돌렸어요')).toBeInTheDocument()
    await waitFor(() => expect(api.lists().length).toBeGreaterThan(listsBefore))
  })

  test('그 뒤에 바뀐 메모리·이미 되돌린 기록이면 안내 토스트를 띄운다', async () => {
    const { user, api } = await openShared(
      { spaces: [READER], changes: { 'PROJECT:12': [sharedChange(3, { memory: snap(6, 'a') }), sharedChange(2, { memory: snap(5, 'b') })] } },
      'PROJECT:12',
    )
    await openHistory(user)
    await waitFor(() => expect(logItems()).toHaveLength(2))
    api.failNext(409, 'SHARED_MEMORY_CHANGED')
    await user.click(within(logItems()[0]).getByTestId('memory-log-undo'))
    expect(await screen.findByText('그 뒤에 메모리가 바뀌어 되돌릴 수 없어요')).toBeInTheDocument()
    expect(within(logItems()[0]).queryByTestId('memory-log-undone')).not.toBeInTheDocument()
    api.failNext(409, 'SHARED_MEMORY_CHANGE_UNDONE')
    await user.click(within(logItems()[1]).getByTestId('memory-log-undo'))
    expect(await screen.findByText('이미 되돌린 기록이에요')).toBeInTheDocument()
  })

  test('기록을 받는 동안은 스켈레톤을, 실패하면 이유 문구와 다시 시도를 보이고 다시 시도하면 처음부터 다시 받는다', async () => {
    const { user, api } = await openShared(
      { spaces: [READER], changes: { 'PROJECT:12': [sharedChange(3, { memory: snap(6, '이슈 본문은 배경부터', 'USER_REQUESTED') })] } },
      'PROJECT:12',
    )
    const held = gate()
    api.failChangeLists(held.p)
    const dialog = within(await openHistory(user))
    // 받는 중: 글자 대신 항목 모양 스켈레톤(스크린리더에는 상태 한 줄).
    expect(await dialog.findByTestId('shared-memory-history-loading')).toHaveAccessibleName('기록을 불러오는 중')
    await act(async () => held.release())
    const error = await dialog.findByTestId('shared-memory-history-error')
    expect(error).toHaveTextContent('기록을 불러오지 못했습니다')
    expect(dialog.queryByTestId('shared-memory-history-loading')).not.toBeInTheDocument()
    expect(dialog.queryAllByTestId('memory-log-item')).toHaveLength(0)

    api.failChangeLists('off')
    const before = api.changeLists().length
    await user.click(within(error).getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(dialog.getAllByTestId('memory-log-item')).toHaveLength(1))
    expect(api.changeLists().length).toBe(before + 1)
    expect(api.changeLists().at(-1)!.url.searchParams.get('cursor')).toBeNull()
    expect(dialog.queryByTestId('shared-memory-history-error')).not.toBeInTheDocument()
  })
})

// WP-3401 연결이 끊긴 채 목록 끝에 닿으면 — 받을 것이 남은 목록이 다 본 목록처럼 보이지 않는다. 끊김은 onlineManager 로 만든다
// (MSW 는 끊긴 동안에도 답하므로 「요청 수가 그대로」가 곧 TanStack 이 요청을 멈췄다는 확인이다).
describe('연결이 끊긴 채 목록 끝', () => {
  const { goOffline, goOnline } = controlOnline()

  const memories = () => Array.from({ length: 45 }, (_, i) => sharedItem(45 - i))
  const changes = () => Array.from({ length: 35 }, (_, i) => sharedChange(35 - i))
  const opened = () => openShared({ spaces: [sharedSpace({ count: 45 })], items: { 'PROJECT:12': memories() } }, 'PROJECT:12')

  async function openedHistory() {
    const view = await openShared({ spaces: [WP], changes: { 'PROJECT:12': changes() } }, 'PROJECT:12')
    await view.user.click(screen.getByTestId('shared-memory-history-open'))
    const dialog = within(await screen.findByTestId('shared-memory-history-dialog'))
    await waitFor(() => expect(dialog.getAllByTestId('memory-log-item')).toHaveLength(30))
    return { ...view, dialog }
  }

  test('끊긴 채 공용 메모리 목록 끝에 닿으면 알리고, 다시 연결되면 이어 받는다(WP-3401)', async () => {
    const io = controlIntersection()
    const { api } = await opened()
    await waitFor(() => expect(rows()).toHaveLength(30))

    goOffline()
    await reachEnd(io, 'shared-memory-sentinel')
    await waitFor(() => expect(screen.getByTestId('shared-memory-sentinel')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
    expect(pausedAnnounced()).toBe(true)
    expect(api.lists()).toHaveLength(1)

    goOnline()
    await waitFor(() => expect(rows()).toHaveLength(45))
    expect(api.lists()).toHaveLength(2)
    expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
  })

  test('기록 보기에서 끊긴 채 끝에 닿으면 알리고, 다시 연결되면 이어 받는다(WP-3401)', async () => {
    const io = controlIntersection()
    const { api, dialog } = await openedHistory()

    goOffline()
    await reachEnd(io, 'shared-memory-history-sentinel')
    // 보이는 문구와 읽기 도구 안내 — 둘 다.
    await waitFor(() => expect(dialog.getAllByText(NEXT_PAGE_PAUSED_LABEL)).toHaveLength(2))
    expect(pausedAnnounced()).toBe(true)
    expect(api.changeLists()).toHaveLength(1)

    goOnline()
    await waitFor(() => expect(dialog.getAllByTestId('memory-log-item')).toHaveLength(35))
    expect(api.changeLists()).toHaveLength(2)
    expect(dialog.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
  })

  test('기록 보기의 다음 묶음 다시 시도를 끊긴 채 누르면 안내가 끊김으로 바뀌고 초점이 남는다(WP-3401)', async () => {
    const io = controlIntersection()
    const { user, api, dialog } = await openedHistory()
    api.failChangeLists(null)
    await reachEnd(io, 'shared-memory-history-sentinel')
    const error = await dialog.findByTestId('shared-memory-history-error')
    expect(error).toHaveTextContent('다음 기록을 불러오지 못했습니다')
    const retry = within(error).getByRole('button', { name: '다시 시도' })
    api.failChangeLists('off')

    goOffline()
    await user.click(retry)
    await waitFor(() => expect(dialog.getByTestId('shared-memory-history-error')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
    // 문구는 안내(alert)가 읽는다 — status 영역은 비워 두 번 읽히지 않는다.
    expect(dialog.getByTestId('shared-memory-history-error')).toHaveAttribute('role', 'alert')
    expect(pausedAnnounced()).toBe(false)
    expect(dialog.getByText(NEXT_PAGE_PAUSED_LABEL)).not.toHaveClass('text-destructive')
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(retry).not.toHaveAttribute('aria-busy')
    await user.click(retry)
    await user.click(retry)
    expect(within(dialog.getByTestId('shared-memory-history-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
    expect(document.activeElement).toBe(retry)
    expect(api.changeLists()).toHaveLength(2)

    goOnline()
    await waitFor(() => expect(dialog.getAllByTestId('memory-log-item')).toHaveLength(35))
    expect(api.changeLists()).toHaveLength(3)
  })

  test('기록 보기의 첫 묶음 다시 시도를 끊긴 채 누르면 같은 단추가 남고 끊김을 알린다(WP-3401)', async () => {
    const { user, api } = await openShared({ spaces: [WP], changes: { 'PROJECT:12': [sharedChange(1)] } }, 'PROJECT:12')
    api.failChangeLists(null)
    await user.click(screen.getByTestId('shared-memory-history-open'))
    const dialog = within(await screen.findByTestId('shared-memory-history-dialog'))
    const retry = within(await dialog.findByTestId('shared-memory-history-error')).getByRole('button', { name: '다시 시도' })
    api.failChangeLists('off')

    goOffline()
    await user.click(retry)
    await waitFor(() => expect(dialog.getByTestId('shared-memory-history-error')).toHaveTextContent(LIST_PAUSED_LABEL))
    expect(retry).toBeInTheDocument()
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(document.activeElement).toBe(retry)
    expect(api.changeLists()).toHaveLength(1)

    goOnline()
    await waitFor(() => expect(dialog.getAllByTestId('memory-log-item')).toHaveLength(1))
    expect(dialog.queryByTestId('shared-memory-history-error')).toBeNull()
  })

  test('기록 보기를 끊긴 채 열면 스켈레톤 대신 끊김을 알리고, 다시 연결되면 받는다(WP-3401)', async () => {
    const { user } = await openShared({ spaces: [WP], changes: { 'PROJECT:12': [sharedChange(1)] } }, 'PROJECT:12')
    goOffline()
    await user.click(screen.getByTestId('shared-memory-history-open'))
    const dialog = within(await screen.findByTestId('shared-memory-history-dialog'))
    expect(await dialog.findByTestId('shared-memory-history-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(dialog.queryByTestId('shared-memory-history-loading')).toBeNull()

    goOnline()
    await waitFor(() => expect(dialog.getAllByTestId('memory-log-item')).toHaveLength(1))
  })

  /** 끊긴 채 기록 보기를 열고, 첫 묶음 안내의 다시 시도에 초점을 둔다. */
  async function openedHistoryOffline() {
    const view = await openShared({ spaces: [WP], changes: { 'PROJECT:12': [sharedChange(1)] } }, 'PROJECT:12')
    goOffline()
    await view.user.click(screen.getByTestId('shared-memory-history-open'))
    const dialog = within(await screen.findByTestId('shared-memory-history-dialog'))
    const retry = within(await dialog.findByTestId('shared-memory-history-error')).getByRole('button', { name: '다시 시도' })
    act(() => retry.focus())
    return { ...view, dialog, retry }
  }

  /** 다시 받는 동안 — 끊김 안내와 같은 단추·초점이 남고, 스켈레톤으로 바뀌지 않는다. */
  async function expectNoticeKeptWhileFetching(dialog: ReturnType<typeof within>, retry: HTMLElement) {
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    const error = dialog.getByTestId('shared-memory-history-error')
    expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(within(error).getByRole('button', { name: '다시 시도' })).toBe(retry)
    expect(retry).toHaveFocus()
    expect(dialog.queryByTestId('shared-memory-history-loading')).toBeNull()
    // 실제로 멈춘 것은 아니므로 읽기 도구 안내(status)는 비운다.
    expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(false)
  }

  test('기록 보기를 끊긴 채 열었다가 다시 연결되면 받는 동안 같은 단추와 초점이 남는다(WP-3473)', async () => {
    showElementsWithin('[data-testid="shared-memory-history-dialog"]')
    const { dialog, retry } = await openedHistoryOffline()
    // 공용 조각의 붙잡기는 실패만 돌려주므로, 성공 응답은 여기서 붙잡는다.
    const held = gate()
    server.use(
      http.get('/api/v1/shared-ai-memories/changes', async () => {
        await held.p
        return HttpResponse.json({ items: [sharedChange(1)], nextCursor: null })
      }),
    )

    goOnline()
    await expectNoticeKeptWhileFetching(dialog, retry)

    await act(async () => held.release())
    await waitFor(() => expect(dialog.getAllByTestId('memory-log-item')).toHaveLength(1))
    expect(dialog.queryByTestId('shared-memory-history-error')).toBeNull()
    // 안내가 사라져도 초점은 불러온 기록 쪽으로 옮겨 가고 body 로 빠지지 않는다.
    await nextFrames()
    expect(document.activeElement).not.toBe(document.body)
  })

  test('다시 연결돼 받다가 실패하면 실패 문구로 바뀌고 단추가 남는다(WP-3473)', async () => {
    const { api, dialog, retry } = await openedHistoryOffline()
    const held = gate()
    api.failChangeLists(held.p)

    goOnline()
    await expectNoticeKeptWhileFetching(dialog, retry)

    await act(async () => held.release())
    await waitFor(() => expect(dialog.getByTestId('shared-memory-history-error')).toHaveTextContent('기록을 불러오지 못했습니다'))
    expect(within(dialog.getByTestId('shared-memory-history-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
    expect(retry).toHaveFocus()
    expect(retry).not.toHaveAttribute('aria-busy')
  })

  test('검색어를 바꾸면 앞 목록에서 다음 묶음을 요청한 기억이 넘어가지 않는다(WP-3401)', async () => {
    const io = controlIntersection()
    const { user, queryClient } = await opened()
    await waitFor(() => expect(rows()).toHaveLength(30))
    // 검색 결과에도 다음 묶음이 있게 — 기본 목의 검색은 한 묶음뿐이다.
    server.use(
      http.get('/api/v1/shared-ai-memories', ({ request }) => {
        const q = new URL(request.url).searchParams.get('q')
        return HttpResponse.json({ items: [sharedItem(q ? 901 : 45)], nextCursor: 'next', count: 45, limit: 50 })
      }),
    )
    const search = screen.getByTestId('shared-memory-search')
    await fill(user, search, '규칙')
    await screen.findByTestId('shared-memory-matched')
    await fill(user, search, '')
    await waitFor(() => expect(screen.queryByTestId('shared-memory-matched')).toBeNull())
    // 검색 결과를 낡음으로 표시 — 다시 검색하면 다시 받기가 걸리고, 끊겨 있어 멈춘다(다음 묶음 요청은 아니다).
    await act(() => queryClient.invalidateQueries({ predicate: (query) => query.queryKey.includes('규칙'), refetchType: 'none' }))

    goOffline()
    await reachEnd(io, 'shared-memory-sentinel')
    await waitFor(() => expect(pausedAnnounced()).toBe(true))

    await fill(user, search, '규칙')
    await screen.findByTestId('shared-memory-matched')
    await waitFor(() =>
      expect(queryClient.getQueryCache().findAll({ predicate: (query) => query.queryKey.includes('규칙') })[0]?.state.fetchStatus).toBe('paused'),
    )
    expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
  })
})
