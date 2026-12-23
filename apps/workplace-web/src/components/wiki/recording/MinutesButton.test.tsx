// 녹음 칸의 「회의록 작성」 단추·선택 창·결과 막대 화면 테스트(WP-3234) — 녹음 칸째 띄워 단추·창·막대·요청 본문을 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { MinutesState, Recording } from '@/types/wikiRecording'

import { wikiMinutes as minutes, wikiRecording } from '../../../../e2e/factories/wiki.factory'
import { WikiRecordingSection } from './WikiRecordingSection'

const PAGE = 7
const API = '/api/v1/wiki'
/** 테스트 로그인 사용자(testAuthValue) id. */
const ME = 1

const rec = (id: number, over: Partial<Recording> = {}): Recording => wikiRecording({ id, ...over })

const running = (by = ME, jobId = 5) => minutes({ jobId, status: 'RUNNING', requestedBy: by })
const applied = (by = ME, jobId = 5) =>
  minutes({ jobId, status: 'APPLIED', requestedBy: by, hasMinutes: true, canUndo: by === ME, undoJobId: by === ME ? jobId : null })
const failed = (by = ME, over: Partial<MinutesState> = {}) => minutes({ jobId: 6, status: 'FAILED', requestedBy: by, errorCode: 'AI_FAILED', ...over })

const exists = (canAdd: boolean) =>
  HttpResponse.json({ status: 409, message: '이미 작성된 회의록이 있습니다', errors: { code: 'MINUTES_EXISTS', canAdd: String(canAdd) } }, { status: 409 })

interface FakeServer {
  state: MinutesState
  gets: number
  posts: unknown[]
  undos: number[]
  onPost(body: { mode?: string }): Response
  handlers: RequestHandler[]
}

/** 가짜 서버 — state 를 바꾸면 다음 조회가 그 값을 준다. posts 는 작성 요청 본문, undos 는 되돌린 작업 id. */
function server(initial: MinutesState = minutes(), items: Recording[] = [rec(1)], usable = true) {
  const s: FakeServer = {
    state: initial,
    gets: 0,
    posts: [] as unknown[],
    undos: [] as number[],
    onPost: () => {
      s.state = running()
      return HttpResponse.json(s.state, { status: 202 })
    },
    handlers: [] as RequestHandler[],
  }
  s.handlers = [
    http.get(`${API}/pages/:page/recordings`, () => HttpResponse.json({ usable, items })),
    http.get(`${API}/pages/:page/minutes`, ({ params }) => {
      s.gets++
      return HttpResponse.json(Number(params.page) === PAGE ? s.state : minutes())
    }),
    http.post(`${API}/pages/${PAGE}/minutes`, async ({ request }) => {
      const body = (await request.json()) as { mode?: string }
      s.posts.push(body)
      return s.onPost(body)
    }),
    http.post(`${API}/pages/${PAGE}/minutes/:job/undo`, ({ params }) => {
      s.undos.push(Number(params.job))
      s.state = minutes({ jobId: Number(params.job), status: 'UNDONE', requestedBy: ME })
      return HttpResponse.json(s.state)
    }),
  ]
  return s
}

/** 편집 영역이 주는 막대 자리와 노트 이동을 흉내 낸다. */
function Harness({ canEdit, blocked }: { canEdit: boolean; blocked: boolean }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const [pageId, setPageId] = useState(PAGE)
  return (
    <>
      <WikiRecordingSection pageId={pageId} canEdit={canEdit} minutesBlocked={blocked} barSlot={slot} />
      <div ref={setSlot} data-testid="bar-slot" />
      <textarea aria-label="본문" />
      <button type="button" onClick={() => setPageId((id) => (id === PAGE ? PAGE + 1 : PAGE))}>
        다른 노트
      </button>
    </>
  )
}

const setup = (s: ReturnType<typeof server>, { canEdit = true, blocked = false } = {}) =>
  renderScreen(<Harness canEdit={canEdit} blocked={blocked} />, { handlers: s.handlers })

const button = (name: string | RegExp = '회의록 작성') => screen.findByRole('button', { name })
const bar = () => within(screen.getByTestId('bar-slot'))
const undoButton = () => bar().findByRole('button', { name: '되돌리기' })
const live = () => screen.getByTestId('wiki-minutes-status')
/** 조회 응답이 화면에 반영될 때까지. */
const loaded = async (s: ReturnType<typeof server>) => {
  await waitFor(() => expect(s.gets).toBeGreaterThan(0))
  await new Promise((r) => setTimeout(r, 30))
}

describe('MinutesButton', () => {
  test('변환이 끝난 녹음이 없으면 잠긴다', async () => {
    const s = server(minutes(), [rec(1, { status: 'CONVERTING', utteranceCount: 0 }), rec(2, { utteranceCount: 0 })])
    const { user } = setup(s)
    const b = await button()
    expect(b).toHaveAttribute('aria-disabled', 'true')
    expect(b).not.toBeDisabled()
    // 요소를 통째로 흐리면 초점 링까지 옅어진다(WP-3328).
    expect(b).toHaveClass('text-foreground/50')
    expect(b).not.toHaveClass('opacity-50')
    await user.click(b)
    await loaded(s)
    expect(s.posts).toEqual([])
  })

  test('녹음이 없으면 상태를 묻지 않는다', async () => {
    const s = server(minutes(), [])
    setup(s)
    await new Promise((r) => setTimeout(r, 50))
    expect(s.gets).toBe(0)
    expect(screen.queryByRole('button', { name: '회의록 작성' })).toBeNull()
  })

  test.each([true, false])('작성 중이면 모두에게 「회의록 작성 중」이고 잠긴다 (편집자 %s)', async (canEdit) => {
    const s = server(running(2))
    const { user } = setup(s, { canEdit })
    await waitFor(() => expect(live()).toHaveTextContent('회의록 작성 중'))
    if (canEdit) {
      const b = await button('회의록 작성 중')
      expect(b).toHaveAttribute('aria-disabled', 'true')
      await user.click(b)
      expect(s.posts).toEqual([])
    } else {
      expect(screen.getAllByText('회의록 작성 중')).toHaveLength(2)
      expect(screen.queryByRole('button', { name: /회의록/ })).toBeNull()
    }
  })

  test('동기화되지 않았으면 잠긴다', async () => {
    const s = server()
    const { user } = setup(s, { blocked: true })
    const b = await button()
    expect(b).toHaveAttribute('aria-disabled', 'true')
    await user.click(b)
    await loaded(s)
    expect(s.posts).toEqual([])
  })

  test('사용할 수 없으면 단추가 없다', async () => {
    const s = server(minutes(), [rec(1)], false)
    setup(s)
    await loaded(s)
    expect(screen.queryByRole('button', { name: '회의록 작성' })).toBeNull()
  })

  test('일부만 변환됐으면 뺀 개수를 목록에서 세어 알리고, 변환이 끝나면 지운다', async () => {
    const items = [
      rec(1),
      rec(2, { status: 'UPLOADING', utteranceCount: 0 }),
      rec(3, { status: 'CONVERTING', utteranceCount: 0 }),
      rec(4, { status: 'TRANSCRIBING', utteranceCount: 0 }),
      rec(5, { status: 'FAILED', utteranceCount: 0 }),
    ]
    // 회의록 상태는 옛 개수를 계속 준다 — 녹음 알림을 놓쳐 다시 받지 못한 화면과 같다.
    const { queryClient } = setup(server(minutes({ skippedRecordings: 3 }), items))
    expect(await screen.findByText('변환 중인 녹음 3개 제외')).toBeInTheDocument()
    expect(await button()).toHaveAccessibleDescription('변환 중인 녹음 3개 제외')
    items.splice(1, 3, rec(2), rec(3), rec(4))
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByText(/변환 중인 녹음/)).toBeNull())
    expect(await button()).not.toHaveAccessibleDescription()
  })

  test('작성을 시작할 때 서버가 센 개수가 목록과 다르면 목록을 다시 받는다', async () => {
    const items = [rec(1)]
    const s = server(minutes(), items)
    s.onPost = () => HttpResponse.json((s.state = { ...running(), skippedRecordings: 1 }), { status: 202 })
    const { user } = setup(s)
    const b = await button()
    // 동료가 올린 녹음의 알림을 놓쳤다.
    items.push(rec(2, { status: 'CONVERTING', utteranceCount: 0 }))
    await user.click(b)
    expect(await screen.findByText('변환 중인 녹음 1개 제외')).toBeInTheDocument()
  })

  test.each([
    ['새로 추가', 'ADD'],
    ['바꾸기', 'REPLACE'],
  ])('이미 있으면 새로 추가·바꾸기를 묻는다 — %s', async (name, mode) => {
    const s = server(minutes({ hasMinutes: true, canAdd: true }))
    s.onPost = (body) => (body.mode ? HttpResponse.json((s.state = running()), { status: 202 }) : exists(true))
    const { user } = setup(s)
    await user.click(await button())
    const dialog = within(await screen.findByRole('dialog', { name: '이미 작성된 회의록이 있습니다' }))
    expect(dialog.getByText(/새로 추가하면 아직 쓰지 않은 녹음으로 본문 아래에 더합니다/)).toBeInTheDocument()
    expect(dialog.getByText(/작성된 항목을 바꿉니다. 고친 내용도 바뀝니다. 이전 내용은 버전 기록에 남습니다/)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name }))
    await waitFor(() => expect(s.posts).toEqual([{}, { mode }]))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('추가할 것이 없으면 바꾸기만 묻는다', async () => {
    const s = server(minutes({ hasMinutes: true }))
    s.onPost = () => exists(false)
    const { user } = setup(s)
    await user.click(await button())
    const dialog = within(await screen.findByRole('dialog', { name: '회의록 바꾸기' }))
    expect(dialog.getByRole('button', { name: '바꾸기' })).toBeInTheDocument()
    expect(dialog.queryByRole('button', { name: '새로 추가' })).toBeNull()
    expect(dialog.queryByText(/새로 추가하면/)).toBeNull()
  })

  test('선택 창이 열린 사이 잠기면 요청하지 않고 창을 닫는다', async () => {
    const s = server(minutes({ hasMinutes: true, canAdd: true }))
    s.onPost = () => exists(true)
    const { user, queryClient } = setup(s)
    await user.click(await button())
    const dialog = within(await screen.findByRole('dialog'))
    // 창이 열린 사이 동료가 작성을 시작했다.
    s.state = running(2)
    await queryClient.invalidateQueries()
    await waitFor(() => expect(live()).toHaveTextContent('회의록 작성 중'))
    await user.click(dialog.getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await new Promise((r) => setTimeout(r, 30))
    expect(s.posts).toEqual([{}])
  })

  test('취소하면 다시 요청하지 않는다', async () => {
    const s = server(minutes({ hasMinutes: true, canAdd: true }))
    s.onPost = () => exists(true)
    const { user } = setup(s)
    const b = await button()
    await user.click(b)
    await user.click(await screen.findByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(s.posts).toEqual([{}])
    await waitFor(() => expect(b).toHaveFocus())
  })

  test('그 밖의 오류는 알린다', async () => {
    const s = server()
    s.onPost = () => HttpResponse.json({}, { status: 500 })
    const { user } = setup(s)
    await user.click(await button())
    expect(await screen.findByText('회의록을 작성하지 못했습니다')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('끝나면 누른 사람에게만 막대가 보인다', async () => {
    const s = server()
    const { user, queryClient } = setup(s)
    await user.click(await button())
    await button('회의록 작성 중')
    expect(bar().queryByRole('button')).toBeNull()
    s.state = applied()
    await queryClient.invalidateQueries()
    await undoButton()
    expect(bar().getByText('회의록 작성됨')).toBeInTheDocument()
    expect(live()).toHaveTextContent('회의록 작성됨')
  })

  test('작성 중인 내 작업을 본 화면에도 막대가 보인다', async () => {
    const s = server(running())
    const { queryClient } = setup(s)
    await button('회의록 작성 중')
    s.state = applied()
    await queryClient.invalidateQueries()
    await undoButton()
  })

  test('이미 끝나 있던 작업은 막대가 없다', async () => {
    const s = server(applied())
    setup(s)
    await loaded(s)
    expect(bar().queryByRole('button')).toBeNull()
    expect(live()).toBeEmptyDOMElement()
  })

  test('남이 시작한 작업이면 막대가 없다', async () => {
    const s = server()
    // 이미 남의 작업이 도는 중이면 서버는 그 상태를 돌려준다.
    s.onPost = () => HttpResponse.json((s.state = running(2)), { status: 202 })
    const { user, queryClient } = setup(s)
    await user.click(await button())
    await button('회의록 작성 중')
    // 되돌릴 수 있는 작업 id 가 있어도 내가 시작한 것이 아니면 그리지 않는다.
    s.state = { ...applied(2), undoJobId: 5 }
    await queryClient.invalidateQueries()
    await button()
    expect(bar().queryByRole('button')).toBeNull()
  })

  test('시작 응답이 이미 APPLIED 여도 막대가 보인다', async () => {
    const s = server()
    s.onPost = () => HttpResponse.json((s.state = applied()), { status: 202 })
    const { user } = setup(s)
    await user.click(await button())
    await undoButton()
  })

  test.each([
    ['본문에 넣을 수 없으면', true, true],
    ['기능이 꺼졌으면', false, false],
  ])('%s 되돌리기는 잠긴 채 남는다', async (_name, blocked, usable) => {
    const s = server(running(), [rec(1)], usable)
    const { user, queryClient } = setup(s, { blocked })
    await waitFor(() => expect(live()).toHaveTextContent('회의록 작성 중'))
    s.state = applied()
    await queryClient.invalidateQueries()
    const undo = await undoButton()
    expect(undo).toHaveAttribute('aria-disabled', 'true')
    expect(undo).not.toBeDisabled()
    expect(undo).toHaveClass('text-foreground/50')
    expect(undo).not.toHaveClass('opacity-50')
    await user.click(undo)
    await new Promise((r) => setTimeout(r, 30))
    expect(s.undos).toEqual([])
  })

  test('마지막 녹음을 지워도 되돌리기 막대는 남고 작성 단추만 사라진다', async () => {
    const items = [rec(1)]
    const s = server(running(), items)
    const { user, queryClient } = setup(s)
    await button('회의록 작성 중')
    s.state = applied()
    await queryClient.invalidateQueries()
    await undoButton()
    items.length = 0
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByTestId('recording-row-1')).toBeNull())
    expect(screen.queryByRole('button', { name: '회의록 작성' })).toBeNull()
    expect(screen.queryByRole('heading', { name: '녹음' })).toBeNull()
    await user.click(await undoButton())
    await waitFor(() => expect(s.undos).toEqual([5]))
  })

  test('되돌리면 사라지고 초점이 단추로 간다', async () => {
    const s = server()
    s.onPost = () => HttpResponse.json((s.state = applied()), { status: 202 })
    const { user } = setup(s)
    await user.click(await button())
    const undo = await undoButton()
    const focus = vi.spyOn(await button(), 'focus')
    await user.click(undo)
    await waitFor(() => expect(bar().queryByRole('button')).toBeNull())
    expect(s.undos).toEqual([5])
    expect(await button()).toHaveFocus()
    // 읽던 화면을 끌어가지 않게 스크롤 없이 옮긴다.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  test('되돌리는 사이 다른 곳으로 옮긴 초점은 그대로 둔다', async () => {
    const s = server()
    s.onPost = () => HttpResponse.json((s.state = applied()), { status: 202 })
    const held = gate()
    s.handlers.unshift(
      http.post(`${API}/pages/${PAGE}/minutes/:job/undo`, async () => {
        await held.promise
        return HttpResponse.json((s.state = minutes({ jobId: 5, status: 'UNDONE', requestedBy: ME })))
      }),
    )
    const { user } = setup(s)
    await user.click(await button())
    await user.click(await undoButton())
    const body = screen.getByRole('textbox', { name: '본문' })
    await user.click(body)
    held.release()
    await waitFor(() => expect(bar().queryByRole('button')).toBeNull())
    await settleAbsence(30)
    expect(body).toHaveFocus()
  })

  test('되돌리기가 실패하면 알리고 상태를 다시 받는다', async () => {
    const s = server()
    s.onPost = () => HttpResponse.json((s.state = applied()), { status: 202 })
    s.handlers.unshift(http.post(`${API}/pages/${PAGE}/minutes/:job/undo`, () => HttpResponse.json({}, { status: 500 })))
    const { user } = setup(s)
    await user.click(await button())
    const undo = await undoButton()
    const gets = s.gets
    await user.click(undo)
    expect(await screen.findByText('회의록을 되돌리지 못했습니다')).toBeInTheDocument()
    await waitFor(() => expect(s.gets).toBeGreaterThan(gets))
  })

  test('노트를 옮기면 사라진다', async () => {
    const s = server()
    s.onPost = () => HttpResponse.json((s.state = applied()), { status: 202 })
    const { user } = setup(s)
    await user.click(await button())
    await undoButton()
    const move = screen.getByRole('button', { name: '다른 노트' })
    await user.click(move)
    await waitFor(() => expect(bar().queryByRole('button')).toBeNull())
    // 원래 노트로 돌아와도 기억은 남지 않는다 — 되돌릴 수 있는 상태를 다시 받아도 막대가 없다.
    await user.click(move)
    await button()
    await loaded(s)
    expect(bar().queryByRole('button')).toBeNull()
  })

  test('새로 추가가 실패해도 앞 회의록을 되돌릴 수 있다', async () => {
    const s = server()
    s.onPost = () => HttpResponse.json((s.state = applied()), { status: 202 })
    const { user, queryClient } = setup(s)
    await user.click(await button())
    await undoButton()
    s.state = failed(ME, { hasMinutes: true, canUndo: true, undoJobId: 5 })
    await queryClient.invalidateQueries()
    await button('회의록 작성 실패 · 다시 시도')
    await user.click(await undoButton())
    await waitFor(() => expect(s.undos).toEqual([5]))
  })

  test('추가가 실패한 뒤 마지막 녹음을 지워도 「작성됨」이라고 알리지 않는다', async () => {
    const items = [rec(1)]
    const s = server(minutes(), items)
    s.onPost = () => HttpResponse.json((s.state = applied()), { status: 202 })
    const { user, queryClient } = setup(s)
    await user.click(await button())
    await undoButton()
    s.state = failed(ME, { hasMinutes: true, canUndo: true, undoJobId: 5 })
    await queryClient.invalidateQueries()
    await waitFor(() => expect(live()).toHaveTextContent('회의록 작성 실패'))
    items.length = 0
    await queryClient.invalidateQueries()
    await waitFor(() => expect(live()).toBeEmptyDOMElement())
    await undoButton()
  })

  test('실패하면 다시 시도', async () => {
    const s = server(failed())
    const { user } = setup(s)
    const retry = await button('회의록 작성 실패 · 다시 시도')
    expect(live()).toHaveTextContent('회의록 작성 실패')
    await user.click(retry)
    expect(s.posts).toEqual([{}])
    // 같은 단추가 작성 중으로 바뀌어 초점이 남는다.
    expect(await button('회의록 작성 중')).toHaveFocus()
  })

  // 링크 모양 단추는 빨간 글자만 옅게 — 바탕·테두리가 생기면 안 된다(WP-3328).
  test('실패한 뒤 잠기면 링크 모양 그대로 글자만 옅다', async () => {
    setup(server(failed()), { blocked: true })
    const retry = await button('회의록 작성 실패 · 다시 시도')
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(retry).toHaveClass('text-destructive/50')
    expect(retry).not.toHaveClass('border-border/50')
    expect(retry).not.toHaveClass('bg-background')
    expect(retry).not.toHaveClass('opacity-50')
  })

  test('한도 대기면 서버 문구', async () => {
    const s = server(failed(ME, { errorCode: 'ASSISTANT_LIMIT', errorMessage: '사용 한도 때문에 15:00 이후에 다시 시도해 주세요' }))
    const { user } = setup(s)
    expect(await screen.findByText('사용 한도 때문에 15:00 이후에 다시 시도해 주세요')).toBeInTheDocument()
    const retry = await button('다시 시도')
    expect(retry).toHaveAccessibleDescription('사용 한도 때문에 15:00 이후에 다시 시도해 주세요')
    await user.click(retry)
    await waitFor(() => expect(s.posts).toEqual([{}]))
  })

  test.each([
    ['기능이 꺼졌으면', true, false],
    ['편집 권한이 없으면', false, true],
  ])('%s 실패 문구와 안내도 없다', async (_name, canEdit, usable) => {
    const message = '사용 한도 때문에 15:00 이후에 다시 시도해 주세요'
    const s = server(failed(ME, { errorCode: 'ASSISTANT_LIMIT', errorMessage: message }), [rec(1)], usable)
    setup(s, { canEdit })
    await screen.findByTestId('recording-row-1')
    await loaded(s)
    expect(screen.queryByText(message)).toBeNull()
    expect(screen.queryByRole('button', { name: /다시 시도/ })).toBeNull()
    expect(live()).toBeEmptyDOMElement()
  })

  test('실패는 누른 사람에게만', async () => {
    const s = server(failed(2))
    setup(s)
    await loaded(s)
    expect(await button()).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /다시 시도/ })).toBeNull()
    expect(live()).toBeEmptyDOMElement()
  })
})
