// 「HTML 문서」 페이지 화면(WP-1307) — 화면 테스트. 노트 페이지 자리(WikiPageView)를 띄워 kind=HTML 이면 블록 편집기 대신 이 화면이 그려지는지,
// 격리 iframe 의 sandbox(보안), 보기/편집/소스 권한, 소스 저장 payload·409 안내, 원본 내려받기 형식, 버전 미리보기·되돌리기를 본다.
// 편집 잠금(WP-1308): 남이 편집 중 띠·막힌 단추, 편집 → 저장/취소, 이어 고치기 묻기, 잠금 풀기(소유자), 남이 가져가면 편집 끝.
// 편집기 쪽 조회(멘션·요약·동기화)는 핸들러를 주지 않는다 — 편집기가 뜨면 처리되지 않은 요청으로 테스트가 실패한다.
import type { QueryClient } from '@tanstack/react-query'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { type ReactNode, useState } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { HeaderTier } from '@/components/layout/useHeaderTier'
import { emitAiStreamEvent } from '@/lib/aiEventBus'
import { emitIdentityChange } from '@/lib/auth/identityChange'
import { AUTH_FLAG_KEY } from '@/lib/auth/sessionFlag'
import { createGate, expectBusyButton, expectClosingWith, expectReadyButton, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { expectToggleLook } from '@/test/kits/projects/listBoard'
import { moveIframe, sendPickerMessage } from '@/test/kits/wiki/htmlEditFrame'
import { htmlScriptsCheckHandlers } from '@/test/kits/wiki/htmlScriptsCheck'
import { wikiOpenHandlers } from '@/test/msw/baseHandlers'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { WikiHtmlDraftInfo, WikiHtmlLockStatus, WikiPageDetail, WikiRevisionDetail, WikiRevisionList, WikiRole } from '@/types/wiki'

import { wikiHtmlLock, wikiHtmlPageDetail, wikiPageSummary, wikiSpace } from '../../../../e2e/factories/wiki.factory'
import { useDeletePage, useDeleteSpace } from '../../../hooks/queries/useWikiMutations'
import { wikiKeys } from '../../../hooks/queries/wikiKeys'
import { HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS } from '../../../hooks/useHtmlTextEdit'
import { handleResourceEvent } from '../../../hooks/useResourceStream'
import { handleWikiEvent } from '../../../hooks/useWikiStream'
import { hasUnsavedInput } from '../../../lib/unsavedInput'
import { EDIT_LOCKED_REASON } from '../../../lib/wiki/editLock'
import { WikiPageView } from '../WikiPageView'
import { HTML_EDIT_END_WAIT_MS, HTML_EDIT_HEARTBEAT_MS, HTML_EDIT_IDLE_MS, HTML_LEAVE_RETRY_MS } from './useHtmlEditSession'

// 머리 줄 단계(WP-3644) — jsdom 은 폭을 잴 수 없어 훅을 끊고 테스트가 단계를 정한다.
const headerTier = vi.hoisted(() => ({ value: 'full' as HeaderTier }))
vi.mock('@/components/layout/useHeaderTier', () => ({ useHeaderTier: () => headerTier.value }))

const PAGE_ID = 9
/** 「편집」 때 서버가 주는 편집 세션 표지 — 신호·취소·저장이 돌려준다. */
const TOKEN = 'tok-1'
/** 내 잠금(테스트 사용자 id 1) — 「편집」 응답과 신호 응답의 시작 시각이 같아야 이 세션으로 본다. */
const MY_LOCK = wikiHtmlLock({ locked: true, mine: true, holderId: 1, holderName: '나' })

/** 편집 iframe 이 「flush」에 보내는 답 — items 는 아직 부모에 닿지 않았던 글자. */
type FlushReply = (items?: { ref: string; html: string }[]) => void
/** 편집 iframe 이 「flush」를 어떻게 다루나 — 기본은 남은 것 없이 바로 답한다(jsdom 은 iframe 스크립트를 돌리지 않는다, WP-3505). */
let onFlush: (reply: FlushReply) => void
let frameWindowSpy: { mockRestore: () => void }

beforeEach(() => {
  headerTier.value = 'full'
  onFlush = (reply) => reply()
  const original = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!.get!
  const patched = new WeakSet<Window>()
  // iframe 창은 화면이 만들 때마다 새로 생긴다 — 처음 꺼낼 때 그 창의 postMessage 를 바꿔 둔다.
  frameWindowSpy = vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(function (this: HTMLIFrameElement) {
    const win = original.call(this) as Window | null
    if (win && !patched.has(win)) {
      patched.add(win)
      win.postMessage = ((message: { type?: string; token?: string; cmd?: string; id?: number }) => {
        if (message.type !== 'wp-html-edit' || message.cmd !== 'flush') return
        onFlush((items = []) => {
          const data = { type: 'wp-html-edit', token: message.token, event: 'edits', items, flushed: message.id }
          act(() => {
            window.dispatchEvent(new MessageEvent('message', { source: win, data }))
          })
        })
      }) as Window['postMessage']
    }
    return win
  })
})

afterEach(() => {
  // 고치던 채 끝난 테스트는 화면이 내려가며 마지막 입력을 남기려 한다(WP-3523) — 실패하면 다시 보내기·「저장 안 한 입력」이 다음 테스트로 새므로 여기서 멈춘다.
  cleanup()
  emitIdentityChange()
  frameWindowSpy.mockRestore()
})

/**
 * 문서 스크립트가 iframe 을 붙잡은 것처럼 「flush」에 답하지 않는다. respond 를 부르면 밀린 물음에 차례로 답하고 그 뒤로는 바로 답한다 —
 * html 을 주면 밀린 답에 제목의 고친 글자를 싣는다.
 */
function muteFrame() {
  // 문서가 뜬 뒤라야 답 없음이 「못 받았다」가 된다 — 뜨기 전에는 잃을 입력이 없다.
  visualFrame().send({ event: 'ready' })
  const held: FlushReply[] = []
  onFlush = (reply) => held.push(reply)
  const respond = (html?: string) => {
    onFlush = (reply) => reply()
    const items = html == null ? [] : [{ ref: `s:${visualFrame().index('h1')}`, html }]
    held.splice(0).forEach((reply) => reply(items))
  }
  return { held, respond }
}

/** 문서가 답하지 않을 때의 「저장」 안내(WP-3505). */
const SAVE_UNANSWERED_TEXT = /마지막으로 고친 내용을 받지 못해 저장하지 않았습니다/
/** 답을 기다리는 사이 AI 「적용」 등으로 화면이 바뀌었을 때의 안내(WP-3505). */
const SCREEN_CHANGED_TEXT = /문서의 응답을 기다리는 사이 편집 화면이 바뀌어/
/** 문서가 답하지 않을 때 스크립트 스위치를 바꾼 뒤의 안내(WP-3505). */
const SWITCH_UNANSWERED_TEXT = /스크립트 설정은 바꿨지만/

/** 잠금 요청 기록 — 편집 시작(POST)·끝내기(DELETE 쿼리) 순서를 본다. */
type LockCall = { method: string; query?: string }

/** 「떠나기」를 누르면 안의 화면만 내려간다 — 토스트 영역은 남는다. */
function Leavable({ children }: { children: ReactNode }) {
  const [left, setLeft] = useState(false)
  if (left) return null
  return (
    <>
      <button type="button" onClick={() => setLeft(true)}>
        떠나기
      </button>
      {children}
    </>
  )
}

/**
 * HTML 문서 페이지를 연다 — detail 은 함수로 받아 저장·복원 뒤 다시 받을 때 바뀐 값을 돌려줄 수 있다.
 * lock: 잠금 상태(GET) — 기본은 잠금 없음. draft: 「편집」 때 돌려줄 내 임시 저장본. lockCalls 에 잠금 요청이 쌓인다.
 */
function open({
  role = 'OWNER',
  detail = () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3 }),
  lock = () => wikiHtmlLock(),
  draft = null,
  handlers = [],
  leavable = false,
  beside,
}: {
  leavable?: boolean
  /** 페이지 옆에 함께 띄울 것 — 사이드바처럼 같은 문서를 지우는 화면. */
  beside?: ReactNode
  role?: WikiRole
  detail?: () => WikiPageDetail
  lock?: () => WikiHtmlLockStatus
  draft?: WikiHtmlDraftInfo | null
  handlers?: RequestHandler[]
} = {}) {
  const lockCalls: LockCall[] = []
  const page = (
    <>
      {beside}
      <WikiPageView pageId={PAGE_ID} spaceId={1} />
    </>
  )
  const view = renderScreen(leavable ? <Leavable>{page}</Leavable> : page, {
    path: `/wiki/spaces/1/pages/${PAGE_ID}`,
    handlers: [
      ...handlers,
      // 노트 스크립트 점검(WP-1290) — 기본은 점검 전(결과 없음).
      ...htmlScriptsCheckHandlers().handlers,
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 1, name: '팀 노트', role })])),
      http.get('/api/v1/wiki/spaces/1/pages', () =>
        HttpResponse.json([wikiPageSummary({ id: PAGE_ID, title: '분기 대시보드', kind: 'HTML' })]),
      ),
      // 노트를 열면 「최근」 기록(WP-1764)이 나간다 — 공용 204 핸들러.
      ...wikiOpenHandlers,
      http.get(`/api/v1/wiki/pages/${PAGE_ID}`, () => HttpResponse.json(detail())),
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => HttpResponse.json(lock())),
      http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
        lockCalls.push({ method: 'POST' })
        return HttpResponse.json({ token: TOKEN, lock: MY_LOCK, draft })
      }),
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => HttpResponse.json(MY_LOCK)),
      http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, ({ request }) => {
        lockCalls.push({ method: 'DELETE', query: new URL(request.url).search })
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  return { ...view, lockCalls }
}

/** 편집 중 「소스」 — 처음 「편집」은 보이는 화면 편집(WP-1309)이라, 소스 칸으로 고치는 테스트는 소스 + 미리보기로 옮겨 간다. */
async function toSource(user: ScreenUser) {
  await user.click(await screen.findByTestId('wiki-html-mode-source'))
  return screen.findByTestId<HTMLTextAreaElement>('wiki-html-source')
}

/** 문서 iframe 이 테마와 무관한 흰 종이 캔버스인지(WP-1660) — 앱 테마색(bg-background)이 투명 캔버스 뒤로 비치면 다크 테마에서 글자가 묻힌다. */
function expectPaperCanvas(frame: HTMLElement) {
  expect(frame).toHaveClass('bg-white')
  expect(frame).not.toHaveClass('bg-background')
}

/** 남아 있던 내 임시 저장본 — 그사이 다른 저장은 없었다. */
const MY_DRAFT = { html: '<p>고치던 내용</p>', baseVersion: 3, updatedAt: '2026-11-02T09:00:00Z', pageChangedSince: false }

/** 편집 중 신호의 응답 — 잠금이 풀려 이 세션 것이 아니다(mine=false). */
const releasedBeat = () => http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => HttpResponse.json(wikiHtmlLock()))

test('kind=HTML 이면 편집기 대신 원본을 격리 iframe 으로 그린다 — 스크립트는 기본 멈춤이고 스위치로 켜도 allow-same-origin 은 없다(WP-1290)', async () => {
  open()
  const frame = await screen.findByTestId('wiki-html-frame')
  // 스크립트가 든 문서라 제목 아래 스크립트 줄이 뜨고, 켜기 전에는 스크립트를 돌리지 않는다.
  expect(frame.getAttribute('sandbox')?.split(/\s+/)).not.toContain('allow-scripts')
  // 고정 높이 문서라 body 가 스크롤을 맡는다(WP-1749) — 스크립트가 멈춘 동안은 창 스크롤에 기댈 스크립트가 없다.
  expect(frame.getAttribute('srcdoc')).toContain('data-scrolling-document')
  const bar = await screen.findByTestId('wiki-html-script-bar')
  expect(bar).toHaveTextContent('스크립트가 있는 HTML 블록 1개')
  await userEvent.click(within(bar).getByRole('switch', { name: '스크립트 실행' }))
  const running = await screen.findByTestId('wiki-html-frame')
  await waitFor(() => expect(running.getAttribute('sandbox')?.split(/\s+/)).toContain('allow-scripts'))
  const sandbox = screen.getByTestId('wiki-html-frame').getAttribute('sandbox') ?? ''
  expect(sandbox).not.toContain('allow-same-origin')
  expect(sandbox).not.toContain('allow-popups-to-escape-sandbox')
  // 문서 스크립트가 돌면 body 스크롤 스타일을 넣지 않는다(WP-1749) — window.scrollY·scroll 이벤트에 기대는 스크립트가 깨지지 않게.
  expect(screen.getByTestId('wiki-html-frame').getAttribute('srcdoc')).not.toContain('data-scrolling-document')
  expect(frame.getAttribute('srcdoc')).toContain('<h1>매출 차트</h1>')
  // 다크 테마에서도 흰 종이 캔버스(WP-1660).
  expectPaperCanvas(screen.getByTestId('wiki-html-frame'))
  // 블록 편집기(TipTap)는 뜨지 않는다.
  expect(document.querySelector('.wiki-editor')).toBeNull()
  await waitFor(() => expect(screen.getByTestId('wiki-breadcrumb')).toHaveTextContent('팀 노트분기 대시보드'))
})

test('목차를 켜 둔 채 HTML 문서를 열어도 「목차」 단추·패널이 없다(WP-3209)', async () => {
  localStorage.setItem('wiki.toc.open', '1')
  open()
  await screen.findByTestId('wiki-html-frame')
  expect(screen.queryByRole('button', { name: '목차' })).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-toc-panel')).not.toBeInTheDocument()
  localStorage.removeItem('wiki.toc.open')
})

test('보기 전용(VIEWER)에게는 편집·다시 올리기가 없고 소스(읽기 전용)·원본 내려받기·버전 기록만 있다', async () => {
  const { user } = open({ role: 'VIEWER' })
  await screen.findByTestId('wiki-html-frame')
  expect(screen.queryByTestId('wiki-html-mode-edit')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('wiki-html-mode-source'))
  const source = screen.getByTestId<HTMLTextAreaElement>('wiki-html-source-readonly')
  expect(source.readOnly).toBe(true)
  expect(source.value).toContain('<h1>매출 차트</h1>')
  expect(screen.queryByTestId('wiki-html-reupload')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-share-button')).not.toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-download')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-history')).toBeInTheDocument()
  // 제목도 고칠 수 없다(입력란이 아니다).
  expect(screen.getByTestId('wiki-html-title').tagName).toBe('P')
})

test('편집 중 HTML 문서의 제목 입력란은 「페이지 제목」이라는 접근 이름을 갖는다', async () => {
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  expect(screen.getByRole('textbox', { name: '페이지 제목' })).toHaveValue('분기 대시보드')
})

/** 제목 저장(PUT)을 차례로 답한다(WP-3575) — answer 는 몇 번째 요청인지 받는다. 보낸 본문은 bodies 에 쌓인다. */
function recordTitleSaves(answer: (n: number, title: string) => Response) {
  const bodies: { title: string }[] = []
  const handler = http.put(`/api/v1/wiki/pages/${PAGE_ID}`, async ({ request }) => {
    const body = (await request.json()) as { title: string }
    bodies.push(body)
    return answer(bodies.length - 1, body.title)
  })
  return { bodies, handler }
}

/** 제목 칸의 글을 바꾸고 Enter 로 저장한다. */
async function saveNewTitle(user: ScreenUser) {
  const input = await screen.findByRole('textbox', { name: '페이지 제목' })
  await user.clear(input)
  await user.paste('새 대시보드')
  await user.keyboard('{Enter}')
  return input
}

/** 제목 저장 실패 안내(WP-3575)의 첫 줄. */
const TITLE_NOT_SAVED = '이 제목은 저장되지 않았습니다'

test('제목 저장이 실패하면 알리고 친 제목을 칸에 남기며, Enter 로 다시 저장한다(WP-3575)', async () => {
  const { bodies, handler } = recordTitleSaves((n, title) =>
    n === 0
      ? HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })
      : HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3, title })),
  )
  const { user } = open({ handlers: [handler] })
  const input = await saveNewTitle(user)
  const notice = await screen.findByTestId('wiki-html-title-error')
  expect(notice).toHaveTextContent(`${TITLE_NOT_SAVED} — 서버 오류`)
  expect(notice).toHaveTextContent('제목 칸에서 Enter 를 누르면 다시 저장합니다')
  // 토스트와 안내 두 곳에 까닭이 보인다.
  await waitFor(() => expect(screen.getAllByText(/서버 오류/)).toHaveLength(2))
  expect(input).toHaveValue('새 대시보드')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveAccessibleDescription(new RegExp(TITLE_NOT_SAVED))

  // 칸을 드나들기만 하면 다시 보내지 않는다.
  await user.click(input)
  await user.tab()
  expect(bodies).toHaveLength(1)
  await user.type(input, '{Enter}')
  await waitFor(() => expect(bodies.map((b) => b.title)).toEqual(['새 대시보드', '새 대시보드']))
  await waitFor(() => expect(screen.queryByTestId('wiki-html-title-error')).not.toBeInTheDocument())
  expect(input).toHaveValue('새 대시보드')
  expect(input).not.toHaveAttribute('aria-invalid')
  expect(input).not.toHaveAttribute('aria-describedby')
})

test('수정 잠금으로 거절돼 읽기 전용이 되면 실패 안내와 친 제목은 남기고 Enter 안내는 거둔다(WP-3575)', async () => {
  let lockedNow = false
  const { handler } = recordTitleSaves(() => {
    lockedNow = true
    return HttpResponse.json({ status: 409, message: '잠긴 페이지', errors: { code: 'PAGE_EDIT_LOCKED' } }, { status: 409 })
  })
  const { user, queryClient } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...(lockedNow ? EDIT_LOCKED : {}) }),
    handlers: [handler],
  })
  const input = await saveNewTitle(user)
  await screen.findByTestId('wiki-html-title-error')
  // 실제 앱에서는 잠금 이벤트가 상세를 다시 받게 한다.
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(input).toHaveAttribute('readonly'))
  const notice = screen.getByTestId('wiki-html-title-error')
  expect(notice).toHaveTextContent(`${TITLE_NOT_SAVED} — 잠긴 페이지`)
  expect(notice).not.toHaveTextContent('Enter')
  expect(input).toHaveValue('새 대시보드')
})

test('네트워크가 끊겨 실패해도 친 제목이 남는다(WP-3575)', async () => {
  const { handler } = recordTitleSaves(() => HttpResponse.error())
  const { user } = open({ handlers: [handler] })
  const input = await saveNewTitle(user)
  expect(await screen.findByTestId('wiki-html-title-error')).toHaveTextContent(`${TITLE_NOT_SAVED} — 네트워크 연결을 확인한 뒤 다시 시도하세요`)
  expect(input).toHaveValue('새 대시보드')
})

test('제목을 빠르게 두 번 바꿔도 앞 저장이 늦게 닿아 새 제목을 덮지 않는다(WP-3575)', async () => {
  // 앞 요청은 release 때 서버에 닿는다 — 함께 보내면 뒤 제목이 먼저 저장되고 앞 제목이 그 위를 덮는다.
  const { opened, release } = createGate()
  const received: string[] = []
  const applied: string[] = []
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, title: applied.at(-1) ?? '분기 대시보드' }),
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}`, async ({ request }) => {
        const { title } = (await request.json()) as { title: string }
        received.push(title)
        if (received.length === 1) await opened
        applied.push(title)
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3, title }))
      }),
    ],
  })
  const input = await saveNewTitle(user)
  await waitFor(() => expect(received).toEqual(['새 대시보드']))
  await user.clear(input)
  await user.paste('더 새 대시보드')
  await user.keyboard('{Enter}')
  await settleAbsence()
  release()
  await waitFor(() => expect(applied).toHaveLength(2))
  expect(applied).toEqual(['새 대시보드', '더 새 대시보드'])
  expect(input).toHaveValue('더 새 대시보드')
})

test('제목 저장이 성공하면 안내 없이 새 제목이 보인다(WP-3575)', async () => {
  let current = '분기 대시보드'
  const { bodies, handler } = recordTitleSaves((_, title) => {
    current = title
    return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3, title }))
  })
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, title: current }),
    handlers: [
      handler,
      http.get('/api/v1/wiki/spaces/1/pages', () =>
        HttpResponse.json([wikiPageSummary({ id: PAGE_ID, title: current, kind: 'HTML' })]),
      ),
    ],
  })
  const input = await saveNewTitle(user)
  await waitFor(() => expect(screen.getByTestId('wiki-breadcrumb-current')).toHaveTextContent('새 대시보드'))
  expect(input).toHaveValue('새 대시보드')
  expect(bodies).toHaveLength(1)
  expect(screen.queryByTestId('wiki-html-title-error')).not.toBeInTheDocument()
})

test('편집 → 고쳐 저장하면 잠금을 얻고, 고치기 시작한 version 으로 {html, version} 을 PUT 하고 보기로 돌아와 새 원본을 그린다', async () => {
  const saves: unknown[] = []
  let current = wikiHtmlPageDetail({ id: PAGE_ID, version: 3 })
  const { user, lockCalls } = open({
    detail: () => current,
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        const body = (await request.json()) as { html: string; version: number; lockToken?: string }
        saves.push(body)
        current = { ...current, html: body.html, version: 4 }
        return HttpResponse.json(current)
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  expect(lockCalls).toEqual([{ method: 'POST' }])
  // 편집하는 동안 보기는 잠기고 저장·취소가 보인다. 처음엔 보이는 화면 편집 — 「소스」로 소스 + 미리보기에 간다.
  expect(screen.getByTestId('wiki-html-mode-view')).toBeDisabled()
  expect(screen.queryByTestId('wiki-html-reupload')).not.toBeInTheDocument()
  expect(await screen.findByTestId('wiki-html-visual-frame')).toBeInTheDocument()
  const source = await toSource(user)
  expect(screen.getByTestId('wiki-html-mode-source')).toHaveAttribute('aria-pressed', 'true')
  // WP-2066: 켜진 모드 단추는 TOGGLE_ON 클래스, 꺼진 단추는 갖지 않는다(secondary 로만 표시하지 않는다).
  for (const cls of ['text-primary', 'border-primary/50', 'bg-primary/10']) {
    expect(screen.getByTestId('wiki-html-mode-source')).toHaveClass(cls)
    expect(screen.getByTestId('wiki-html-mode-view')).not.toHaveClass(cls)
  }
  expect(source.value).toContain('<h1>매출 차트</h1>')
  await user.clear(source)
  await user.click(source)
  await user.paste('<p>새 원본</p>')
  // 미리보기는 늦춰 따라간다.
  await waitFor(() => expect(screen.getByTestId('wiki-html-preview').getAttribute('srcdoc')).toContain('<p>새 원본</p>'))
  // 편집 미리보기도 보기와 같은 흰 종이 캔버스(WP-1660).
  expectPaperCanvas(screen.getByTestId('wiki-html-preview'))
  // 편집 미리보기도 고정 높이로 스스로 스크롤 — body 가 스크롤을 맡는다(WP-1749).
  expect(screen.getByTestId('wiki-html-preview').getAttribute('srcdoc')).toContain('data-scrolling-document')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  // 편집 「저장」은 이 세션의 표지를 싣는다 — 서버가 저장과 함께 잠금을 푼다.
  await waitFor(() => expect(saves).toEqual([{ html: '<p>새 원본</p>', version: 3, lockToken: TOKEN }]))
  const frame = await screen.findByTestId('wiki-html-frame')
  expect(frame.getAttribute('srcdoc')).toContain('<p>새 원본</p>')
  expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
  // 저장이 잠금을 푼다(서버) — 화면은 따로 풀기 요청을 보내지 않는다.
  expect(lockCalls).toEqual([{ method: 'POST' }])
})

test('저장이 409 면 알리고 소스를 남긴 채, 다시 받은 version 으로 기준을 옮겨 다음 저장이 409 에 갇히지 않는다', async () => {
  const saves: { version: number }[] = []
  // 처음 연 판은 3, 남이 저장한 뒤 다시 받으면 4.
  let version = 3
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version }),
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        const body = (await request.json()) as { html: string; version: number }
        saves.push({ version: body.version })
        if (body.version !== 4) return HttpResponse.json({ status: 409, message: 'version 충돌' }, { status: 409 })
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 5, html: body.html }))
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await user.click(await toSource(user))
  await user.paste('<p>내 수정</p>')
  version = 4 // 고치는 사이 다른 사람이 저장했다.
  await user.click(screen.getByTestId('wiki-html-source-save'))
  expect(await screen.findByText(/다른 사람이 먼저 저장했습니다/)).toBeInTheDocument()
  expect(screen.getByTestId<HTMLTextAreaElement>('wiki-html-source').value).toContain('<p>내 수정</p>')
  // 다시 받은 판(4)으로 기준이 옮겨져 한 번 더 저장하면 지금 소스로 바뀐다.
  await waitFor(() => expect(screen.getByTestId('wiki-html-source-save')).toBeEnabled())
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([{ version: 3 }, { version: 4 }]))
  expect(await screen.findByTestId('wiki-html-frame')).toBeInTheDocument()
})

test('저장이 수정 잠금(409 PAGE_EDIT_LOCKED)으로 막히면 version 충돌이 아니라 잠긴 페이지라고 알리고 소스를 남긴다(WP-3210)', async () => {
  // 내 다른 창에서 잠근 경우 — 이 창의 편집 세션은 그대로라 「저장」까지 가서 거절된다.
  const { user } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () =>
        HttpResponse.json(
          { status: 409, message: '잠긴 페이지', errors: { code: 'PAGE_EDIT_LOCKED' } },
          { status: 409 },
        ),
      ),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await user.click(await toSource(user))
  await user.paste('<p>내 수정</p>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  expect(await screen.findByText('잠긴 페이지 — 수정 잠금을 해제한 뒤 저장할 수 있습니다')).toBeInTheDocument()
  expect(screen.queryByText(/다른 사람이 먼저 저장했습니다/)).not.toBeInTheDocument()
  expect(screen.getByTestId<HTMLTextAreaElement>('wiki-html-source').value).toContain('<p>내 수정</p>')
})

test('저장이 권한 변경 중(409 PAGE_ACCESS_CHANGING)으로 막히면 판 충돌이라 하지 않고, 같은 판으로 다시 저장할 수 있다(WP-3498)', async () => {
  const saves: { version: number }[] = []
  let details = 0
  const { user } = open({
    detail: () => {
      details += 1
      return wikiHtmlPageDetail({ id: PAGE_ID, version: 3 })
    },
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        const body = (await request.json()) as { html: string; version: number }
        saves.push({ version: body.version })
        if (saves.length > 1) return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4, html: body.html }))
        return HttpResponse.json(
          { status: 409, message: '노트 권한이 바뀌는 중입니다. 잠시 뒤 다시 시도해 주세요', errors: { code: 'PAGE_ACCESS_CHANGING' } },
          { status: 409 },
        )
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await user.click(await toSource(user))
  await user.paste('<p>내 수정</p>')
  const before = details
  await user.click(screen.getByTestId('wiki-html-source-save'))
  expect(await screen.findByText('노트 권한이 바뀌는 중입니다. 잠시 뒤 다시 시도해 주세요')).toBeInTheDocument()
  expect(screen.queryByText(/다른 사람이 먼저 저장했습니다/)).not.toBeInTheDocument()
  expect(screen.getByTestId<HTMLTextAreaElement>('wiki-html-source').value).toContain('<p>내 수정</p>')
  await waitFor(() => expect(screen.getByTestId('wiki-html-source-save')).toBeEnabled())
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([{ version: 3 }, { version: 3 }]))
  // 판이 바뀐 것이 아니라 상세를 다시 받지 않는다.
  expect(details).toBe(before)
})

test('저장이 413 이면 서버 문구를 그대로 알린다', async () => {
  const { user } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () =>
        HttpResponse.json({ status: 413, message: 'HTML 문서는 5MB 까지 올릴 수 있습니다' }, { status: 413 }),
      ),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await user.click(await screen.findByTestId('wiki-html-source-save'))
  expect(await screen.findByText('HTML 문서는 5MB 까지 올릴 수 있습니다')).toBeInTheDocument()
})

test('원본 내려받기는 application/octet-stream Blob 을 「제목.html」로 저장시킨다(앱 창은 이동하지 않는다)', async () => {
  const created: Blob[] = []
  const spy = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
    created.push(b as Blob)
    return 'blob:fake'
  })
  const clicks: string[] = []
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push(this.download)
  })
  try {
    const { user, location } = open()
    await user.click(await screen.findByTestId('wiki-html-download'))
    expect(created).toHaveLength(1)
    expect(created[0].type).toBe('application/octet-stream')
    expect(await created[0].text()).toContain('<h1>매출 차트</h1>')
    expect(clicks).toEqual(['분기 대시보드.html'])
    expect(location()).toBe(`/wiki/spaces/1/pages/${PAGE_ID}`)
  } finally {
    spy.mockRestore()
    clickSpy.mockRestore()
  }
})

test('버전 기록 → 판을 고르면 그 원본을 격리 iframe 으로 미리 보고, 「이 버전으로 되돌리기」가 복원을 부르고 페이지를 바꾼다', async () => {
  let current = wikiHtmlPageDetail({ id: PAGE_ID, version: 3 })
  const restored: number[] = []
  const list: WikiRevisionList = {
    current: { version: 3, editedAt: '2026-01-02T00:00:00Z', editors: [] },
    items: [
      { version: 2, title: '분기 대시보드', editedAt: '2026-01-01T09:00:00Z', createdAt: '2026-01-01T09:00:00Z', reason: 'SESSION', editors: [{ id: 1, name: '김철수' }], aiActor: null },
    ],
  }
  const rev: WikiRevisionDetail = { ...list.items[0], body: '예전 글', html: '<p>예전 원본</p>' }
  const { user } = open({
    detail: () => current,
    handlers: [
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions`, () => HttpResponse.json(list)),
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions/2`, () => HttpResponse.json(rev)),
      http.post(`/api/v1/wiki/pages/${PAGE_ID}/revisions/2/restore`, () => {
        restored.push(2)
        current = { ...current, html: '<p>예전 원본</p>', version: 4 }
        return HttpResponse.json(current)
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-history'))
  const dialog = await screen.findByTestId('wiki-html-revision-dialog')
  // 현재 버전에선 되돌리기가 없다.
  expect(within(dialog).queryByTestId('wiki-html-revision-restore')).not.toBeInTheDocument()
  await user.click(await within(dialog).findByTestId('wiki-html-revision-2'))
  const preview = await within(dialog).findByTestId('wiki-html-revision-frame')
  await waitFor(() => expect(preview.getAttribute('srcdoc')).toContain('<p>예전 원본</p>'))
  expect(preview.getAttribute('sandbox')).not.toContain('allow-same-origin')
  // 이전 버전 미리보기도 흰 종이 캔버스(WP-1660).
  expectPaperCanvas(preview)
  await user.click(within(dialog).getByTestId('wiki-html-revision-restore'))
  await waitFor(() => expect(restored).toEqual([2]))
  await waitFor(() => expect(screen.queryByTestId('wiki-html-revision-dialog')).not.toBeInTheDocument())
  expect(screen.getByTestId('wiki-html-frame').getAttribute('srcdoc')).toContain('<p>예전 원본</p>')
})

test('보기 전용(VIEWER)은 버전 미리보기만 하고 되돌리기는 없다', async () => {
  const list: WikiRevisionList = {
    current: { version: 3, editedAt: '2026-01-02T00:00:00Z', editors: [] },
    items: [{ version: 2, title: 'x', editedAt: '2026-01-01T09:00:00Z', createdAt: '2026-01-01T09:00:00Z', reason: null, editors: [], aiActor: null }],
  }
  const { user } = open({
    role: 'VIEWER',
    handlers: [
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions`, () => HttpResponse.json(list)),
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions/2`, () => HttpResponse.json({ ...list.items[0], body: '', html: '<p>옛</p>' })),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-history'))
  await user.click(await screen.findByTestId('wiki-html-revision-2'))
  await screen.findByTestId('wiki-html-revision-frame')
  expect(screen.queryByTestId('wiki-html-revision-restore')).not.toBeInTheDocument()
})

// ── 편집 잠금(WP-1308) ─────────────────────────────────────────────────

test('남이 편집 중이면 위 띠에 그 사람을 알리고 편집·다시 올리기를 막는다(편집자에겐 잠금 풀기가 없다)', async () => {
  open({ role: 'EDITOR', lock: () => wikiHtmlLock({ locked: true, holderName: '김민지' }) })
  const banner = await screen.findByTestId('wiki-html-lock-banner')
  expect(banner).toHaveTextContent('김민지 님이 편집 중입니다 — 저장될 때까지 보기만 할 수 있습니다')
  expect(screen.getByTestId('wiki-html-mode-edit')).toBeDisabled()
  expect(screen.getByTestId('wiki-html-reupload')).toBeDisabled()
  expect(screen.queryByTestId('wiki-html-force-unlock')).not.toBeInTheDocument()
  // 보기·소스·원본 내려받기는 그대로 된다.
  expect(screen.getByTestId('wiki-html-mode-source')).toBeEnabled()
  expect(screen.getByTestId('wiki-html-download')).toBeEnabled()
})

test('스페이스 소유자는 「잠금 풀기」 → 확인으로 남의 잠금을 강제로 풀고(force=true), 풀리면 띠가 사라지고 편집할 수 있다', async () => {
  let locked = true
  const { user, lockCalls } = open({
    lock: () => (locked ? wikiHtmlLock({ locked: true, holderName: '김민지', canForceRelease: true }) : wikiHtmlLock()),
  })
  await user.click(await screen.findByTestId('wiki-html-force-unlock'))
  expect(await screen.findByTestId('wiki-html-force-unlock-dialog')).toHaveTextContent('김민지 님의 편집이 끝나고')
  locked = false
  await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
  await waitFor(() => expect(lockCalls).toEqual([{ method: 'DELETE', query: '?force=true&keepDraft=false&holderId=2' }]))
  await waitFor(() => expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument())
  expect(screen.getByTestId('wiki-html-mode-edit')).toBeEnabled()
})

// ── 「잠금 풀기」 확인 창은 연 때의 사람만 푼다(WP-3506) ──────────────────

/** 확인 창을 여는 시점의 잠금(김민지)과, 창을 열어 둔 사이 새로 잡은 잠금들. */
const KIM_HELD = wikiHtmlLock({ locked: true, holderId: 2, holderName: '김민지' })
const LEE_HELD = wikiHtmlLock({ locked: true, holderId: 3, holderName: '이민수', acquiredAt: '2026-11-02T09:06:00Z' })
const KIM_AGAIN = wikiHtmlLock({ locked: true, holderId: 2, holderName: '김민지', acquiredAt: '2026-11-02T09:07:00Z' })

/** 누가 편집을 시작했다는 알림(SSE)을 받는다. */
function lockedBySse(queryClient: QueryClient, { locked, holderId, holderName, acquiredAt, expiresAt }: WikiHtmlLockStatus) {
  act(() => handleWikiEvent(queryClient, 'wiki.page.lock', { spaceId: 1, pageId: PAGE_ID, locked, holderId, holderName, acquiredAt, expiresAt }))
}

/** 「잠금 풀기」를 눌러 확인 창을 연다. */
async function openForceDialog(user: ScreenUser) {
  await user.click(await screen.findByTestId('wiki-html-force-unlock'))
  return screen.findByTestId('wiki-html-force-unlock-dialog')
}

/** 풀기 요청의 응답을 붙들어 둔다 — 요청 쿼리를 queries 에 쌓고, release 하면 204. */
function heldRelease() {
  const gate = createGate()
  const queries: string[] = []
  const handler = http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
    queries.push(new URL(request.url).search)
    await gate.opened
    return new HttpResponse(null, { status: 204 })
  })
  return { handler, queries, release: gate.release }
}

test('「잠금 풀기」 창은 풀린 뒤 닫히는 동안에도 연 때의 이름을 보인다', async () => {
  keepClosingDialogContent()
  let locked = true
  const { user } = open({ lock: () => (locked ? KIM_HELD : wikiHtmlLock()) })
  const dialog = await openForceDialog(user)
  locked = false
  await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
  await waitFor(() => expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument())
  await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'))
  expectClosingWith(dialog, ['김민지 님의 편집이 끝나고'])
  expect(dialog).not.toHaveTextContent('다른 사람 님')
})

test('창을 열어 둔 사이 쥔 사람이 바뀌면 이름은 그대로이고, 확인해도 바뀐 사람의 잠금을 풀지 않는다', async () => {
  let current = KIM_HELD
  const queries: string[] = []
  const message = '그사이 이민수 님이 편집을 시작해 잠금을 풀지 않았습니다 — 이 편집을 끝내려면 「잠금 풀기」를 다시 눌러 주세요'
  const { user, queryClient } = open({
    lock: () => current,
    handlers: [
      http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, ({ request }) => {
        const url = new URL(request.url)
        queries.push(url.search)
        if (url.searchParams.get('holderId') === '3') return new HttpResponse(null, { status: 204 })
        return HttpResponse.json({ status: 409, message, errors: { code: 'HTML_LOCKED', holderName: '이민수' } }, { status: 409 })
      }),
    ],
  })
  const dialog = await openForceDialog(user)
  current = LEE_HELD
  lockedBySse(queryClient, LEE_HELD)
  await waitFor(() => expect(screen.getByTestId('wiki-html-lock-banner')).toHaveTextContent('이민수 님이 편집 중입니다'))
  expect(dialog).toHaveTextContent('김민지 님의 편집이 끝나고')

  await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
  expect(await screen.findByText(message)).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('wiki-html-force-unlock-dialog')).not.toBeInTheDocument())
  expect(queries).toEqual(['?force=true&keepDraft=false&holderId=2'])
  expect(screen.getByTestId('wiki-html-lock-banner')).toHaveTextContent('이민수 님이 편집 중입니다')

  // 새로 확인해야 풀린다 — 창은 지금 쥔 사람을 보이고 그 사람을 푼다.
  expect(await openForceDialog(user)).toHaveTextContent('이민수 님의 편집이 끝나고')
  current = wikiHtmlLock()
  await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
  await waitFor(() => expect(queries.at(-1)).toBe('?force=true&keepDraft=false&holderId=3'))
  await waitFor(() => expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument())
})

for (const [name, next] of [
  ['풀기 응답이 늦어도 그사이 시작한 다른 사람의 편집을 풀림으로 덮지 않는다', LEE_HELD],
  ['풀기 응답 전에 같은 사람이 편집을 다시 시작하면 그 잠금을 풀림으로 덮지 않는다', KIM_AGAIN],
] as const) {
  test(name, async () => {
    let current = KIM_HELD
    const { handler, queries, release } = heldRelease()
    const { user, queryClient } = open({ lock: () => current, handlers: [handler] })
    await openForceDialog(user)
    await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
    await waitFor(() => expect(queries).toHaveLength(1))
    current = next
    unlockBySse(queryClient)
    lockedBySse(queryClient, next)
    await release()
    await waitFor(() => expect(screen.queryByTestId('wiki-html-force-unlock-dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('wiki-html-lock-banner')).toHaveTextContent(`${next.holderName} 님이 편집 중입니다`)
    expect(screen.getByTestId('wiki-html-mode-edit')).toBeDisabled()
  })
}

for (const [name, next] of [
  ['다른 사람의 편집', LEE_HELD],
  ['같은 사람이 다시 시작한 편집', KIM_AGAIN],
] as const) {
  test(`풀기 응답을 기다리다 닫고 ${name}으로 창을 다시 열면, 앞 요청의 응답이 그 창을 닫지 않는다`, async () => {
    let current = KIM_HELD
    const { handler, queries, release } = heldRelease()
    const { user, queryClient } = open({ lock: () => current, handlers: [handler] })
    await openForceDialog(user)
    await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
    await waitFor(() => expect(queries).toHaveLength(1))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('wiki-html-force-unlock-dialog')).not.toBeInTheDocument())
    current = next
    lockedBySse(queryClient, next)
    await openForceDialog(user)
    expect(screen.getByTestId('wiki-html-force-unlock-confirm')).toBeDisabled()
    await release()
    // 응답을 처리해 확인 단추가 다시 켜진 뒤에도 창이 남는다 — 닫히면 새 편집까지 끝난 것으로 보인다.
    await waitFor(() => expect(screen.getByTestId('wiki-html-force-unlock-confirm')).toBeEnabled())
    expect(screen.getByTestId('wiki-html-force-unlock-dialog')).toHaveTextContent(`${next.holderName} 님의 편집이 끝나고`)
  })
}

test('풀기 전에 읽힌 잠금 조회가 응답보다 늦게 와도 풀림을 옛 잠금으로 덮지 않는다', async () => {
  const gate = createGate()
  let gets = 0
  const { user, queryClient } = open({
    handlers: [
      // 두 번째 조회는 풀기 전에 읽혔지만 늦게 온다. 풀기 뒤의 조회(세 번째)만 풀림을 받는다.
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
        const nth = ++gets
        if (nth === 2) await gate.opened
        return HttpResponse.json(nth <= 2 ? KIM_HELD : wikiHtmlLock())
      }),
    ],
  })
  await openForceDialog(user)
  const refetch = queryClient.refetchQueries({ queryKey: wikiKeys.htmlLock(PAGE_ID) })
  await waitFor(() => expect(gets).toBe(2))
  await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
  await waitFor(() => expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument())
  await gate.release()
  await refetch
  // 늦은 응답이 캐시에 들어갔다면 다시 그려질 만큼 기다린다.
  await settle()
  expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-mode-edit')).toBeEnabled()
})

for (const [name, answer, atConfirm] of [
  ['실패해도', () => new HttpResponse(null, { status: 500 }), KIM_HELD],
  ['오지 않아도', () => delay('infinite'), KIM_HELD],
  ['실패해도(창을 열어 둔 사이 같은 사람이 다시 시작한 편집)', () => new HttpResponse(null, { status: 500 }), KIM_AGAIN],
] as const) {
  test(`푼 뒤의 상태 조회가 ${name} 풀린 편집의 띠가 사라지고 「편집」을 누를 수 있다`, async () => {
    let released = false
    let getsAfter = 0
    const { user, queryClient } = open({
      handlers: [
        http.get(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          if (!released) return HttpResponse.json(KIM_HELD)
          getsAfter++
          return answer()
        }),
        http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          released = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await openForceDialog(user)
    lockedBySse(queryClient, atConfirm)
    await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
    await waitFor(() => expect(getsAfter).toBeGreaterThan(0))
    await waitFor(() => expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument())
    expect(screen.getByTestId('wiki-html-mode-edit')).toBeEnabled()
  })
}

test('쥔 사람의 id 를 모르면 「잠금 풀기」를 보이지 않는다 — id 없이 보내면 누구의 잠금이든 풀린다', async () => {
  open({ lock: () => ({ ...KIM_HELD, holderId: null }) })
  await screen.findByTestId('wiki-html-lock-banner')
  expect(screen.queryByTestId('wiki-html-force-unlock')).not.toBeInTheDocument()
})

test('풀기가 연결 오류로 실패하면 창이 열린 채 남는다', async () => {
  const { user } = open({
    lock: () => KIM_HELD,
    handlers: [http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => new HttpResponse(null, { status: 500 }))],
  })
  await openForceDialog(user)
  await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
  expect(await screen.findByText(/잠금을 풀지 못했습니다/)).toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-force-unlock-dialog')).toHaveTextContent('김민지 님의 편집이 끝나고')
  await waitFor(() => expect(screen.getByTestId('wiki-html-force-unlock-confirm')).toBeEnabled())
})

test('편집 → 취소하면 잠금을 풀고 고친 내용을 버린다(임시 저장본도 지운다) — 보기로 돌아와 원본 그대로를 그린다', async () => {
  const { user, lockCalls } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  const source = await toSource(user)
  await user.click(source)
  await user.paste('<p>버릴 수정</p>')
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await waitFor(() => expect(lockCalls).toEqual([{ method: 'POST' }, { method: 'DELETE', query: `?force=false&keepDraft=false&token=${TOKEN}` }]))
  const frame = await screen.findByTestId('wiki-html-frame')
  expect(frame.getAttribute('srcdoc')).not.toContain('버릴 수정')
})

test('남이 먼저 잠가 「편집」이 409(HTML_LOCKED)면 서버 문구를 알리고 편집하지 않는다', async () => {
  const { user } = open({
    handlers: [
      http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () =>
        HttpResponse.json(
          { status: 409, message: '김민지 님이 편집 중입니다 — 저장되거나 편집이 끝날 때까지 이 HTML 문서를 바꿀 수 없습니다', errors: { code: 'HTML_LOCKED', holderName: '김민지' } },
          { status: 409 },
        ),
      ),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  expect(await screen.findByText(/김민지 님이 편집 중입니다/)).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
})

test('다시 올리기가 남의 잠금(409 HTML_LOCKED)에 막히면 버전 충돌 안내가 아니라 서버 문구를 알린다', async () => {
  const { user } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () =>
        HttpResponse.json(
          { status: 409, message: '김민지 님이 편집 중입니다 — 저장되거나 편집이 끝날 때까지 이 HTML 문서를 바꿀 수 없습니다', errors: { code: 'HTML_LOCKED', holderName: '김민지' } },
          { status: 409 },
        ),
      ),
    ],
  })
  await screen.findByTestId('wiki-html-reupload')
  const input = screen.getByTestId<HTMLInputElement>('wiki-html-reupload-input')
  await user.upload(input, new File(['<p>새 파일</p>'], 'new.html', { type: 'text/html' }))
  expect(await screen.findByText(/김민지 님이 편집 중입니다/)).toBeInTheDocument()
  expect(screen.queryByText(/다른 사람이 먼저 저장했습니다/)).not.toBeInTheDocument()
})

test('남은 임시 저장본이 있으면 이어 고칠지 묻고, 그사이 다른 저장을 알린다 — 이어 고치기는 그 내용, 기준은 지금 version', async () => {
  const saves: { html: string; version: number }[] = []
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 5 }),
    draft: { html: '<p>고치던 내용</p>', baseVersion: 3, updatedAt: '2026-11-02T09:00:00Z', pageChangedSince: true },
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        const body = (await request.json()) as { html: string; version: number }
        saves.push(body)
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 6, html: body.html }))
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  const dialog = await screen.findByTestId('wiki-html-resume-dialog')
  expect(within(dialog).getByTestId('wiki-html-resume-changed')).toHaveTextContent('그사이 다른 사람이 이 문서를 저장했습니다')
  await user.click(within(dialog).getByTestId('wiki-html-resume-continue'))
  expect((await toSource(user)).value).toBe('<p>고치던 내용</p>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([{ html: '<p>고치던 내용</p>', version: 5, lockToken: TOKEN }]))
})

test('이어 고칠지 물을 때 「새로 시작」이면 지금 원본으로 고친다(그사이 저장이 없으면 그 알림도 없다)', async () => {
  const { user, lockCalls } = open({
    draft: MY_DRAFT,
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  const dialog = await screen.findByTestId('wiki-html-resume-dialog')
  expect(within(dialog).queryByTestId('wiki-html-resume-changed')).not.toBeInTheDocument()
  await user.click(within(dialog).getByTestId('wiki-html-resume-fresh'))
  expect((await toSource(user)).value).toContain('<h1>매출 차트</h1>')
  // 답했으니 잠금은 그대로 쥐고 있다(풀기 요청이 없다).
  expect(lockCalls).toEqual([{ method: 'POST' }])
})

test('편집 중 잠금이 남에게 넘어가면(소유자가 풀고 남이 시작) 편집을 끝내고 알린다 — 내용은 남기고 잠금만 푼다', async () => {
  let other = false
  const { user, lockCalls, queryClient } = open({
    lock: () => (other ? wikiHtmlLock({ locked: true, holderName: '김민지' }) : MY_LOCK),
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual')
  other = true
  // SSE(wiki.page.lock)가 잠금 상태를 다시 받게 한 것과 같다.
  await queryClient.invalidateQueries({ queryKey: wikiKeys.htmlLock(PAGE_ID) })
  expect(await screen.findByText(/김민지 님이 편집을 시작해 내 편집이 끝났습니다/)).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-visual')).not.toBeInTheDocument()
  expect(await screen.findByTestId('wiki-html-lock-banner')).toHaveTextContent('김민지 님이 편집 중입니다')
  await waitFor(() => expect(lockCalls).toContainEqual({ method: 'DELETE', query: `?force=false&keepDraft=true&token=${TOKEN}` }))
})

test('편집 중 입력이 있으면 신호로 고치던 소스를 임시 저장본에 남기고, 입력이 10분 없으면 편집을 끝낸다(내용은 남기고 잠금만 푼다)', async () => {
  // 앱 타이머(신호 간격·10분)만 앞당긴다 — shouldAdvanceTime 이라 MSW·화면 갱신은 실제 시간으로 흐른다.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const beats: { token?: string; html?: string; baseVersion?: number }[] = []
    const { user, lockCalls } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
          beats.push((await request.json()) as { token?: string; html?: string; baseVersion?: number })
          return HttpResponse.json(MY_LOCK)
        }),
      ],
    })
    await user.click(await screen.findByTestId('wiki-html-mode-edit'))
    const source = await toSource(user)
    await user.click(source)
    await user.paste('<p>고치는 중</p>')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HTML_EDIT_HEARTBEAT_MS)
    })
    await waitFor(() => expect(beats).toHaveLength(1))
    expect(beats[0]).toMatchObject({ token: TOKEN, baseVersion: 3 })
    expect(beats[0].html).toContain('<p>고치는 중</p>')
    // 고쳤다가 되돌려 마지막으로 남긴 소스와 같으면 소스 없이 시각만 미룬다.
    await user.paste('x')
    await user.keyboard('{Backspace}')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HTML_EDIT_HEARTBEAT_MS)
    })
    await waitFor(() => expect(beats).toHaveLength(2))
    expect(beats[1]).toEqual({ token: TOKEN })
    // 입력이 없는 동안은 신호를 보내지 않는다(서버의 10분 규칙이 흐르게).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HTML_EDIT_IDLE_MS - 2 * HTML_EDIT_HEARTBEAT_MS)
    })
    expect(beats).toHaveLength(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * HTML_EDIT_HEARTBEAT_MS)
    })
    // 끝내기 전에 권한이 남아 있는지 소스 없는 신호로 한 번 확인한다(WP-3469).
    await waitFor(() => expect(beats).toHaveLength(3))
    expect(beats[2]).toEqual({ token: TOKEN })
    expect(await screen.findByText(/입력이 10분 동안 없어 편집을 마쳤습니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
    await waitFor(() => expect(lockCalls).toEqual([{ method: 'POST' }, { method: 'DELETE', query: `?force=false&keepDraft=true&token=${TOKEN}` }]))
  } finally {
    vi.useRealTimers()
  }
})

test('신호 응답이 mine=false 인데 그 신호의 소스가 남지 않았으면 닫지 않는다(내 다른 창)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    // 같은 사람(id 1)이 다른 창에서 다시 「편집」 — 쥔 사람은 같고 시작 시각·세션이 다르다.
    const otherWindow = wikiHtmlLock({ locked: true, mine: false, holderId: 1, holderName: '나', acquiredAt: '2026-11-02T09:05:00Z' })
    let beats = 0
    const { user, lockCalls } = open({
      lock: () => (beats > 0 ? otherWindow : wikiHtmlLock()),
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          beats++
          return HttpResponse.json(otherWindow)
        }),
      ],
    })
    await editSource(user, '<p>옛 창</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    expect(await screen.findByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_TAKEN_BY_ME_TEXT)
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await advance(HTML_EDIT_IDLE_MS)
    expect(sourceValue()).toContain('<p>옛 창</p>')
    expect(screen.getByTestId('wiki-html-source')).not.toHaveAttribute('readonly')
    expect(screen.queryByText(/내 편집이 끝났습니다|편집을 마쳤습니다/)).not.toBeInTheDocument()
    expect(beats).toBe(1)
    expect(lockCalls).toEqual([{ method: 'POST' }])
  } finally {
    vi.useRealTimers()
  }
})

test('version 409 뒤 새 판을 받기 전에 「취소」하면, 다음 편집의 기준 version 은 저절로 옮겨지지 않는다', async () => {
  const saves: number[] = []
  // 409 직후의 조회는 아직 옛 판(3)이다.
  let version = 3
  const { user, queryClient } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version }),
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        saves.push(((await request.json()) as { version: number }).version)
        return HttpResponse.json({ status: 409, message: 'version 충돌' }, { status: 409 })
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await toSource(user)
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([3]))
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await user.click(screen.getByTestId('wiki-html-mode-edit'))
  await toSource(user)
  // 새로 시작한 편집 뒤에 남의 저장(4)을 화면이 받는다.
  version = 4
  await act(() => queryClient.invalidateQueries({ queryKey: wikiKeys.page(PAGE_ID) }))
  expect(queryClient.getQueryData<WikiPageDetail>(wikiKeys.page(PAGE_ID))?.version).toBe(4)
  await waitFor(() => expect(screen.getByTestId('wiki-html-source-save')).toBeEnabled())
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([3, 3]))
})

// ── 편집 중 권한 상실(WP-3469) ────────────────────────────────────────────

const ACCESS_LOST_TEXT = '편집 권한이 없어졌거나 문서를 찾을 수 없어 더 이상 저장되지 않습니다. 고치던 내용은 이 화면에 남아 있으니 떠나기 전에 복사해 두세요.'

const LOCK_RELEASED_TEXT =
  '편집 잠금이 풀려 마지막으로 고친 내용이 저장되지 않았습니다. 고치던 내용은 이 화면에 남아 있으니 저장하거나 떠나기 전에 복사해 두세요.'
const TAKEN_TAIL = '마지막으로 고친 내용이 저장되지 않았습니다. 고치던 내용은 이 화면에 남아 있으니 떠나기 전에 복사해 두세요.'
const LOCK_TAKEN_TEXT = `김민지 님이 편집을 시작해 ${TAKEN_TAIL}`
const LOCK_TAKEN_BY_ME_TEXT = `다른 창에서 편집을 시작해 ${TAKEN_TAIL}`

/** 서버가 권한 없음·문서 없음으로 거절하는 응답. */
const rejected = (status: number) => HttpResponse.json({ status, message: '접근할 수 없습니다' }, { status })

/** 앱 타이머를 ms 만큼 앞당긴다(가짜 타이머를 켠 테스트에서만). */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** 테스트가 풀어 줄 때까지 응답을 붙잡는 약속. */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** 지금 소스 칸의 값. */
function sourceValue() {
  return screen.getByTestId<HTMLTextAreaElement>('wiki-html-source').value
}

/** 잠금이 풀렸다는 알림(SSE)을 받는다. */
function unlockBySse(queryClient: QueryClient) {
  act(() => handleWikiEvent(queryClient, 'wiki.page.lock', { spaceId: 1, pageId: PAGE_ID, locked: false, holderId: null }))
}

/** 편집을 시작해 소스 칸에 html 을 붙여 넣는다. */
async function editSource(user: ScreenUser, html: string) {
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  const source = await toSource(user)
  await user.click(source)
  await user.paste(html)
  return source
}

test.each([403, 404])('편집 중 신호가 %i 로 거절되면 저장되지 않는다고 알리고 다시 보내지 않는다 — 고치던 내용은 남는다', async (status) => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let beats = 0
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          beats++
          return rejected(status)
        }),
      ],
    })
    const source = await editSource(user, '<p>첫 입력</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    const banner = await screen.findByTestId('wiki-html-access-lost')
    expect(within(banner).getByRole('alert')).toHaveTextContent(ACCESS_LOST_TEXT)
    await user.click(source)
    await user.paste('<p>둘째 입력</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await advance(HTML_EDIT_HEARTBEAT_MS)
    expect(beats).toBe(1)
    expect(sourceValue()).toContain('<p>첫 입력</p>')
    expect(sourceValue()).toContain('<p>둘째 입력</p>')
    // 10분이 지나도 편집을 끝내지 않는다 — 끝내면 남은 내용을 복사할 길이 없다.
    await advance(HTML_EDIT_IDLE_MS)
    expect(screen.getByTestId('wiki-html-source')).toBeInTheDocument()
    expect(screen.queryByText(/편집을 마쳤습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('편집 중 신호가 5xx·연결 끊김으로 실패하면 띠 없이 다음 간격에 다시 보낸다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const beats: { html?: string }[] = []
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
          beats.push((await request.json()) as { html?: string })
          if (beats.length === 1) return rejected(503)
          if (beats.length === 2) return HttpResponse.error()
          return HttpResponse.json(MY_LOCK)
        }),
      ],
    })
    await editSource(user, '<p>고친 내용</p>')
    for (const count of [1, 2, 3]) {
      await advance(HTML_EDIT_HEARTBEAT_MS)
      await waitFor(() => expect(beats).toHaveLength(count))
      // 실패 응답이 처리된 뒤에 다음 간격으로 넘어간다.
      await advance(1000)
    }
    for (const beat of beats) expect(beat.html).toContain('<p>고친 내용</p>')
    expect(screen.queryByTestId('wiki-html-access-lost')).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('권한을 잃은 뒤 잠금 알림이 와도 고치던 내용을 닫지 않는다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { user, queryClient } = open({
      handlers: [http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => rejected(403))],
    })
    await editSource(user, '<p>남길 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await screen.findByTestId('wiki-html-access-lost')
    unlockBySse(queryClient)
    await advance(1000)
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    expect(screen.getByTestId('wiki-html-access-lost')).toBeInTheDocument()
    expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('권한을 잃은 뒤 「취소」하면 잠금 풀기가 거절돼도 오류를 알리지 않는다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let releases = 0
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => rejected(403)),
        http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          releases++
          return rejected(403)
        }),
      ],
    })
    await editSource(user, '<p>버릴 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await screen.findByTestId('wiki-html-access-lost')
    await user.click(screen.getByTestId('wiki-html-source-cancel'))
    await waitFor(() => expect(releases).toBe(1))
    // 거절 응답이 처리될 시간을 둔 뒤 알림이 없음을 본다.
    await advance(1000)
    expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-access-lost')).not.toBeInTheDocument()
    expect(screen.queryByText(/접근할 수 없습니다|편집을 취소하지 못했습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('「저장」이 403 으로 거절되면 같은 띠를 띄우고 소스를 남긴다', async () => {
  const { user } = open({
    handlers: [http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () => rejected(403))],
  })
  await editSource(user, '<p>내 수정</p>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  expect(await screen.findByTestId('wiki-html-access-lost')).toHaveTextContent(ACCESS_LOST_TEXT)
  expect(sourceValue()).toContain('<p>내 수정</p>')
})

test('신호보다 잠금 풀림이 먼저 와도 마지막 신호가 거절되면 편집을 닫지 않고 알린다', async () => {
  const { user, queryClient } = open({
    handlers: [http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => rejected(403))],
  })
  await editSource(user, '<p>남길 내용</p>')
  unlockBySse(queryClient)
  expect(await screen.findByTestId('wiki-html-access-lost')).toBeInTheDocument()
  expect(sourceValue()).toContain('<p>남길 내용</p>')
  expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
})

test('입력 직후 10분 넘게 멈췄다 깨어나도(절전) 마지막 신호가 거절되면 편집을 닫지 않고 알린다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { user } = open({
      handlers: [http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => rejected(404))],
    })
    await editSource(user, '<p>남길 내용</p>')
    // 타이머는 돌지 않고 시각만 지난 상태 — 깨어난 첫 판정이 신호가 아니라 10분 종료다.
    vi.setSystemTime(Date.now() + HTML_EDIT_IDLE_MS)
    await advance(HTML_EDIT_HEARTBEAT_MS)
    expect(await screen.findByTestId('wiki-html-access-lost')).toBeInTheDocument()
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    expect(screen.queryByText(/편집을 마쳤습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('보내지 않은 입력이 있을 때 잠금이 풀리면 닫지 않고, 저장되지 않았다고 알린다', async () => {
  const beats: { html?: string }[] = []
  const { user, queryClient, lockCalls } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
        beats.push((await request.json()) as { html?: string })
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  const source = await editSource(user, '<p>남길 내용</p>')
  unlockBySse(queryClient)
  const banner = await screen.findByTestId('wiki-html-lock-lost')
  expect(within(banner).getByRole('alert')).toHaveTextContent(LOCK_RELEASED_TEXT)
  expect(sourceValue()).toContain('<p>남길 내용</p>')
  expect(source).not.toHaveAttribute('readonly')
  expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
  expect(screen.queryByText(/이어서 고칠 수 있어요/)).not.toBeInTheDocument()
  expect(beats).toHaveLength(1)
  expect(beats[0].html).toContain('<p>남길 내용</p>')
  expect(lockCalls).toEqual([{ method: 'POST' }])
})

test('신호를 보낸 사이에 더 입력했고 응답이 mine=false 면, 다시 보내지 않고 닫지도 않는다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let beats = 0
    const { promise: held, resolve: answer } = deferred()
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          beats++
          await held
          return HttpResponse.json(wikiHtmlLock())
        }),
      ],
    })
    const source = await editSource(user, '<p>첫 입력</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await user.click(source)
    await user.paste('<p>둘째 입력</p>')
    answer()
    expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
    expect(sourceValue()).toContain('<p>둘째 입력</p>')
    expect(beats).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

test('「저장」을 받는 중에 온 mine=false 응답으로는 띠를 띄우지 않고, 저장이 실패하면 그때 알린다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { promise: beatHeld, resolve: answerBeat } = deferred()
    const { promise: saveHeld, resolve: answerSave } = deferred()
    let beats = 0
    let saves = 0
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          beats++
          await beatHeld
          return HttpResponse.json(wikiHtmlLock())
        }),
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async () => {
          saves++
          await saveHeld
          return rejected(503)
        }),
      ],
    })
    await editSource(user, '<p>남길 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await waitFor(() => expect(saves).toBe(1))
    answerBeat()
    await advance(1000)
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    answerSave()
    expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
    expect(sourceValue()).toContain('<p>남길 내용</p>')
  } finally {
    vi.useRealTimers()
  }
})

test('남은 입력이 없어도 「저장」을 받는 중에 온 mine=false 응답으로 편집을 끝내지 않는다(내 저장이 푼 잠금)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { promise: beatHeld, resolve: answerBeat } = deferred()
    const { promise: saveHeld, resolve: answerSave } = deferred()
    let beats = 0
    let saves = 0
    const { user } = open({
      draft: MY_DRAFT,
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          beats++
          await beatHeld
          return HttpResponse.json(wikiHtmlLock())
        }),
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async () => {
          saves++
          await saveHeld
          return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4, html: '<p>고치던 내용</p>' }))
        }),
      ],
    })
    await user.click(await screen.findByTestId('wiki-html-mode-edit'))
    await user.click(await screen.findByTestId('wiki-html-resume-continue'))
    await toSource(user)
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await waitFor(() => expect(saves).toBe(1))
    answerBeat()
    await advance(1000)
    expect(screen.getByTestId('wiki-html-source')).toBeInTheDocument()
    answerSave()
    await waitFor(() => expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument())
    expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('마지막 입력까지 남긴 뒤 다른 창이 넘겨받으면 편집을 끝내고 알린다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const otherWindow = wikiHtmlLock({ locked: true, mine: false, holderId: 1, holderName: '나', acquiredAt: '2026-11-02T09:05:00Z' })
    let beats = 0
    const { user, queryClient } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          beats++
          return HttpResponse.json(beats === 1 ? MY_LOCK : otherWindow)
        }),
      ],
    })
    await editSource(user, '<p>남긴 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await advance(1000)
    act(() => handleWikiEvent(queryClient, 'wiki.page.lock', { spaceId: 1, pageId: PAGE_ID, ...otherWindow }))
    expect(await screen.findByText(/다른 창에서 편집을 시작해 내 편집이 끝났습니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('이어 고치기로 열고 고치지 않은 채 잠금이 풀리면 지금처럼 끝낸다', async () => {
  // 이어 고치기 직후 신호(WP-3501)는 내 잠금으로 답하고, 그 뒤에 잠금이 풀린다.
  const { beats, handler } = recordBeats((n) => HttpResponse.json(n === 0 ? MY_LOCK : wikiHtmlLock()))
  const { user, queryClient } = open({
    draft: MY_DRAFT,
    handlers: [handler],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await user.click(await screen.findByTestId('wiki-html-resume-continue'))
  await toSource(user)
  await waitFor(() => expect(beats).toHaveLength(1))
  unlockBySse(queryClient)
  expect(await screen.findByText(/편집 잠금이 풀려 내 편집이 끝났습니다/)).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
})

test('절전 뒤 10분 판정의 마지막 신호가 mine=false 면 닫지 않는다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { user } = open({
      handlers: [releasedBeat()],
    })
    await editSource(user, '<p>남길 내용</p>')
    vi.setSystemTime(Date.now() + HTML_EDIT_IDLE_MS)
    await advance(HTML_EDIT_HEARTBEAT_MS)
    expect(await screen.findByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_RELEASED_TEXT)
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    expect(screen.queryByText(/편집을 마쳤습니다|내 편집이 끝났습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

/** 잠금이 풀려 저장되지 않은 상태를 만든다 — 신호가 mine=false 를 받는다. htmlSave 는 「저장」(PUT html)의 응답. */
async function loseLockWithInput(
  htmlSave: (info: { request: Request }) => Response | Promise<Response>,
  detail?: () => WikiPageDetail,
  role?: WikiRole,
) {
  const view = open({
    role,
    detail,
    handlers: [
      releasedBeat(),
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, htmlSave),
    ],
  })
  const source = await editSource(view.user, '<p>내 수정</p>')
  unlockBySse(view.queryClient)
  await screen.findByTestId('wiki-html-lock-lost')
  return { ...view, source }
}

test('저장되지 않은 띠에서 「소스 복사」·「저장」을 할 수 있다', async () => {
  const saved: string[] = []
  const { user, source } = await loseLockWithInput(async ({ request }) => {
    saved.push(((await request.json()) as { html: string }).html)
    return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4 }))
  })
  await user.click(screen.getByTestId('wiki-html-lock-lost-copy'))
  expect(await screen.findByText('고치던 소스를 복사했습니다')).toBeInTheDocument()
  expect(await navigator.clipboard.readText()).toBe(source.value)
  expect(source.value).toContain('<p>내 수정</p>')
  const shown = source.value
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument())
  expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
  // 「저장」은 화면에 남아 있던 소스를 그대로 보낸다.
  expect(saved).toEqual([shown])
})

/** 다른 사람(김민지)이 쥔 잠금 — 편집 시작 알림(lockedBySse)에도 이것을 쓴다. */
const KIM_LOCK = wikiHtmlLock({ locked: true, holderId: 2, holderName: '김민지', acquiredAt: '2026-11-02T09:05:00Z' })

test('저장되지 않은 띠가 뜬 뒤 남이 편집을 시작하면 문구가 바뀌고 내용은 남는다', async () => {
  const { queryClient } = await loseLockWithInput(() => rejected(403))
  lockedBySse(queryClient, KIM_LOCK)
  await waitFor(() => expect(screen.getByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_TAKEN_TEXT))
  expect(sourceValue()).toContain('<p>내 수정</p>')
  // 편집이 열려 있는데 「보기만 할 수 있습니다」를 함께 띄우지 않는다.
  expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument()
})

test('저장되지 않은 띠에서 「취소」하면 편집이 닫히고, 남이 쥐고 있으면 남의 편집 중 띠가 다시 보인다', async () => {
  const { user, queryClient } = await loseLockWithInput(() => rejected(403))
  lockedBySse(queryClient, KIM_LOCK)
  await waitFor(() => expect(screen.getByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_TAKEN_TEXT))
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-lock-banner')).toHaveTextContent('김민지')
})

test('남의 잠금(409 HTML_LOCKED)에 막힌 「저장」은 기준 version 을 옮기지 않는다', async () => {
  const saves: number[] = []
  let version = 3
  const { user, queryClient } = await loseLockWithInput(
    async ({ request }) => {
      saves.push(((await request.json()) as { version: number }).version)
      return HttpResponse.json(
        { status: 409, message: '김민지 님이 편집 중입니다', errors: { code: 'HTML_LOCKED', holderName: '김민지' } },
        { status: 409 },
      )
    },
    () => wikiHtmlPageDetail({ id: PAGE_ID, version }),
  )
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([3]))
  // 남이 저장한 판(4)을 화면이 다시 받는다.
  version = 4
  await act(() => queryClient.invalidateQueries({ queryKey: wikiKeys.page(PAGE_ID) }))
  expect(queryClient.getQueryData<WikiPageDetail>(wikiKeys.page(PAGE_ID))?.version).toBe(4)
  await waitFor(() => expect(screen.getByTestId('wiki-html-source-save')).toBeEnabled())
  await user.click(screen.getByTestId('wiki-html-source-save'))
  // 기준이 3 그대로라 서버가 남의 저장을 덮지 않게 막을 수 있다.
  await waitFor(() => expect(saves).toEqual([3, 3]))
})

test('저장되지 않은 띠에서 스페이스 소유자는 쥔 사람을 보고 「잠금 풀기」를 할 수 있다 — 풀면 저장할 수 있다고 바뀌고 입력은 남는다', async () => {
  const { user, queryClient, lockCalls } = await loseLockWithInput(() => rejected(403))
  expect(screen.queryByTestId('wiki-html-force-unlock')).not.toBeInTheDocument()
  lockedBySse(queryClient, KIM_LOCK)
  const banner = screen.getByTestId('wiki-html-lock-lost')
  await waitFor(() => expect(banner).toHaveTextContent(LOCK_TAKEN_TEXT))
  await user.click(within(banner).getByTestId('wiki-html-force-unlock'))
  expect(await screen.findByTestId('wiki-html-force-unlock-dialog')).toHaveTextContent('김민지 님의 편집이 끝나고')
  await user.click(screen.getByTestId('wiki-html-force-unlock-confirm'))
  await waitFor(() => expect(screen.getByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_RELEASED_TEXT))
  expect(screen.queryByTestId('wiki-html-force-unlock')).not.toBeInTheDocument()
  expect(sourceValue()).toContain('<p>내 수정</p>')
  expect(lockCalls.at(-1)).toEqual({ method: 'DELETE', query: '?force=true&keepDraft=false&holderId=2' })
})

test('저장되지 않은 띠에서 소유자가 아니면 쥔 사람만 보이고 「잠금 풀기」는 없다', async () => {
  const { queryClient } = await loseLockWithInput(() => rejected(403), undefined, 'EDITOR')
  lockedBySse(queryClient, KIM_LOCK)
  await waitFor(() => expect(screen.getByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_TAKEN_TEXT))
  expect(screen.queryByTestId('wiki-html-force-unlock')).not.toBeInTheDocument()
})

/** 보이는 화면으로 편집을 연다. */
async function openVisual(user: ScreenUser) {
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
}

/** iframe 이 「flush」를 받아야 돌려주는 입력을 둔다(아직 부모에 닿지 않은 글자) — html 이 null 이면 남은 입력 없이 답한다. */
function holdInFrame(html: string | null) {
  const v = visualFrame()
  onFlush = (reply) => reply(html == null ? [] : [{ ref: `s:${v.index('h1')}`, html }])
}

test('보이는 화면에서 첫 글자를 친 직후 잠금이 풀리면 iframe 에 남은 입력을 받아 닫지 않는다', async () => {
  const beats: { html?: string }[] = []
  const { user, queryClient } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
        beats.push((await request.json()) as { html?: string })
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  await openVisual(user)
  holdInFrame('방금 친 글자')
  unlockBySse(queryClient)
  expect(await screen.findByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_RELEASED_TEXT)
  expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
  expect(beats).toHaveLength(1)
  expect(beats[0].html).toContain('<h1>방금 친 글자</h1>')
  expect((await toSource(user)).value).toContain('<h1>방금 친 글자</h1>')
})

test('보이는 화면에서 신호로 남긴 뒤 더 친 글자가 iframe 에만 있을 때 잠금이 풀리면 닫지 않는다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let beats = 0
    const { user, queryClient } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          beats++
          return HttpResponse.json(beats === 1 ? MY_LOCK : wikiHtmlLock())
        }),
      ],
    })
    await openVisual(user)
    editHeading('남긴 글자')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await advance(1000)
    holdInFrame('남긴 글자와 나중 글자')
    unlockBySse(queryClient)
    expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
    expect((await toSource(user)).value).toContain('<h1>남긴 글자와 나중 글자</h1>')
  } finally {
    vi.useRealTimers()
  }
})

test('보이는 화면에서 고친 것이 없으면 남은 입력을 물은 뒤 신호 없이 편집을 끝낸다', async () => {
  let beats = 0
  const { user, queryClient } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
        beats++
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  await openVisual(user)
  holdInFrame(null)
  unlockBySse(queryClient)
  expect(await screen.findByText(/편집 잠금이 풀려 내 편집이 끝났습니다/)).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-visual')).not.toBeInTheDocument()
  expect(beats).toBe(0)
})

test('마지막 신호의 늦은 「풀림」 응답이 그 뒤에 온 남의 잠금 알림을 덮지 않는다', async () => {
  const { promise: held, resolve: answer } = deferred()
  let beats = 0
  let taken = false
  const { user, queryClient } = open({
    lock: () => (taken ? KIM_LOCK : wikiHtmlLock()),
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
        beats++
        await held
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  await editSource(user, '<p>남길 내용</p>')
  unlockBySse(queryClient)
  await waitFor(() => expect(beats).toBe(1))
  taken = true
  lockedBySse(queryClient, KIM_LOCK)
  answer()
  const banner = await screen.findByTestId('wiki-html-lock-lost')
  expect(banner).toHaveTextContent(LOCK_TAKEN_TEXT)
})

test('간격 신호의 「풀림」 응답 뒤에는 잠금 상태를 다시 받아, 그사이 시작한 남의 편집을 알린다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let beats = 0
    const { user } = open({
      lock: () => (beats > 0 ? KIM_LOCK : wikiHtmlLock()),
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          beats++
          return HttpResponse.json(wikiHtmlLock())
        }),
      ],
    })
    await editSource(user, '<p>남길 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(screen.getByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_TAKEN_TEXT))
  } finally {
    vi.useRealTimers()
  }
})

test('잠금 상태를 다시 받는 사이 온 남의 잠금 알림을, 먼저 읽힌 늦은 조회 응답이 덮지 않는다', async () => {
  const { promise: held, resolve: answer } = deferred()
  let gets = 0
  let answered = 0
  const { user, queryClient } = open({
    handlers: [
      releasedBeat(),
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
        gets++
        if (gets > 1) await held
        answered++
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  await editSource(user, '<p>남길 내용</p>')
  unlockBySse(queryClient)
  await screen.findByTestId('wiki-html-lock-lost')
  await waitFor(() => expect(gets).toBe(2))
  lockedBySse(queryClient, KIM_LOCK)
  answer()
  await waitFor(() => expect(answered).toBe(2))
  // 늦은 응답이 처리될 시간을 둔 뒤에도 알림의 잠금이 남는다.
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(screen.getByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_TAKEN_TEXT)
})

test('10분 무입력으로 끝내려는 때 iframe 에 막 친 글자가 있으면 끝내지 않고 이어 고친다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { user } = open()
    await openVisual(user)
    editHeading('먼저 친 글자')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await advance(HTML_EDIT_IDLE_MS - 2 * HTML_EDIT_HEARTBEAT_MS)
    holdInFrame('먼저 친 글자와 막 친 글자')
    await advance(2 * HTML_EDIT_HEARTBEAT_MS)
    expect(screen.queryByText(/편집을 마쳤습니다/)).not.toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-visual')).toBeInTheDocument()
    expect((await toSource(user)).value).toContain('<h1>먼저 친 글자와 막 친 글자</h1>')
  } finally {
    vi.useRealTimers()
  }
})

test.each([
  ['성공', () => HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4 }))],
  ['version 충돌', () => HttpResponse.json({ status: 409, message: 'version 충돌' }, { status: 409 })],
  ['권한 없음', () => rejected(403)],
])('「저장」을 기다리다 「취소」하고 다시 「편집」하면 앞 저장의 늦은 응답(%s)이 새 편집을 건드리지 않는다', async (_, respond) => {
  const { promise: held, resolve: answer } = deferred()
  const saves: { version: number; lockToken: string }[] = []
  let version = 3
  let starts = 0
  const { user, queryClient } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version }),
    handlers: [
      // 「편집」마다 다른 표지를 준다(서버와 같다).
      http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => HttpResponse.json({ token: `tok-${++starts}`, lock: MY_LOCK, draft: null })),
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        saves.push((await request.json()) as { version: number; lockToken: string })
        if (saves.length > 1) return rejected(503)
        await held
        return respond()
      }),
    ],
  })
  await editSource(user, '<p>앞 편집</p>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toHaveLength(1))
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await editSource(user, '<p>새 편집</p>')
  answer()
  // 앞 저장의 응답이 처리되면 「저장」이 다시 열린다.
  await waitFor(() => expect(screen.getByTestId('wiki-html-source-save')).toBeEnabled())
  expect(sourceValue()).toContain('<p>새 편집</p>')
  expect(screen.queryByTestId('wiki-html-access-lost')).not.toBeInTheDocument()
  // 앞 저장의 충돌로 표시됐으면 새 판을 받을 때 기준이 알림 없이 옮겨진다.
  version = 5
  await act(() => queryClient.invalidateQueries({ queryKey: wikiKeys.page(PAGE_ID) }))
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toHaveLength(2))
  expect(saves.map((s) => [s.version, s.lockToken])).toEqual([[3, 'tok-1'], [3, 'tok-2']])
})

test('저장되지 않은 띠에서 「저장」이 403 이면 권한 상실 띠로 바뀐다', async () => {
  const { user } = await loseLockWithInput(() => rejected(403))
  await user.click(screen.getByTestId('wiki-html-source-save'))
  expect(await screen.findByTestId('wiki-html-access-lost')).toHaveTextContent(ACCESS_LOST_TEXT)
  expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
  expect(sourceValue()).toContain('<p>내 수정</p>')
})

test('신호의 응답을 기다리는 사이 잠금이 풀려도, 그 신호가 거절되면 편집을 닫지 않고 알린다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let beats = 0
    const { promise: held, resolve: answer } = deferred()
    const { user, queryClient } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          beats++
          await held
          return rejected(403)
        }),
      ],
    })
    await editSource(user, '<p>남길 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    unlockBySse(queryClient)
    answer()
    expect(await screen.findByTestId('wiki-html-access-lost')).toBeInTheDocument()
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    expect(beats).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

test('마지막 신호를 기다리는 사이 누른 「저장」이 끝나기 전에는 편집을 닫지 않는다 — 저장이 거절되면 소스가 남는다', async () => {
  const { promise: saveHeld, resolve: answerSave } = deferred()
  const { promise: beatHeld, resolve: answerBeat } = deferred()
  let beatAnswered = false
  let saves = 0
  const { user, queryClient } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
        await beatHeld
        beatAnswered = true
        return HttpResponse.json(wikiHtmlLock())
      }),
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async () => {
        saves++
        await saveHeld
        return rejected(403)
      }),
    ],
  })
  await editSource(user, '<p>남길 내용</p>')
  unlockBySse(queryClient)
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toBe(1))
  answerBeat()
  await waitFor(() => expect(beatAnswered).toBe(true))
  answerSave()
  expect(await screen.findByTestId('wiki-html-access-lost')).toBeInTheDocument()
  expect(sourceValue()).toContain('<p>남길 내용</p>')
  expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
})

test('편집을 끝내기 전 마지막 신호를 기다리는 동안은 소스 칸·보이는 화면의 입력을 막는다', async () => {
  const { promise: held, resolve: answer } = deferred()
  const { user, queryClient } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
        await held
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  const source = await editSource(user, '<p>남길 내용</p>')
  expect(source).not.toHaveAttribute('readonly')
  unlockBySse(queryClient)
  await waitFor(() => expect(source).toHaveAttribute('readonly'))
  // 보이는 화면으로 옮겨도 막혀 있다.
  await user.click(screen.getByTestId('wiki-html-mode-edit'))
  expect(await screen.findByTestId('wiki-html-visual-guard')).toHaveAttribute('inert')
  answer()
  // 보낸 소스가 남지 않았으니 닫지 않고 알리며, 막았던 입력을 푼다(WP-3476).
  expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-visual-guard')).not.toHaveAttribute('inert')
})

test('마지막 입력까지 보낸 뒤 권한을 잃었으면, 10분 무입력으로 끝내기 전에 확인해 닫지 않고 알린다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const beats: { html?: string }[] = []
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
          beats.push((await request.json()) as { html?: string })
          return beats.length === 1 ? HttpResponse.json(MY_LOCK) : rejected(403)
        }),
      ],
    })
    await editSource(user, '<p>보낸 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toHaveLength(1))
    await advance(HTML_EDIT_IDLE_MS)
    expect(await screen.findByTestId('wiki-html-access-lost')).toBeInTheDocument()
    expect(sourceValue()).toContain('<p>보낸 내용</p>')
    expect(screen.getByTestId('wiki-html-source')).not.toHaveAttribute('readonly')
    // 확인 신호는 소스 없이 한 번이다.
    expect(beats).toHaveLength(2)
    expect(beats[1]).not.toHaveProperty('html')
    expect(screen.queryByText(/편집을 마쳤습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('고친 것이 없으면 끝내기 전에 권한을 확인하지 않고 바로 끝낸다', async () => {
  let beats = 0
  const { user, queryClient } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
        beats++
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await toSource(user)
  unlockBySse(queryClient)
  expect(await screen.findByText(/편집 잠금이 풀려 내 편집이 끝났습니다/)).toBeInTheDocument()
  expect(beats).toBe(0)
})

test.each([
  ['연결 끊김', () => HttpResponse.error()],
  ['5xx', () => rejected(503)],
])('편집을 끝내는 마지막 신호가 %s 로 실패하면 닫지 않고, 다음 간격에 다시 보내 남지 않으면 알린다', async (_, fail) => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const beats: { html?: string }[] = []
    const { user, queryClient } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
          beats.push((await request.json()) as { html?: string })
          return beats.length === 1 ? fail() : HttpResponse.json(wikiHtmlLock())
        }),
      ],
    })
    await editSource(user, '<p>남길 내용</p>')
    unlockBySse(queryClient)
    await waitFor(() => expect(beats).toHaveLength(1))
    await advance(1000)
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    // 잠금을 잃어 서버가 더 받아 주지 않으니 입력은 계속 막고, 닫지 않은 까닭을 알린다.
    expect(screen.getByTestId('wiki-html-source')).toHaveAttribute('readonly')
    expect(await screen.findByText(/서버에 남기지 못해 편집을 끝내지 않았습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
    await advance(HTML_EDIT_HEARTBEAT_MS)
    expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-source')).not.toHaveAttribute('readonly')
    expect(beats).toHaveLength(2)
    expect(beats[1].html).toContain('<p>남길 내용</p>')
  } finally {
    vi.useRealTimers()
  }
})

test('10분 무입력으로 끝낼 때 마지막 신호의 응답이 너무 늦으면 기다리기를 멈추고 이어 고치게 한다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { promise: held, resolve: answer } = deferred()
    let beats = 0
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          beats++
          if (beats > 1) await held
          return HttpResponse.json(MY_LOCK)
        }),
      ],
    })
    const source = await editSource(user, '<p>남길 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await advance(HTML_EDIT_IDLE_MS)
    await waitFor(() => expect(source).toHaveAttribute('readonly'))
    await advance(HTML_EDIT_END_WAIT_MS)
    // 잠금은 아직 이 세션 것이라 다시 고칠 수 있다.
    expect(source).not.toHaveAttribute('readonly')
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    expect(screen.queryByText(/편집을 마쳤습니다/)).not.toBeInTheDocument()
    answer()
  } finally {
    vi.useRealTimers()
  }
})

test('10분 무입력으로 끝내려던 사이 잠금을 잃었으면 무입력이 아니라 잠금이 풀렸다고 알린다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let beats = 0
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
          beats++
          return HttpResponse.json(beats === 1 ? MY_LOCK : wikiHtmlLock())
        }),
      ],
    })
    await editSource(user, '<p>남긴 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await advance(HTML_EDIT_IDLE_MS)
    expect(await screen.findByText(/편집 잠금이 풀려 내 편집이 끝났습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/입력이 10분 동안 없어/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('권한을 잃은 뒤 「취소」의 잠금 풀기가 5xx 로 실패하면 알린다', async () => {
  const { user } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () => rejected(403)),
      http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => HttpResponse.json({ status: 503, message: '잠시 뒤 다시 시도해 주세요' }, { status: 503 })),
    ],
  })
  await editSource(user, '<p>버릴 내용</p>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await screen.findByTestId('wiki-html-access-lost')
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  expect(await screen.findByText('잠시 뒤 다시 시도해 주세요')).toBeInTheDocument()
})

test('권한을 잃은 띠의 「소스 복사」는 고치던 소스를 복사한다', async () => {
  const { user } = open({
    handlers: [http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () => rejected(403))],
  })
  const source = await editSource(user, '<p>내 수정</p>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await user.click(await screen.findByTestId('wiki-html-access-lost-copy'))
  expect(await screen.findByText('고치던 소스를 복사했습니다')).toBeInTheDocument()
  expect(await navigator.clipboard.readText()).toBe(source.value)
  expect(source.value).toContain('<p>내 수정</p>')
})

test('보이는 화면에서 고치다 권한을 잃어도 「소스 복사」는 iframe 에 남은 입력까지 담는다', async () => {
  const { user } = open({
    handlers: [http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () => rejected(403))],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  const copy = await screen.findByTestId('wiki-html-access-lost-copy')
  // 입력이 쉬기 전이라 아직 부모에 알리지 않은 글자 — 「flush」를 받아야 iframe 이 돌려준다.
  holdInFrame('남은 입력')
  await user.click(copy)
  expect(await screen.findByText('고치던 소스를 복사했습니다')).toBeInTheDocument()
  const copied = await navigator.clipboard.readText()
  expect(copied).toContain('<h1>남은 입력</h1>')
  expect(copied).not.toContain('data-wp-src')
})

test('신호를 보낸 사이 「저장」이 먼저 거절되면, 뒤늦게 온 「내 잠금이 아님」 응답으로 편집을 끝내지 않는다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let beats = 0
    let answered = false
    const { promise: held, resolve: answer } = deferred()
    const { user } = open({
      handlers: [
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          beats++
          await held
          answered = true
          return HttpResponse.json(wikiHtmlLock({ locked: true, holderName: '김민지' }))
        }),
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () => rejected(403)),
      ],
    })
    await editSource(user, '<p>남길 내용</p>')
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await waitFor(() => expect(beats).toBe(1))
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await screen.findByTestId('wiki-html-access-lost')
    answer()
    await waitFor(() => expect(answered).toBe(true))
    // 응답이 처리될 시간을 둔 뒤 편집이 그대로인지 본다.
    await advance(1000)
    expect(sourceValue()).toContain('<p>남길 내용</p>')
    expect(screen.getByTestId('wiki-html-access-lost')).toBeInTheDocument()
    expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

test('잠금 이벤트(SSE)가 같은 사람의 새 세션을 알리면(시작 시각이 다름) 다시 받지 않고 편집을 끝낸다', async () => {
  const { user, queryClient } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual')
  act(() => {
    handleWikiEvent(queryClient, 'wiki.page.lock', {
      spaceId: 1,
      pageId: PAGE_ID,
      locked: true,
      holderId: 1,
      holderName: '나',
      acquiredAt: '2026-11-02T09:05:00Z',
      expiresAt: '2026-11-02T09:15:00Z',
    })
  })
  expect(await screen.findByText(/다른 창에서 편집을 시작해 내 편집이 끝났습니다/)).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-visual')).not.toBeInTheDocument()
})

test('잠금 이벤트(SSE)는 다시 받지 않고 띠를 바꾼다 — 남이 잡으면 띠, 풀리면 사라진다(소유자면 잠금 풀기도 보인다)', async () => {
  let gets = 0
  const { queryClient } = open({
    handlers: [
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => {
        gets++
        return HttpResponse.json(wikiHtmlLock())
      }),
    ],
  })
  await screen.findByTestId('wiki-html-mode-edit')
  await waitFor(() => expect(gets).toBe(1))
  act(() => {
    handleWikiEvent(queryClient, 'wiki.page.lock', {
      spaceId: 1,
      pageId: PAGE_ID,
      locked: true,
      holderId: 2,
      holderName: '김민지',
      acquiredAt: '2026-11-02T09:00:00Z',
      expiresAt: '2026-11-02T09:10:00Z',
    })
  })
  expect(await screen.findByTestId('wiki-html-lock-banner')).toHaveTextContent('김민지 님이 편집 중입니다')
  expect(screen.getByTestId('wiki-html-force-unlock')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-mode-edit')).toBeDisabled()
  act(() => {
    handleWikiEvent(queryClient, 'wiki.page.lock', { spaceId: 1, pageId: PAGE_ID, locked: false, holderId: null })
  })
  await waitFor(() => expect(screen.queryByTestId('wiki-html-lock-banner')).not.toBeInTheDocument())
  expect(gets).toBe(1)
})

test('남이 편집 중이면 버전 기록의 「되돌리기」가 막히고 이유를 알린다(서버도 막는다)', async () => {
  const list: WikiRevisionList = {
    current: { version: 3, editedAt: '2026-01-02T00:00:00Z', editors: [] },
    items: [{ version: 2, title: 'x', editedAt: '2026-01-01T09:00:00Z', createdAt: '2026-01-01T09:00:00Z', reason: null, editors: [], aiActor: null }],
  }
  const { user } = open({
    lock: () => wikiHtmlLock({ locked: true, holderName: '김민지' }),
    handlers: [
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions`, () => HttpResponse.json(list)),
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions/2`, () => HttpResponse.json({ ...list.items[0], body: '', html: '<p>옛</p>' })),
    ],
  })
  await screen.findByTestId('wiki-html-lock-banner')
  await user.click(screen.getByTestId('wiki-html-history'))
  await user.click(await screen.findByTestId('wiki-html-revision-2'))
  await screen.findByTestId('wiki-html-revision-frame')
  expect(screen.getByTestId('wiki-html-revision-restore')).toBeDisabled()
  expect(screen.getByTestId('wiki-html-revision-restore-wrap')).toHaveAttribute('title', expect.stringContaining('김민지 님이 편집 중입니다'))
})

test('고친 내용이 있는 동안만 「저장 안 한 입력」으로 등록된다(탭 닫기 경고·자동 새로고침 막기)', async () => {
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  const source = await toSource(user)
  expect(hasUnsavedInput()).toBe(false)
  await user.click(source)
  await user.paste('<p>고침</p>')
  await waitFor(() => expect(hasUnsavedInput()).toBe(true))
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await waitFor(() => expect(hasUnsavedInput()).toBe(false))
})

// ── 보이는 화면 편집(WP-1309) ─────────────────────────────────────────────

/**
 * 보이는 화면 편집 iframe — 문서(srcdoc)에서 글자 고치기 토큰과 요소 번호를 읽고, iframe 이 보낼 메시지를 흉내 낸다(jsdom 은 iframe 스크립트를 돌리지 않는다).
 * 실제 클릭·서식 도구·붙여넣기는 E2E(wiki-html-document.spec.ts, @input)가 본다.
 */
function visualFrame() {
  const frame = screen.getByTestId<HTMLIFrameElement>('wiki-html-visual-frame')
  const srcdoc = frame.getAttribute('srcdoc') ?? ''
  const token = /<script data-wp-html-edit[^>]*>[\s\S]*?var TOKEN="([^"]+)"/.exec(srcdoc)![1]
  const doc = new DOMParser().parseFromString(srcdoc, 'text/html')
  const index = (selector: string) => doc.querySelector(selector)!.getAttribute('data-wp-src')!
  const send = (data: Record<string, unknown>) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'wp-html-edit', token, ...data } }))
    })
  return { frame, srcdoc, token, index, send }
}

/** 지금 iframe 의 고르기 스크립트가 보낸 것처럼 알린다. */
const sendPicker = (data: Record<string, unknown>) => sendPickerMessage(visualFrame().frame, data)

/** 고르기가 원본의 제목을 골랐을 때 알리는 항목. */
const PICKED_HEADING = {
  path: 'body:nth-of-type(1) > h1:nth-of-type(1)',
  tag: 'h1',
  kind: '제목',
  text: '매출 차트',
  html: '<h1>매출 차트</h1>',
  rect: { x: 0, y: 0, width: 10, height: 10 },
}

/** 셸이 바뀔 때처럼 편집 iframe 을 옮긴다. */
const moveFrame = () => moveIframe(visualFrame().frame)

/** 「저장」 요청의 html 을 모으는 핸들러(WP-3478 폭 변경 테스트). */
function captureSaves() {
  const saves: string[] = []
  const handler = http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
    const body = (await request.json()) as { html: string }
    saves.push(body.html)
    return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4, html: body.html }))
  })
  return { saves, handler }
}

/** 지금 iframe 의 제목을 고친 것으로 알린다. */
function editHeading(html: string) {
  const v = visualFrame()
  v.send({ event: 'edits', items: [{ ref: `s:${v.index('h1')}`, html }] })
}

test('폭이 바뀌어 iframe 이 새 창으로 다시 떠도 고친 글자가 화면에 남고, 그 뒤 고친 것까지 저장된다(WP-3478)', async () => {
  const { saves, handler } = captureSaves()
  const { user } = open({ handlers: [handler] })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  editHeading('매출 차트 (1)')
  moveFrame()
  visualFrame().send({ event: 'ready' })
  expect(visualFrame().srcdoc).toContain('매출 차트 (1)</h1>')
  editHeading('매출 차트 (1) (2)')
  // 되풀이해도 매번 그때까지 고친 것이 남는다.
  moveFrame()
  visualFrame().send({ event: 'ready' })
  expect(visualFrame().srcdoc).toContain('매출 차트 (1) (2)</h1>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(saves[0]).toContain('<h1>매출 차트 (1) (2)</h1>')
  expect(saves[0]).not.toContain('data-wp-')
})

test('고치기 전에 폭이 바뀌어도 그 뒤 처음 고친 글자가 저장되고 AI 칸의 지시가 남는다(WP-3478)', async () => {
  const { saves, handler } = captureSaves()
  const { user } = open({ handlers: [handler] })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  await user.click(screen.getByTestId('wiki-html-visual-ai'))
  await user.click(screen.getByTestId('wiki-html-embed-ai-input'))
  await user.paste('쓰던 지시')
  moveFrame()
  visualFrame().send({ event: 'ready' })
  expect(screen.getByTestId('wiki-html-embed-ai-input')).toHaveValue('쓰던 지시')
  editHeading('처음 고침')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(saves[0]).toContain('<h1>처음 고침</h1>')
})

test('AI로 고칠 곳으로 고른 요소는 폭이 바뀌어 iframe 이 다시 떠도 남고, 새 iframe 에서 다시 고른다(WP-3478)', async () => {
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  sendPicker({ event: 'state', enabled: true, items: [PICKED_HEADING] })
  expect(await screen.findByTestId('wiki-html-embed-chip')).toHaveTextContent('제목 · 매출 차트')
  moveFrame()
  visualFrame().send({ event: 'ready' })
  const post = vi.spyOn(visualFrame().frame.contentWindow!, 'postMessage')
  sendPicker({ event: 'ready' })
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'wp-html-picker', cmd: 'restore', items: [PICKED_HEADING] }), '*')
  expect(screen.getByTestId('wiki-html-embed-chip')).toHaveTextContent('제목 · 매출 차트')
  // 지키는 것은 한 번뿐 — 그 뒤 문서가 새로 뜨면 지금까지처럼 고른 것이 풀린다.
  sendPicker({ event: 'ready' })
  expect(screen.queryByTestId('wiki-html-embed-chip')).not.toBeInTheDocument()
})

test('「저장」이 iframe 의 답을 기다리는 사이 폭이 바뀌면 저장하지 않고 알리며, 다시 누르면 고친 내용이 저장된다(WP-3478·WP-3505)', async () => {
  const { saves, handler } = captureSaves()
  const { user } = open({ handlers: [handler] })
  await openVisual(user)
  editHeading('기다리는 사이')
  // flush 답은 보내지 않는다 — 옛 창에 남은 글자가 있었는지 알 수 없다.
  const frame = muteFrame()
  await user.click(screen.getByTestId('wiki-html-source-save'))
  moveFrame()
  visualFrame().send({ event: 'ready' })
  expect(await screen.findByText(SAVE_UNANSWERED_TEXT)).toBeInTheDocument()
  expect(saves).toHaveLength(0)
  // 받은 것까지는 새 화면에 남아 있고, 다시 저장하면 옛 원본이 아니라 그 내용이 간다.
  expect(visualFrame().srcdoc).toContain('기다리는 사이</h1>')
  frame.respond()
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(saves[0]).toContain('<h1>기다리는 사이</h1>')
})

/** 지금 iframe 의 제목을 1초 안에 두 번 이어 고친 것으로 알린다 — 뒤 글자는 부모 훅이 아직 모으는 중이다(WP-3505). */
function typeHeadingTwice(first: string, second: string) {
  editHeading(first)
  editHeading(second)
}

test('보이는 화면에서 친 직후 화면을 떠나도 마지막 글자까지 임시 저장본으로 보낸 뒤 잠금을 푼다(WP-3505)', async () => {
  const { beats, handler } = recordBeats()
  const { user, lockCalls, unmount } = open({ handlers: [handler] })
  await openVisual(user)
  typeHeadingTwice('매출 가', '매출 가나다')
  unmount()
  await waitFor(() => expect(lockCalls).toEqual([{ method: 'POST' }, { method: 'DELETE', query: `?force=false&keepDraft=true&token=${TOKEN}` }]))
  expect(beats.at(-1)?.html).toContain('<h1>매출 가나다</h1>')
})

test('친 직후 「취소」하면 임시 저장본을 보내지 않는다(WP-3505)', async () => {
  const { beats, handler } = recordBeats()
  const { user, lockCalls } = open({ handlers: [handler] })
  await openVisual(user)
  typeHeadingTwice('버릴 가', '버릴 가나다')
  fireEvent.click(screen.getByTestId('wiki-html-source-cancel'))
  await waitFor(() => expect(lockCalls.map((c) => c.method)).toEqual(['POST', 'DELETE']))
  expect(lockCalls[1].query).toContain('keepDraft=false')
  await settleAbsence(400)
  expect(beats).toHaveLength(0)
})

/** AI 결과로 쓰는 문서. */
const AI_FIXED = '<!doctype html><html><head><title>분기 대시보드</title></head><body><h1>AI 결과</h1></body></html>'
/** 「AI로 고치기」 요청을 받는 핸들러. */
const aiStartHandler = () => http.post(`/api/v1/wiki/pages/${PAGE_ID}/ai`, () => HttpResponse.json({ correlationId: 'corr-late' }))

/** 보이는 화면에서 「AI로 고치기」를 보내 결과(AI_FIXED)를 받고 「적용」 단추를 돌려준다. */
async function readyToApplyAi(user: ScreenUser) {
  await user.click(screen.getByTestId('wiki-html-visual-ai'))
  await user.click(screen.getByTestId('wiki-html-embed-ai-input'))
  await user.paste('제목을 바꿔 줘')
  await user.keyboard('{Enter}')
  // 요청의 응답(correlationId)을 받아 입력 칸이 결과를 기다리는 상태가 된 뒤라야 이벤트를 받는다.
  await waitFor(() => {
    act(() => {
      emitAiStreamEvent('wiki.ai.delta', { correlationId: 'corr-late', text: AI_FIXED })
      emitAiStreamEvent('wiki.ai.done', { correlationId: 'corr-late' })
    })
    expect(screen.getByTestId('wiki-html-embed-ai-apply')).toBeInTheDocument()
  })
  return screen.getByTestId('wiki-html-embed-ai-apply')
}

test('친 직후 AI 「적용」 결과를 옛 글자가 덮지 않는다(WP-3505)', async () => {
  const { beats, handler } = recordBeats()
  const { user, unmount } = open({ handlers: [handler, aiStartHandler()] })
  await openVisual(user)
  const apply = await readyToApplyAi(user)
  typeHeadingTwice('옛 가', '옛 가나다')
  fireEvent.click(apply)
  await waitFor(() => expect(visualFrame().srcdoc).toContain('AI 결과</h1>'))
  // 「저장」은 새 화면에 소스를 다시 물어 덮인 것을 가린다 — 떠날 때 임시 저장본으로 가는 편집 세션의 소스를 본다.
  unmount()
  await waitFor(() => expect(beats.at(-1)?.html).toBe(AI_FIXED))
})

test.each([
  ['문서가 뜨기 전', false],
  ['문서가 바쁠 때', true],
])('「저장」이 답을 기다리는 사이 AI 「적용」을 누르면 옛 소스를 저장하지 않고, 다시 누르면 AI 결과가 저장된다 — %s(WP-3505)', async (_, heard) => {
  const { saves, handler } = captureSaves()
  const { user } = open({ handlers: [handler, aiStartHandler()] })
  onFlush = () => {}
  await openVisual(user)
  const apply = await readyToApplyAi(user)
  if (heard) editHeading('옛 글자')
  fireEvent.click(screen.getByTestId('wiki-html-source-save'))
  fireEvent.click(apply)
  expect(await screen.findByText(SCREEN_CHANGED_TEXT)).toBeInTheDocument()
  expect(visualFrame().srcdoc).toContain('AI 결과</h1>')
  expect(saves).toHaveLength(0)
  onFlush = (reply) => reply()
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([AI_FIXED]))
})

/** 제목 줄 아래 스크립트 스위치. */
const scriptSwitch = () => within(screen.getByTestId('wiki-html-script-bar')).getByRole('switch', { name: '스크립트 실행' })

test('문서가 답하지 않을 때 스크립트 스위치를 바꾸면, 받은 것까지로 다시 띄우고 빠졌을 수 있다고 알린다(WP-3505)', async () => {
  const { user } = open()
  await openVisual(user)
  editHeading('받은 글자')
  muteFrame()
  await user.click(scriptSwitch())
  expect(await screen.findByText(SWITCH_UNANSWERED_TEXT)).toBeInTheDocument()
  expect(visualFrame().srcdoc).toContain('document.body.dataset.ran = "1"')
  expect(visualFrame().srcdoc).toContain('받은 글자</h1>')
})

test('문서가 답하면 스크립트 스위치를 바꿔도 빠졌을 수 있다고 알리지 않는다(WP-3505)', async () => {
  const { user } = open()
  await openVisual(user)
  editHeading('받은 글자')
  await user.click(scriptSwitch())
  await waitFor(() => expect(visualFrame().srcdoc).toContain('document.body.dataset.ran = "1"'))
  expect(visualFrame().srcdoc).toContain('받은 글자</h1>')
  expect(screen.queryByText(SWITCH_UNANSWERED_TEXT)).not.toBeInTheDocument()
})

test('스크립트 스위치가 답을 기다리는 사이 AI 「적용」을 누르면 옛 소스가 AI 결과를 덮지 않는다(WP-3505)', async () => {
  const { user } = open({ handlers: [aiStartHandler()] })
  await openVisual(user)
  const apply = await readyToApplyAi(user)
  editHeading('옛 글자')
  const frame = muteFrame()
  await user.click(scriptSwitch())
  await waitFor(() => expect(frame.held).toHaveLength(1))
  fireEvent.click(apply)
  await waitFor(() => expect(visualFrame().srcdoc).toContain('AI 결과</h1>'))
  await settleAbsence(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS)
  expect(visualFrame().srcdoc).toContain('AI 결과</h1>')
  expect(screen.queryByText(SWITCH_UNANSWERED_TEXT)).not.toBeInTheDocument()
})

test('친 직후 폭이 바뀌어도 방금 친 글자가 새 화면에 있다(WP-3505)', async () => {
  const { user } = open()
  await openVisual(user)
  typeHeadingTwice('폭 가', '폭 가나다')
  moveFrame()
  visualFrame().send({ event: 'ready' })
  expect(visualFrame().srcdoc).toContain('폭 가나다</h1>')
})

test('「편집」은 원본 화면 위에서 글자를 고치는 화면이다 — 노트 스크립트가 멈춰 있으면 우리 스크립트만(CSP nonce) 돌린다(WP-1290)', async () => {
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  const { frame, srcdoc } = visualFrame()
  const sandbox = frame.getAttribute('sandbox') ?? ''
  // 편집 도구 때문에 allow-scripts 로 띄우지만 allow-same-origin 은 없다.
  expect(sandbox.split(/\s+/)).toContain('allow-scripts')
  expect(sandbox).not.toContain('allow-same-origin')
  // 보이는 화면 편집도 흰 종이 캔버스(WP-1660).
  expectPaperCanvas(frame)
  // 원본 요소마다 번호, 고칠 수 있는 제목엔 글자 지문.
  expect(srcdoc).toMatch(/<h1 data-wp-src="\d+" data-wp-t="[0-9a-z]+">매출 차트<\/h1>/)
  // 스크립트가 멈춘 노트 — 문서 스크립트는 띄울 사본에서 빠지고, 맨 앞 CSP 가 nonce 없는 스크립트를 막는다. 우리 스크립트에만 같은 nonce.
  const nonce = /script-src 'nonce-([0-9a-f]+)'/.exec(srcdoc)?.[1]
  expect(nonce).toMatch(/^[0-9a-f]{32}$/)
  expect(srcdoc.indexOf('Content-Security-Policy')).toBeLessThan(srcdoc.indexOf('<h1'))
  expect(srcdoc).not.toContain('document.body.dataset.ran = "1"')
  expect(srcdoc).toContain(`<script data-wp-html-picker nonce="${nonce}">`)
  expect(srcdoc).toContain(`<script data-wp-html-edit nonce="${nonce}">`)
  expect(screen.getByTestId('wiki-html-mode-edit')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('wiki-html-visual-hint')).toHaveTextContent('글자를 눌러 바로 고칩니다')
  // 편집 중 스위치를 켜면 고친 것까지 받아 다시 띄운다 — 이번엔 문서 스크립트도 돌고 CSP 는 없다.
  await user.click(within(screen.getByTestId('wiki-html-script-bar')).getByRole('switch', { name: '스크립트 실행' }))
  await waitFor(() => expect(visualFrame().srcdoc).toContain('document.body.dataset.ran = "1"'))
  const running = visualFrame().srcdoc
  expect(running).not.toContain('Content-Security-Policy')
  expect(running).toContain('<script data-wp-html-edit>')
  expect(screen.getByTestId('wiki-html-script-bar')).toHaveAttribute('data-on', 'true')
})

test('iframe 에서 고친 글자는 원본에 되돌려 저장된다 — 고친 글자만 바뀌고 스크립트·편집 표지는 들어가지 않으며, 「소스」로 옮겨도 이어진다', async () => {
  const saves: { html: string; version: number }[] = []
  const { user } = open({
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        const body = (await request.json()) as { html: string; version: number }
        saves.push(body)
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4, html: body.html }))
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  const v = visualFrame()
  // iframe 안 스크립트가 보낸 것처럼 — 서식 붙은 글자와, 흉내 낸 스크립트 고치기(버려진다).
  v.send({
    event: 'edits',
    items: [
      { ref: `s:${v.index('h1')}`, html: '매출 <b>차트</b> (최종)' },
      { ref: `s:${v.index('body > script')}`, html: 'alert(1)' },
    ],
  })
  const edited =
    '<!doctype html><html><head><title>분기 대시보드</title></head><body><h1>매출 <b>차트</b> (최종)</h1><script>document.body.dataset.ran = "1"</script></body></html>'
  // 「소스」로 옮기면 고친 소스가 보이고, 「편집」으로 돌아오면 그 소스로 화면을 다시 띄운다.
  expect((await toSource(user)).value).toBe(edited)
  await user.click(screen.getByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  expect(visualFrame().srcdoc).toContain('(최종)</h1>')
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toEqual([{ html: edited, version: 3, lockToken: TOKEN }]))
  expect(saves[0].html).not.toContain('data-wp-')
})

test('iframe 의 붙여넣기는 부모 정리기를 거쳐 넣으라고 돌려준다 — 굵게는 남고 스크립트·블록은 걸러진다', async () => {
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  const v = visualFrame()
  const post = vi.spyOn(v.frame.contentWindow!, 'postMessage')
  v.send({ event: 'paste', html: '<p>웹 <b>굵게</b><script>x()</script></p><p>둘째</p>', text: '웹 굵게' })
  expect(post).toHaveBeenLastCalledWith({ type: 'wp-html-edit', token: v.token, cmd: 'insert', html: '웹 <b>굵게</b><br>둘째' }, '*')
  // 다른 토큰은 무시한다.
  post.mockClear()
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { source: v.frame.contentWindow, data: { type: 'wp-html-edit', token: 'nope', event: 'paste', html: '<b>x</b>', text: 'x' } }),
    )
  })
  expect(post).not.toHaveBeenCalled()
})

test('고르기를 켜면 글자 고치기를 멈추고, 「AI로 고치기」는 이 문서를 고칠 입력 칸을 연다', async () => {
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  const v = visualFrame()
  const post = vi.spyOn(v.frame.contentWindow!, 'postMessage')
  // WP-2165: 켜짐은 토글 켜짐(TOGGLE_ON)으로 — secondary 로만 표시하지 않는다
  expectToggleLook(screen.getByTestId('wiki-html-visual-pick'), false)
  expectToggleLook(screen.getByTestId('wiki-html-visual-ai'), false)
  await user.click(screen.getByTestId('wiki-html-visual-pick'))
  expect(screen.getByTestId('wiki-html-visual-pick')).toHaveAttribute('aria-pressed', 'true')
  expectToggleLook(screen.getByTestId('wiki-html-visual-pick'), true)
  expect(post).toHaveBeenCalledWith({ type: 'wp-html-edit', token: v.token, cmd: 'pause' }, '*')
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'wp-html-picker', cmd: 'enable' }), '*')
  await user.click(screen.getByTestId('wiki-html-visual-pick'))
  expectToggleLook(screen.getByTestId('wiki-html-visual-pick'), false)
  expect(post).toHaveBeenLastCalledWith({ type: 'wp-html-edit', token: v.token, cmd: 'resume' }, '*')
  // AI 표식 — 「AI로 고치기」 단추는 AiLabel(text-ai-accent + sparkles) 로 그린다(WP-1529).
  expect(screen.getByTestId('wiki-html-visual-ai').querySelector('span.text-ai-accent svg.lucide-sparkles')).not.toBeNull()
  await user.click(screen.getByTestId('wiki-html-visual-ai'))
  expectToggleLook(screen.getByTestId('wiki-html-visual-ai'), true)
  expect(screen.getByTestId('wiki-html-embed-ai-input')).toHaveAttribute('placeholder', expect.stringContaining('이 문서를 어떻게 고칠까요?'))
})

test('요소를 골라 「AI로 고치기」로 보낸 결과를 「적용」하면 편집 소스가 바뀌고 저장된다', async () => {
  const starts: Array<{ action: string; selection: string; prompt: string; targets?: string[] }> = []
  const saves: { html: string }[] = []
  const fixed = '<!doctype html><html><head><title>분기 대시보드</title></head><body><h1>매출 차트</h1><svg id="c"><rect fill="red"></rect></svg></body></html>'
  const { user } = open({
    handlers: [
      http.post(`/api/v1/wiki/pages/${PAGE_ID}/ai`, async ({ request }) => {
        starts.push((await request.json()) as (typeof starts)[number])
        return HttpResponse.json({ correlationId: 'corr-doc' })
      }),
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
        const body = (await request.json()) as { html: string }
        saves.push(body)
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4, html: body.html }))
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  // 고르기 iframe 이 제목을 골랐다고 알린다 — 편집 표지(번호·지문)는 iframe 안에서 걷어 보낸다(htmlPicker.test).
  sendPicker({ event: 'state', enabled: true, items: [PICKED_HEADING] })
  expect(await screen.findByTestId('wiki-html-embed-chip')).toHaveTextContent('제목 · 매출 차트')
  await user.click(screen.getByTestId('wiki-html-visual-ai'))
  await user.click(screen.getByTestId('wiki-html-embed-ai-input'))
  await user.paste('아래에 빨간 차트를 넣어 줘')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(starts).toHaveLength(1))
  expect(starts[0]).toMatchObject({ action: 'fix_html', prompt: '아래에 빨간 차트를 넣어 줘' })
  expect(starts[0].selection).toContain('<h1>매출 차트</h1>')
  expect(starts[0].targets?.[0]).toContain('HTML: <h1>매출 차트</h1>')
  act(() => {
    emitAiStreamEvent('wiki.ai.delta', { correlationId: 'corr-doc', text: fixed })
    emitAiStreamEvent('wiki.ai.done', { correlationId: 'corr-doc' })
  })
  await user.click(await screen.findByTestId('wiki-html-embed-ai-apply'))
  // 적용하면 칸이 닫히고 편집 화면이 고친 소스로 다시 뜬다 — 저장하면 그 소스가 간다.
  await waitFor(() => expect(screen.queryByTestId('wiki-html-embed-ai')).not.toBeInTheDocument())
  await waitFor(() => expect(visualFrame().srcdoc).toContain('<rect fill="red" data-wp-src='))
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves.map((x) => x.html)).toEqual([fixed]))
})

test('스크립트를 켠 문서에서 글자를 고친 뒤 「AI로 고치기」 결과의 「지금」 미리보기도 스크립트를 돌린다(WP-3504)', async () => {
  let asked = 0
  const { user } = open({
    handlers: [
      http.post(`/api/v1/wiki/pages/${PAGE_ID}/ai`, () => {
        asked += 1
        return HttpResponse.json({ correlationId: 'corr-now' })
      }),
    ],
  })
  await screen.findByTestId('wiki-html-frame')
  await user.click(within(await screen.findByTestId('wiki-html-script-bar')).getByRole('switch', { name: '스크립트 실행' }))
  await user.click(screen.getByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  // 고친 초안은 허용할 때의 소스와 글자가 다르다 — 그래도 편집 화면과 같은 판정이어야 한다.
  editHeading('고친 제목')
  await user.click(screen.getByTestId('wiki-html-visual-ai'))
  await user.click(screen.getByTestId('wiki-html-embed-ai-input'))
  await user.paste('색을 바꿔 줘')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(asked).toBe(1))
  act(() => {
    emitAiStreamEvent('wiki.ai.delta', { correlationId: 'corr-now', text: '<h1>바뀐 제목</h1>' })
    emitAiStreamEvent('wiki.ai.done', { correlationId: 'corr-now' })
  })
  const now = await screen.findByTestId('wiki-html-embed-ai-before-frame')
  expect(now.getAttribute('srcdoc')).toContain('고친 제목')
  expect(now.getAttribute('sandbox')?.split(/\s+/)).toContain('allow-scripts')
})

// ── 수정 잠금(WP-3210) ─────────────────────────────────────────────────

const EDIT_LOCKED = { editLockedBy: 7, editLockedAt: '2026-12-20T03:00:00Z', editLockedByName: '김잠금' }

test('HtmlDocumentView locked: 「편집」이 막히고 이유를 알리며 칩·띠가 보이고 제목·다시 올리기가 막힌다', async () => {
  const { user } = open({ detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...EDIT_LOCKED }) })
  const edit = await screen.findByTestId('wiki-html-mode-edit')
  expect(edit).toBeDisabled()
  expect(edit).toHaveAttribute('title', '잠긴 페이지')
  expect(edit).toHaveAttribute('aria-description', '잠긴 페이지')
  expect(screen.getByTestId('wiki-edit-lock-banner')).toHaveTextContent('김잠금 님이')
  expect(screen.getByTestId('wiki-page-edit-lock-badge')).toHaveTextContent('잠김')
  expect(screen.getByTestId('wiki-html-title')).toHaveAttribute('readonly')
  expect(screen.getByTestId('wiki-html-reupload')).toBeDisabled()
  expect(screen.getByTestId('wiki-html-edit-lock-toggle')).toHaveAttribute('aria-checked', 'true')
  await user.click(edit)
})

test('HtmlDocumentView 잠금 스위치는 PUT edit-lock 을 부르고 띠의 「잠금 해제」도 같다', async () => {
  const puts: unknown[] = []
  let lockedNow = false
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...(lockedNow ? EDIT_LOCKED : {}) }),
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/edit-lock`, async ({ request }) => {
        const body = (await request.json()) as { locked: boolean }
        puts.push(body)
        lockedNow = body.locked
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...(body.locked ? EDIT_LOCKED : {}) }))
      }),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-edit-lock-toggle'))
  const banner = await screen.findByTestId('wiki-edit-lock-banner')
  await user.click(within(banner).getByRole('button', { name: '잠금 해제' }))
  await waitFor(() => expect(screen.queryByTestId('wiki-edit-lock-banner')).not.toBeInTheDocument())
  expect(puts).toEqual([{ locked: true }, { locked: false }])
})

test('띠의 「잠금 해제」를 키보드로 누르면 초점이 제목 칸으로 간다(WP-3554)', async () => {
  let lockedNow = true
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...(lockedNow ? EDIT_LOCKED : {}) }),
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/edit-lock`, () => {
        lockedNow = false
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3 }))
      }),
    ],
  })
  const banner = await screen.findByTestId('wiki-edit-lock-banner')
  // 편집 권한(스페이스 역할)이 도착해야 단추가 생긴다.
  ;(await within(banner).findByRole('button', { name: '잠금 해제' })).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByTestId('wiki-edit-lock-banner')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('wiki-html-title')).toHaveFocus())
})

test.each([
  { name: '켤', from: false },
  { name: '끌', from: true },
])('「수정 잠금」 스위치를 키보드로 $name 때 저장 중에 꺼지지 않아 초점이 남고 다시 눌러도 한 번만 보낸다(WP-3554)', async ({ from }) => {
  const puts: unknown[] = []
  let lockedNow = from
  const reply = createGate()
  const detail = () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...(lockedNow ? EDIT_LOCKED : {}) })
  const { user } = open({
    detail,
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/edit-lock`, async ({ request }) => {
        puts.push(await request.json())
        await reply.opened
        lockedNow = !from
        return HttpResponse.json(detail())
      }),
    ],
  })
  const toggle = await screen.findByTestId('wiki-html-edit-lock-toggle')
  toggle.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'true'))
  expectBusyButton(toggle)
  await user.keyboard('{Enter}')

  reply.release()
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', String(!from)))
  await waitFor(() => expect(toggle).not.toHaveAttribute('aria-busy'))
  expectReadyButton(toggle)
  expect(toggle).toHaveFocus()
  expect(puts).toEqual([{ locked: !from }])
})

test('보기 전용(VIEWER)은 잠금 스위치가 없다', async () => {
  open({ role: 'VIEWER', detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...EDIT_LOCKED }) })
  await screen.findByTestId('wiki-edit-lock-banner')
  expect(screen.queryByTestId('wiki-html-edit-lock-toggle')).not.toBeInTheDocument()
})

test('HtmlDocumentView locked: 버전 기록의 되돌리기가 막히고 「잠긴 페이지」를 알리며 잠금 기록 행은 고를 수 없다', async () => {
  const list: WikiRevisionList = {
    current: { version: 3, editedAt: '2026-01-02T00:00:00Z', editors: [] },
    items: [
      { version: 2, title: 'x', editedAt: '2026-01-02T00:00:00Z', createdAt: '2026-01-02T00:01:00Z', reason: 'EDIT_LOCK', editors: [{ id: 7, name: '김잠금' }], aiActor: null, restorable: false },
      { version: 2, title: 'x', editedAt: '2026-01-01T09:00:00Z', createdAt: '2026-01-01T09:00:00Z', reason: 'SESSION', editors: [], aiActor: null, restorable: true },
    ],
  }
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...EDIT_LOCKED }),
    handlers: [
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions`, () => HttpResponse.json(list)),
      http.get(`/api/v1/wiki/pages/${PAGE_ID}/revisions/2`, () => HttpResponse.json({ ...list.items[1], body: '', html: '<p>옛</p>' })),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-history'))
  const dialog = await screen.findByTestId('wiki-html-revision-dialog')
  const lockRow = await within(dialog).findByTestId(/^wiki-html-revision-lock-EDIT_LOCK-2-/)
  expect(lockRow).toHaveTextContent('김잠금 님이 수정 잠금을 켬')
  expect(within(lockRow).queryByRole('button')).toBeNull()
  await user.click(await within(dialog).findByTestId('wiki-html-revision-2'))
  await within(dialog).findByTestId('wiki-html-revision-frame')
  expect(within(dialog).getByTestId('wiki-html-revision-restore')).toBeDisabled()
  expect(within(dialog).getByTestId('wiki-html-revision-restore-wrap')).toHaveAttribute('title', '잠긴 페이지')
})

test('편집 시작이 409 PAGE_EDIT_LOCKED 로 거절되면 「잠긴 페이지」를 알리고 상세를 다시 받는다', async () => {
  let gets = 0
  const { user } = open({
    detail: () => {
      gets += 1
      return wikiHtmlPageDetail({ id: PAGE_ID, version: 3 })
    },
    handlers: [
      http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () =>
        HttpResponse.json({ status: 409, code: 'PAGE_EDIT_LOCKED', errors: { code: 'PAGE_EDIT_LOCKED' }, message: '잠긴 페이지' }, { status: 409 }),
      ),
    ],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  expect(await screen.findAllByText('잠긴 페이지')).not.toHaveLength(0)
  await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2))
})

test('HtmlDocumentView 편집 중에는 「수정 잠금」 스위치가 막히고 이유를 알린다', async () => {
  const { user } = open()
  const toggle = await screen.findByTestId('wiki-html-edit-lock-toggle')
  expect(toggle).toBeEnabled()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-visual-frame')
  const reason = '편집 중에는 잠글 수 없습니다 — 저장하거나 취소한 뒤 잠그세요'
  expect(toggle).toBeDisabled()
  expect(toggle).toHaveAttribute('title', reason)
  expect(toggle).toHaveAttribute('aria-description', reason)
})

// ── 겹친 임시 저장의 순서(WP-3482) ─────────────────────────────────────────

/** 신호 본문 — 소스를 실은 것에만 html·seq 가 있다. */
type Beat = { html?: string; baseVersion?: number; seq?: number }

/** 신호 본문을 모으고, n번째(0부터) 신호의 응답은 reply(n) 이 정한다. */
function recordBeats(reply: (n: number) => Response | Promise<Response> = () => HttpResponse.json(MY_LOCK)) {
  const beats: Beat[] = []
  const handler = http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async ({ request }) => {
    const n = beats.length
    beats.push((await request.json()) as Beat)
    return reply(n)
  })
  return { beats, handler }
}

/** hold 를 풀 때까지 내 잠금 응답을 붙잡는다. */
const heldBeat = (hold: { promise: Promise<void> }) => hold.promise.then(() => HttpResponse.json(MY_LOCK))

/** 다음 신호 간격까지 보내고, count 번째 신호가 닿아 응답이 처리될 틈을 준다. */
async function nextBeat(beats: Beat[], count: number) {
  await advance(HTML_EDIT_HEARTBEAT_MS)
  await waitFor(() => expect(beats).toHaveLength(count))
  await advance(1000)
}

/** 소스 칸의 값을 통째로 바꾼다. */
const setSource = (value: string) => fireEvent.change(screen.getByTestId('wiki-html-source'), { target: { value } })

test('앞 임시 저장의 응답이 오지 않아도 다음 간격에 더 큰 순번으로 보낸다(WP-3482)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const first = deferred()
  try {
    const { beats, handler } = recordBeats((n) => (n === 0 ? heldBeat(first) : HttpResponse.json(MY_LOCK)))
    const { user } = open({ handlers: [handler] })
    await editSource(user, '<p>A</p>')
    await nextBeat(beats, 1)
    setSource('<p>B</p>')
    await nextBeat(beats, 2)
    expect(beats[1].html).toBe('<p>B</p>')
    expect(beats[1].seq).toBeGreaterThan(beats[0].seq!)
  } finally {
    first.resolve()
    vi.useRealTimers()
  }
})

test('앞 임시 저장의 늦은 응답을 받은 뒤 그 내용으로 되돌려도 소스를 실어 보낸다(WP-3482)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const first = deferred()
  try {
    const { beats, handler } = recordBeats((n) => (n === 0 ? heldBeat(first) : HttpResponse.json(MY_LOCK)))
    const { user } = open({ handlers: [handler] })
    await editSource(user, '<p>A</p>')
    const a = sourceValue()
    await nextBeat(beats, 1)
    setSource('<p>B</p>')
    await nextBeat(beats, 2)
    first.resolve()
    await advance(1000)
    setSource(a)
    await nextBeat(beats, 3)
    expect(beats[2].html).toBe(a)
    expect(beats[2].seq).toBeGreaterThan(beats[1].seq!)
  } finally {
    first.resolve()
    vi.useRealTimers()
  }
})

test('끊긴 임시 저장 뒤 앞 내용으로 되돌려도 소스를 실어 보낸다(WP-3482)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { beats, handler } = recordBeats((n) => (n === 1 ? HttpResponse.error() : HttpResponse.json(MY_LOCK)))
    const { user } = open({ handlers: [handler] })
    await editSource(user, '<p>A</p>')
    const a = sourceValue()
    await nextBeat(beats, 1)
    setSource('<p>B</p>')
    await nextBeat(beats, 2)
    setSource(a)
    await nextBeat(beats, 3)
    expect(beats[2].html).toBe(a)
  } finally {
    vi.useRealTimers()
  }
})

test('끊긴 임시 저장 뒤 앞 내용으로 되돌린 채 잠금이 풀리면 남은 것으로 보지 않고 편집을 닫지 않는다(WP-3482)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    // 끊긴 두 번째 신호는 서버에 닿았을 수 있다 — 그러면 임시 저장본은 B 다.
    const { beats, handler } = recordBeats((n) =>
      n === 1 ? HttpResponse.error() : HttpResponse.json(n === 0 ? MY_LOCK : wikiHtmlLock()),
    )
    const { user, queryClient } = open({ handlers: [handler] })
    await editSource(user, '<p>A</p>')
    const a = sourceValue()
    await nextBeat(beats, 1)
    setSource('<p>B</p>')
    await nextBeat(beats, 2)
    setSource(a)
    unlockBySse(queryClient)
    expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
    expect(sourceValue()).toBe(a)
  } finally {
    vi.useRealTimers()
  }
})

test('임시 저장이 응답하지 않는 사이 「취소」하고 다시 「편집」하면, 앞 요청이 늦게 실패해도 고치지 않은 새 편집은 신호를 보내지 않는다(WP-3482)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const first = deferred()
  try {
    const { beats, handler } = recordBeats((n) => (n === 0 ? first.promise.then(() => HttpResponse.error()) : HttpResponse.json(MY_LOCK)))
    const { user } = open({ handlers: [handler] })
    await editSource(user, '<p>앞 편집</p>')
    await nextBeat(beats, 1)
    await user.click(screen.getByTestId('wiki-html-source-cancel'))
    await user.click(await screen.findByTestId('wiki-html-mode-edit'))
    await toSource(user)
    first.resolve()
    await advance(1000)
    // 새 편집은 고친 것이 없어 보낼 것이 없다 — 보내면 원본이 임시 저장본으로 남고 잠금도 연장된다.
    await nextBeat(beats, 1)
    // 새 편집에서 고치면 평소대로 보낸다.
    setSource('<p>새 편집</p>')
    await nextBeat(beats, 2)
    expect(beats[1].html).toBe('<p>새 편집</p>')
  } finally {
    first.resolve()
    vi.useRealTimers()
  }
})

test('임시 저장이 응답하지 않는 사이 「취소」하고 다시 「편집」한 채 화면을 떠나면, 앞 요청을 기다리지 않고 새 잠금을 푼다(WP-3482)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const first = deferred()
  try {
    const { beats, handler } = recordBeats(() => heldBeat(first))
    const { user, lockCalls, unmount } = open({ handlers: [handler] })
    await editSource(user, '<p>앞 편집</p>')
    await nextBeat(beats, 1)
    await user.click(screen.getByTestId('wiki-html-source-cancel'))
    await user.click(await screen.findByTestId('wiki-html-mode-edit'))
    await toSource(user)
    unmount()
    await waitFor(() => expect(lockCalls.map((c) => c.method)).toEqual(['POST', 'DELETE', 'POST', 'DELETE']))
    expect(beats).toHaveLength(1)
  } finally {
    first.resolve()
    vi.useRealTimers()
  }
})

test('앞 임시 저장이 응답하지 않은 채 화면을 떠나면 마지막 내용을 바로 보내고, 그 응답 뒤 잠금을 푼다(WP-3482)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const first = deferred()
  const last = deferred()
  try {
    const { beats, handler } = recordBeats((n) => heldBeat(n === 0 ? first : last))
    const { user, lockCalls, unmount } = open({ handlers: [handler] })
    await editSource(user, '<p>A</p>')
    await nextBeat(beats, 1)
    setSource('<p>B</p>')
    unmount()
    await waitFor(() => expect(beats).toHaveLength(2))
    expect(beats[1].html).toBe('<p>B</p>')
    expect(beats[1].seq).toBeGreaterThan(beats[0].seq!)
    await advance(1000)
    expect(lockCalls).toEqual([{ method: 'POST' }])
    last.resolve()
    await waitFor(() => expect(lockCalls).toEqual([{ method: 'POST' }, { method: 'DELETE', query: `?force=false&keepDraft=true&token=${TOKEN}` }]))
  } finally {
    first.resolve()
    last.resolve()
    vi.useRealTimers()
  }
})

/** 가짜 타이머를 켜고 run 을 돌린다. */
async function withFakeTimers(run: () => Promise<void>) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    await run()
  } finally {
    vi.useRealTimers()
  }
}

test('문서가 답하지 않는 동안 잠금이 풀리면 편집을 닫지 않고 저장되지 않았다고 알린다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user, queryClient, lockCalls } = open({ handlers: [releasedBeat()] })
    await openVisual(user)
    muteFrame()
    unlockBySse(queryClient)
    await advance(HTML_EDIT_END_WAIT_MS + 100)
    expect(await screen.findByTestId('wiki-html-lock-lost')).toHaveTextContent(LOCK_RELEASED_TEXT)
    expect(screen.getByTestId('wiki-html-visual')).toBeInTheDocument()
    expect(screen.queryByText(/이어서 고칠 수 있어요/)).not.toBeInTheDocument()
    expect(lockCalls.map((c) => c.method)).toEqual(['POST'])
  }))

test('문서가 3초 뒤 답하면 그 입력까지 받아, 남지 않은 글자를 두고 닫지 않는다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user, queryClient } = open({ handlers: [releasedBeat()] })
    await openVisual(user)
    const frame = muteFrame()
    unlockBySse(queryClient)
    await advance(3000)
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
    frame.respond('늦게 받은 글자')
    expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
    expect((await toSource(user)).value).toContain('<h1>늦게 받은 글자</h1>')
  }))

test('문서가 3초 뒤 답했는데 고친 것이 없으면 평소처럼 편집을 끝낸다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user, queryClient } = open({ handlers: [releasedBeat()] })
    await openVisual(user)
    const frame = muteFrame()
    unlockBySse(queryClient)
    await advance(3000)
    expect(screen.getByTestId('wiki-html-visual')).toBeInTheDocument()
    frame.respond()
    expect(await screen.findByText(/편집 잠금이 풀려 내 편집이 끝났습니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-visual')).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
  }))

test('10분 무입력으로 끝내려는데 문서가 답하지 않으면 끝내지 않고, 다음 간격에 답하면 끝낸다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user, lockCalls } = open()
    await openVisual(user)
    const frame = muteFrame()
    await advance(HTML_EDIT_IDLE_MS)
    await waitFor(() => expect(frame.held).toHaveLength(1))
    await advance(HTML_EDIT_END_WAIT_MS + 100)
    expect(screen.getByTestId('wiki-html-visual')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-visual-guard')).not.toHaveAttribute('inert')
    expect(screen.queryByText(/편집을 마쳤습니다/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
    expect(lockCalls.map((c) => c.method)).toEqual(['POST'])
    frame.respond()
    // 다음 간격까지만 보낸다 — 더 보내면 안내(토스트)가 사라진다.
    await advance(HTML_EDIT_HEARTBEAT_MS - HTML_EDIT_END_WAIT_MS)
    expect(await screen.findByText(/편집을 마쳤습니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-visual')).not.toBeInTheDocument()
  }))

test('문서가 답하지 않으면 「저장」은 보내지 않고 알리며, 답하면 다시 눌러 저장된다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { saves, handler } = captureSaves()
    const { user } = open({ handlers: [handler] })
    await openVisual(user)
    editHeading('받은 글자')
    const frame = muteFrame()
    await user.click(screen.getByTestId('wiki-html-source-save'))
    // 답을 기다리는 동안은 입력을 막고, 저장을 보내지 않고 끝나면 푼다(WP-3593).
    expect(screen.getByTestId('wiki-html-visual-guard')).toHaveAttribute('inert')
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS)
    expect(await screen.findByText(SAVE_UNANSWERED_TEXT)).toBeInTheDocument()
    expect(saves).toHaveLength(0)
    expect(screen.getByTestId('wiki-html-visual')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-visual-guard')).not.toHaveAttribute('inert')
    expect(screen.getByTestId('wiki-html-source-save')).not.toHaveAttribute('aria-disabled')
    // 되풀이해 눌러도 같은 경고를 쌓지 않는다.
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS)
    expect(screen.getAllByText(SAVE_UNANSWERED_TEXT)).toHaveLength(1)
    frame.respond()
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toContain('<h1>받은 글자</h1>')
  }))

test('문서가 답하지 않을 때 「소스」로 옮기면 마지막 글자가 빠졌을 수 있다고 알리고, 거기서 저장할 수 있다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { saves, handler } = captureSaves()
    const { user } = open({ handlers: [handler] })
    await openVisual(user)
    editHeading('받은 글자')
    muteFrame()
    await user.click(screen.getByTestId('wiki-html-mode-source'))
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS)
    expect(await screen.findByText(/마지막으로 고친 내용이 빠졌을 수 있습니다\. 소스를 확인해 주세요/)).toBeInTheDocument()
    expect(sourceValue()).toContain('<h1>받은 글자</h1>')
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toContain('<h1>받은 글자</h1>')
  }))

test('문서가 답하지 않을 때 「소스」를 두 번 눌러도 화면이 바뀌어 멈췄다고 알리지 않는다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user } = open()
    await openVisual(user)
    editHeading('받은 글자')
    muteFrame()
    await user.click(screen.getByTestId('wiki-html-mode-source'))
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS / 2)
    await user.click(screen.getByTestId('wiki-html-mode-source'))
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS * 2)
    expect(sourceValue()).toContain('<h1>받은 글자</h1>')
    expect(screen.queryByText(SCREEN_CHANGED_TEXT)).not.toBeInTheDocument()
  }))

test('문서가 답하지 않을 때 스크립트 스위치를 바꾸고 바로 「취소」하면 빠졌을 수 있다고 알리지 않는다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user } = open()
    await openVisual(user)
    const frame = muteFrame()
    await user.click(scriptSwitch())
    await waitFor(() => expect(frame.held).toHaveLength(1))
    fireEvent.click(screen.getByTestId('wiki-html-source-cancel'))
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS * 2)
    expect(screen.queryByTestId('wiki-html-visual')).not.toBeInTheDocument()
    expect(screen.queryByText(SWITCH_UNANSWERED_TEXT)).not.toBeInTheDocument()
  }))

test('문서가 답하지 않을 때 「소스 복사」는 받은 것까지 복사하고 빠졌을 수 있다고 알린다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user } = open({ handlers: [http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () => rejected(403))] })
    await openVisual(user)
    editHeading('받은 글자')
    await user.click(screen.getByTestId('wiki-html-source-save'))
    const copy = await screen.findByTestId('wiki-html-access-lost-copy')
    muteFrame()
    await user.click(copy)
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS)
    expect(await screen.findByText(/고치던 소스를 복사했습니다\. 문서가 응답하지 않아 마지막으로 고친 내용은 빠졌을 수 있습니다/)).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toContain('<h1>받은 글자</h1>')
  }))

// 저장 중에는 저장 결과가 편집을 끝낼지 정한다 — 그사이 답을 못 받은 끝내기 판정이 잠금 상실로 두지 않는다.
test('「저장」을 받는 중에 문서가 답하지 않은 끝내기 판정이 와도 닫지도 잠금 상실로 두지도 않는다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { promise: held, resolve: answer } = deferred()
    let saves = 0
    const { user, queryClient } = open({
      handlers: [
        releasedBeat(),
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async () => {
          saves++
          await held
          return rejected(503)
        }),
      ],
    })
    await openVisual(user)
    editHeading('받은 글자')
    const frame = muteFrame()
    // 끝내기 판정의 flush 는 답 없이 두고, 뒤이은 「저장」의 flush 에만 답한다.
    unlockBySse(queryClient)
    await waitFor(() => expect(frame.held).toHaveLength(1))
    fireEvent.click(screen.getByTestId('wiki-html-source-save'))
    await waitFor(() => expect(frame.held).toHaveLength(2))
    frame.held[1]()
    await waitFor(() => expect(saves).toBe(1))
    await advance(HTML_EDIT_END_WAIT_MS + 100)
    expect(screen.getByTestId('wiki-html-visual')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
    expect(screen.queryByText(/내 편집이 끝났습니다/)).not.toBeInTheDocument()
    // 저장이 실패하면 그때 다시 판정한다.
    frame.respond()
    answer()
    expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
  }))

// 글자 고치기 스크립트는 문서 맨 뒤에 있다 — 문서가 뜨기 전(느린 CDN 스크립트 등)에는 고칠 수 없어 잃을 입력도 없다.
test('문서가 뜨기 전에 누른 「저장」은 답이 없어도 보낸다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { saves, handler } = captureSaves()
    const { user } = open({ handlers: [handler] })
    onFlush = () => {}
    await openVisual(user)
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await advance(HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS)
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(screen.queryByText(SAVE_UNANSWERED_TEXT)).not.toBeInTheDocument()
  }))

test('문서가 뜨기 전에 잠금이 풀리면 평소처럼 편집을 끝낸다(WP-3505)', () =>
  withFakeTimers(async () => {
    const { user, queryClient } = open({ handlers: [releasedBeat()] })
    onFlush = () => {}
    await openVisual(user)
    unlockBySse(queryClient)
    await advance(HTML_EDIT_END_WAIT_MS + 100)
    expect(await screen.findByText(/편집 잠금이 풀려 내 편집이 끝났습니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-visual')).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
  }))

/** 「저장」(PUT html) 응답을 테스트가 풀 때까지 붙잡는 핸들러 — 저장 요청이 도는 동안의 화면을 본다(WP-3593). */
function heldSave(reply: () => Response = () => HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4 }))) {
  const { opened, release } = createGate()
  const saves: string[] = []
  const handler = http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
    saves.push(((await request.json()) as { html: string }).html)
    await opened
    return reply()
  })
  return { saves, handler, answer: release }
}

const saveButton = () => screen.getByTestId('wiki-html-source-save')

test('「저장」 요청이 도는 동안 소스 칸은 읽기 전용이고 단추는 「저장 중…」이며, 성공하면 편집이 끝난다(WP-3593)', async () => {
  const { saves, handler, answer } = heldSave()
  const { user } = open({ handlers: [handler] })
  const source = await editSource(user, '<p>남길 내용</p>')
  await user.click(saveButton())
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(source).toHaveAttribute('readonly')
  expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  expect(saveButton()).toHaveTextContent('저장 중…')
  answer()
  await waitFor(() => expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument())
  expect(screen.queryByTestId('wiki-html-source-save')).not.toBeInTheDocument()
})

test.each([['narrow', true], ['compact', false], ['full', false]] as const)('%s 머리 줄에서 저장하는 동안 「저장」 아이콘이 도는 표시로 바뀌는지: %s(WP-3644)', async (tier, spins) => {
  const { saves, handler, answer } = heldSave()
  const { user } = open({ handlers: [handler] })
  await editSource(user, '<p>남길 내용</p>')
  // 소스 칸을 여는 도우미는 넓은 머리 줄의 단추를 쓴다 — 연 뒤에 단계를 바꾸고, 저장을 누르면 그 단계로 다시 그린다.
  headerTier.value = tier
  expect(saveButton().querySelector('.animate-spin')).toBeNull()
  await user.click(saveButton())
  await waitFor(() => expect(saves).toHaveLength(1))
  const spinner = saveButton().querySelector('svg.animate-spin')
  expect(spinner !== null).toBe(spins)
  if (spins) {
    expect(spinner).toHaveClass('motion-reduce:animate-none')
    expect(saveButton().querySelectorAll('svg')).toHaveLength(1)
  }
  expect(saveButton()).toHaveAccessibleName('저장 중…')
  answer()
  await waitFor(() => expect(screen.queryByTestId('wiki-html-source-save')).not.toBeInTheDocument())
})

test('「저장」이 도는 동안 보이는 화면(AI 「적용」 포함)은 inert 다 — flush 를 기다리는 동안부터(WP-3593)', async () => {
  const { saves, handler, answer } = heldSave()
  const { user } = open({ handlers: [handler, aiStartHandler()] })
  await openVisual(user)
  const apply = await readyToApplyAi(user)
  const frame = muteFrame()
  expect(screen.getByTestId('wiki-html-visual-guard')).not.toHaveAttribute('inert')
  await user.click(saveButton())
  // 문서의 답을 기다리는 중 — 아직 PUT 은 가지 않았다.
  expect(saves).toHaveLength(0)
  expect(screen.getByTestId('wiki-html-visual-guard')).toHaveAttribute('inert')
  frame.respond()
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(screen.getByTestId('wiki-html-visual-guard')).toHaveAttribute('inert')
  expect(screen.getByTestId('wiki-html-visual-guard')).toContainElement(apply)
  answer()
  await waitFor(() => expect(screen.queryByTestId('wiki-html-visual-guard')).not.toBeInTheDocument())
})

test('편집 화면에 초점이 남은 채 「저장」하면 초점을 빼낸다 — inert 만으로는 초점을 쥔 iframe 의 타자가 막히지 않는다(WP-3593)', async () => {
  const { handler } = heldSave()
  const { user } = open({ handlers: [handler] })
  await openVisual(user)
  muteFrame()
  const editor = screen.getByTestId('wiki-html-visual-frame')
  act(() => editor.focus())
  expect(editor).toHaveFocus()
  // 단추를 눌러도 초점이 옮겨 가지 않는 브라우저(Safari)처럼 — fireEvent 는 초점을 옮기지 않는다.
  fireEvent.click(saveButton())
  expect(editor).not.toHaveFocus()
})

test('「저장」이 도는 동안 보이는 화면은 옅어지고, 실패하면 빼냈던 초점을 돌려준다(WP-3593)', async () => {
  const { saves, handler, answer } = heldSave(() => rejected(409))
  const { user } = open({ handlers: [handler] })
  await openVisual(user)
  const frame = muteFrame()
  const guard = screen.getByTestId('wiki-html-visual-guard')
  const editor = screen.getByTestId('wiki-html-visual-frame')
  act(() => editor.focus())
  fireEvent.click(saveButton())
  expect(editor).not.toHaveFocus()
  expect(guard).toHaveClass('*:opacity-50')
  frame.respond()
  await waitFor(() => expect(saves).toHaveLength(1))
  answer()
  await waitFor(() => expect(guard).not.toHaveAttribute('inert'))
  expect(guard).not.toHaveClass('*:opacity-50')
  expect(editor).toHaveFocus()
})

test('저장이 실패하기 전에 초점이 다른 곳으로 갔으면 빼앗지 않는다(WP-3593)', async () => {
  const { saves, handler, answer } = heldSave(() => rejected(409))
  const { user } = open({ handlers: [handler] })
  await openVisual(user)
  const frame = muteFrame()
  act(() => screen.getByTestId('wiki-html-visual-frame').focus())
  fireEvent.click(saveButton())
  frame.respond()
  await waitFor(() => expect(saves).toHaveLength(1))
  const cancel = screen.getByTestId('wiki-html-source-cancel')
  act(() => cancel.focus())
  answer()
  await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
  expect(cancel).toHaveFocus()
})

test('「다시 올리기」가 도는 중에 「편집」해 「저장」을 눌러도 저장 요청을 더 보내지 않는다(WP-3593)', async () => {
  const { saves, handler, answer } = heldSave()
  const { user } = open({ handlers: [handler] })
  await screen.findByTestId('wiki-html-reupload', undefined, { timeout: 45_000 })
  await user.upload(screen.getByTestId('wiki-html-reupload-input'), new File(['<p>새 파일</p>'], 'a.html', { type: 'text/html' }))
  await waitFor(() => expect(saves).toHaveLength(1))
  await openVisual(user)
  expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  await user.click(saveButton())
  expect(screen.getByTestId('wiki-html-visual-guard')).not.toHaveAttribute('inert')
  expect(saves).toHaveLength(1)
  answer()
  await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
})

test('「저장」이 실패하면 막힘이 풀리고 소스가 남는다(WP-3593)', async () => {
  const { saves, handler, answer } = heldSave(() => rejected(409))
  const { user } = open({ handlers: [handler] })
  const source = await editSource(user, '<p>남길 내용</p>')
  await user.click(saveButton())
  await waitFor(() => expect(saves).toHaveLength(1))
  expect(source).toHaveAttribute('readonly')
  answer()
  await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
  expect(source).not.toHaveAttribute('readonly')
  expect(sourceValue()).toContain('<p>남길 내용</p>')
  expect(saveButton()).not.toHaveTextContent('저장 중…')
})

test('저장이 도는 중 「취소」하고 다시 「편집」하면 새 편집은 막히지 않는다(WP-3593)', async () => {
  const { saves, handler, answer } = heldSave()
  // 서버처럼 편집마다 새 세션 표지를 준다 — 늦은 저장 응답을 새 편집과 가리는 기준이다.
  let edits = 0
  const freshToken = http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () =>
    HttpResponse.json({ token: `tok-${++edits}`, lock: MY_LOCK, draft: null }),
  )
  const { user } = open({ handlers: [handler, freshToken] })
  await editSource(user, '<p>버릴 내용</p>')
  await user.click(saveButton())
  await waitFor(() => expect(saves).toHaveLength(1))
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await openVisual(user)
  expect(screen.getByTestId('wiki-html-visual-guard')).not.toHaveAttribute('inert')
  expect(saveButton()).not.toHaveTextContent('저장 중…')
  expect(await toSource(user)).not.toHaveAttribute('readonly')
  answer()
  // 늦은 성공 응답은 새 편집을 닫지 않는다.
  await waitFor(() => expect(saveButton()).not.toHaveAttribute('aria-disabled'))
  expect(screen.getByTestId('wiki-html-source')).not.toHaveAttribute('readonly')
})

// ── 화면을 떠날 때(WP-3523) ────────────────────────────────────────────────

const LEFT_UNSENT_TEXT = '「분기 대시보드」에서 마지막으로 고친 내용이 서버에 남지 않았을 수 있습니다. 필요하면 소스를 복사해 두세요'

/** 화면만 떠난다. */
const leave = () => fireEvent.click(screen.getByRole('button', { name: '떠나기' }))

/** 잠금을 푼 요청들. */
const releases = (calls: LockCall[]) => calls.filter((c) => c.method === 'DELETE')

/** 로그인 흔적을 둔 채(알림은 흔적이 있을 때만 뜬다, 토큰은 비어 있다) 가짜 타이머로 run 을 돌린다. */
async function withSignedIn(run: () => Promise<void>) {
  localStorage.setItem(AUTH_FLAG_KEY, 'true')
  try {
    await withFakeTimers(run)
  } finally {
    localStorage.removeItem(AUTH_FLAG_KEY)
    // 남은 알림이 붙잡은 「저장 안 한 입력」을 다음 테스트에 넘기지 않는다.
    emitIdentityChange()
    toast.dismiss()
  }
}

/** 지금 탭을 닫으면 브라우저가 묻는가. */
function asksBeforeUnload() {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/** 「저장」을 누르고 응답 전에 떠난다 — 신호 응답은 beat, 저장 응답은 answer 를 부를 때 save 로 정한다. */
async function leaveWhileSaving(beat: () => Response, save: () => Response = () => HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4 }))) {
  const hold = deferred()
  let saves = 0
  const view = await editLeavable(beat, [
    http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async () => {
      saves++
      await hold.promise
      return save()
    }),
  ])
  fireEvent.click(screen.getByTestId('wiki-html-source-save'))
  await waitFor(() => expect(saves).toBe(1))
  leave()
  await waitFor(() => expect(view.beats).toHaveLength(1))
  return { ...view, answer: hold.resolve }
}

/** 신호 응답을 reply 로 정해 열고, 편집해 한 번 입력한다. */
async function editLeavable(reply?: (n: number) => Response | Promise<Response>, handlers: RequestHandler[] = []) {
  const { beats, handler } = recordBeats(reply)
  const view = open({ handlers: [handler, ...handlers], leavable: true })
  const source = await editSource(view.user, '<p>마지막 입력</p>')
  return { ...view, beats, typed: source.value }
}

test('떠날 때 마지막 임시 저장이 끊기면 다시 보내 남기고 알리지 않는다', () =>
  withSignedIn(async () => {
    const { beats, typed, lockCalls } = await editLeavable((n) => (n === 0 ? HttpResponse.error() : HttpResponse.json(MY_LOCK)))
    leave()
    await waitFor(() => expect(beats).toHaveLength(1))
    expect(releases(lockCalls)).toHaveLength(0)
    expect(hasUnsavedInput()).toBe(true)
    await advance(HTML_LEAVE_RETRY_MS)
    await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
    expect(beats).toHaveLength(2)
    expect(beats[1].html).toBe(typed)
    expect(beats[1].seq).toBeGreaterThan(beats[0].seq!)
    await advance(1000)
    expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
    expect(hasUnsavedInput()).toBe(false)
    expect(asksBeforeUnload()).toBe(false)
  }))

test('계속 5xx 면 10초 안에 잠금을 풀고, 남지 않았을 수 있다고 알리며 소스를 복사한다', () =>
  withSignedIn(async () => {
    const { typed, lockCalls } = await editLeavable(() => rejected(503))
    leave()
    // 다시 보내는 동안에도, 알림이 떠 있는 동안에도 자동 새로고침·탭 닫기가 내용을 지우지 않게 붙잡는다.
    expect(hasUnsavedInput()).toBe(true)
    expect(asksBeforeUnload()).toBe(true)
    await advance(HTML_EDIT_END_WAIT_MS)
    await waitFor(() => expect(releases(lockCalls)).toEqual([{ method: 'DELETE', query: `?force=false&keepDraft=true&token=${TOKEN}` }]))
    expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    expect(hasUnsavedInput()).toBe(true)
    expect(asksBeforeUnload()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '소스 복사' }))
    expect(await screen.findByText('고치던 소스를 복사했습니다')).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe(typed)
    await waitFor(() => expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument())
    await waitFor(() => expect(hasUnsavedInput()).toBe(false))
    expect(asksBeforeUnload()).toBe(false)
  }))

test('떠날 때 응답이 없으면 10초에 잠금을 풀고 알린다', () =>
  withSignedIn(async () => {
    const hold = deferred()
    try {
      const { beats, lockCalls } = await editLeavable(() => heldBeat(hold))
      leave()
      await advance(HTML_EDIT_END_WAIT_MS - 1000)
      expect(releases(lockCalls)).toHaveLength(0)
      await advance(1100)
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
      expect(beats).toHaveLength(1)
    } finally {
      hold.resolve()
    }
  }))

test.each([
  ['거절(403)되면', () => rejected(403)],
  ['잠금을 잃었으면(mine=false)', () => HttpResponse.json(wikiHtmlLock())],
])('떠날 때 %s 다시 보내지 않고 바로 풀고 알린다', (_, reply) =>
  withSignedIn(async () => {
    const { beats, lockCalls } = await editLeavable(reply)
    leave()
    await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
    expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    await advance(HTML_EDIT_END_WAIT_MS)
    expect(beats).toHaveLength(1)
  }))

test('응답을 기다리던 신호가 떠난 뒤 실패하면 다시 보낸다', () =>
  withSignedIn(async () => {
    const first = deferred()
    try {
      const { beats, lockCalls } = await editLeavable((n) =>
        n === 0 ? first.promise.then(() => HttpResponse.error()) : HttpResponse.json(MY_LOCK),
      )
      await nextBeat(beats, 1)
      leave()
      first.resolve()
      await advance(HTML_LEAVE_RETRY_MS / 2)
      expect(releases(lockCalls)).toHaveLength(0)
      await advance(HTML_LEAVE_RETRY_MS / 2)
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      expect(beats).toHaveLength(2)
      expect(beats[1].html).toBe(beats[0].html)
      expect(beats[1].seq).toBeGreaterThan(beats[0].seq!)
    } finally {
      first.resolve()
    }
  }))

test('고친 것이 이미 남았으면 떠날 때 신호도 알림도 없이 잠금을 푼다', () =>
  withSignedIn(async () => {
    const { beats, lockCalls } = await editLeavable()
    await nextBeat(beats, 1)
    leave()
    await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
    await advance(1000)
    expect(beats).toHaveLength(1)
    expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
  }))

test('로그아웃으로 떠나면 알리지 않는다', () =>
  withFakeTimers(async () => {
    localStorage.removeItem(AUTH_FLAG_KEY)
    const { lockCalls } = await editLeavable(() => rejected(403))
    leave()
    await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
    await advance(1000)
    expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
    expect(hasUnsavedInput()).toBe(false)
  }))

test('떠 있던 알림은 계정이 바뀌면 닫힌다', () =>
  withSignedIn(async () => {
    await editLeavable(() => rejected(403))
    leave()
    expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    expect(hasUnsavedInput()).toBe(true)
    act(() => emitIdentityChange())
    expect(hasUnsavedInput()).toBe(false)
    await waitFor(() => expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument())
  }))

test.each([
  ['mine=false 여', () => HttpResponse.json(wikiHtmlLock())],
  ['거절(403)돼', () => rejected(403)],
])('「저장」 응답 전에 떠나 신호가 %s도 저장이 성공하면 알리지 않는다', (_, beat) =>
  withSignedIn(async () => {
    const { beats, lockCalls, answer } = await leaveWhileSaving(beat)
    try {
      await advance(1000)
      // 저장 결과를 받을 때까지 정하지 않는다.
      expect(releases(lockCalls)).toHaveLength(0)
      expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
      answer()
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      await advance(1000)
      expect(beats).toHaveLength(1)
      expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
      expect(hasUnsavedInput()).toBe(false)
    } finally {
      answer()
    }
  }))

test('「저장」 응답 전에 떠나 신호로 남았어도 저장이 끝난 뒤에 잠금을 푼다', () =>
  withSignedIn(async () => {
    const { lockCalls, answer } = await leaveWhileSaving(() => HttpResponse.json(MY_LOCK), () => rejected(409))
    try {
      await advance(1000)
      expect(releases(lockCalls)).toHaveLength(0)
      answer()
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      await advance(1000)
      // 저장은 거절됐지만 임시 저장본으로 남아 있다.
      expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
    } finally {
      answer()
    }
  }))

test('「저장」 응답 전에 떠난 뒤 저장이 성공하면 신호를 다시 보내지 않고 붙잡기를 푼다', () =>
  withSignedIn(async () => {
    const { beats, lockCalls, answer } = await leaveWhileSaving(() => rejected(503))
    answer()
    await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
    expect(hasUnsavedInput()).toBe(false)
    await advance(HTML_EDIT_END_WAIT_MS)
    expect(beats).toHaveLength(1)
    expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
  }))

test('마지막 신호의 응답을 기다리는 사이 계정이 바뀌면 바로 잠금을 푼다', () =>
  withSignedIn(async () => {
    const hold = deferred()
    try {
      const { beats, lockCalls } = await editLeavable(() => heldBeat(hold))
      leave()
      await waitFor(() => expect(beats).toHaveLength(1))
      act(() => emitIdentityChange())
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      await advance(1000)
      expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
    } finally {
      hold.resolve()
    }
  }))

test('「저장」 응답 전에 떠났는데 저장이 거절되고 신호로도 남지 않았으면 알리고 소스를 복사한다', () =>
  withSignedIn(async () => {
    const { typed, lockCalls, answer } = await leaveWhileSaving(() => HttpResponse.json(wikiHtmlLock()), () => rejected(409))
    answer()
    expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    expect(releases(lockCalls)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '소스 복사' }))
    expect(await screen.findByText('고치던 소스를 복사했습니다')).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe(typed)
  }))

test('「저장」의 응답이 끝내 오지 않으면 10초에 잠금을 풀고 알린다', () =>
  withSignedIn(async () => {
    const { lockCalls, answer } = await leaveWhileSaving(() => HttpResponse.json(wikiHtmlLock()))
    try {
      await advance(HTML_EDIT_END_WAIT_MS - 1000)
      expect(releases(lockCalls)).toHaveLength(0)
      await advance(1100)
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    } finally {
      answer()
    }
  }))

test('「저장」의 결과를 기다리는 사이 계정이 바뀌면 알리지 않고 바로 잠금을 푼다', () =>
  withSignedIn(async () => {
    const { lockCalls, answer } = await leaveWhileSaving(() => HttpResponse.json(wikiHtmlLock()))
    try {
      await advance(1000)
      act(() => emitIdentityChange())
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      await advance(1000)
      expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
    } finally {
      answer()
    }
  }))

test('「저장」 뒤에 더 친 채 저장 응답 전에 떠나 신호가 mine=false 면 더 친 내용을 알리고 복사한다', () =>
  withSignedIn(async () => {
    const hold = deferred()
    try {
      let saves = 0
      const { lockCalls } = await editLeavable(
        () => HttpResponse.json(wikiHtmlLock()),
        [
          http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async () => {
            saves++
            await hold.promise
            return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 4 }))
          }),
        ],
      )
      fireEvent.click(screen.getByTestId('wiki-html-source-save'))
      await waitFor(() => expect(saves).toBe(1))
      setSource('<p>저장 뒤에 더 친 입력</p>')
      leave()
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '소스 복사' }))
      expect(await screen.findByText('고치던 소스를 복사했습니다')).toBeInTheDocument()
      expect(await navigator.clipboard.readText()).toBe('<p>저장 뒤에 더 친 입력</p>')
    } finally {
      hold.resolve()
    }
  }))

test('떠난 뒤 로그인이 만료되면 로그인 화면으로 가는 것을 붙잡지 않는다', () =>
  withSignedIn(async () => {
    await editLeavable(() => rejected(503))
    leave()
    expect(asksBeforeUnload()).toBe(true)
    // api/client 는 로그인 화면으로 보내기 직전에 흔적을 지운다.
    localStorage.removeItem(AUTH_FLAG_KEY)
    expect(asksBeforeUnload()).toBe(false)
    expect(hasUnsavedInput()).toBe(false)
  }))

test('남지 않았다는 알림이 떠 있으면 로그인이 만료돼도 나가기 전에 묻는다', () =>
  withSignedIn(async () => {
    await editLeavable(() => rejected(403))
    leave()
    expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    localStorage.removeItem(AUTH_FLAG_KEY)
    expect(asksBeforeUnload()).toBe(true)
  }))

test('다시 보내기를 기다리는 사이 계정이 바뀌면 더 보내지도 알리지도 않고 바로 잠금을 푼다', () =>
  withSignedIn(async () => {
    const { beats, lockCalls } = await editLeavable(() => rejected(503))
    leave()
    await waitFor(() => expect(beats).toHaveLength(1))
    await advance(HTML_LEAVE_RETRY_MS / 4)
    const changedAt = Date.now()
    act(() => emitIdentityChange())
    expect(hasUnsavedInput()).toBe(false)
    await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
    // 다음 다시 보내기를 기다리지 않았다 — 늦으면 토큰이 비어 잠금 풀기가 거절된다.
    expect(Date.now() - changedAt).toBeLessThan(HTML_LEAVE_RETRY_MS / 2)
    await advance(HTML_EDIT_END_WAIT_MS)
    expect(beats).toHaveLength(1)
    expect(screen.queryByText(LEFT_UNSENT_TEXT)).not.toBeInTheDocument()
  }))

test('「소스 복사」가 실패하면 알림이 남는다', () =>
  withSignedIn(async () => {
    await editLeavable(() => rejected(403))
    leave()
    expect(await screen.findByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    // Clipboard API 와 execCommand 대체 경로를 모두 실패시킨다.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    const execCommand = Object.getOwnPropertyDescriptor(document, 'execCommand')
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false })
    try {
      fireEvent.click(screen.getByRole('button', { name: '소스 복사' }))
      expect(await screen.findByText('복사에 실패했습니다. 직접 선택해 복사하세요.')).toBeInTheDocument()
      await advance(1000)
      expect(screen.getByText(LEFT_UNSENT_TEXT)).toBeInTheDocument()
    } finally {
      writeText.mockRestore()
      if (execCommand) Object.defineProperty(document, 'execCommand', execCommand)
      else Reflect.deleteProperty(document, 'execCommand')
    }
  }))

test('「편집」의 응답이 오기 전에 떠나면 얻은 잠금을 바로 돌려준다(WP-3523)', () =>
  withSignedIn(async () => {
    const hold = deferred()
    let posts = 0
    let pageGets = 0
    const { beats, handler } = recordBeats()
    const { user, lockCalls } = open({
      leavable: true,
      handlers: [
        handler,
        http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, async () => {
          posts++
          await hold.promise
          return HttpResponse.json({ token: TOKEN, lock: MY_LOCK, draft: null })
        }),
        http.get(`/api/v1/wiki/pages/${PAGE_ID}`, () => {
          pageGets++
          return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3 }))
        }),
      ],
    })
    try {
      await screen.findByTestId('wiki-html-frame')
      const getsBeforeEdit = pageGets
      await user.click(screen.getByTestId('wiki-html-mode-edit'))
      await waitFor(() => expect(posts).toBe(1))
      leave()
      hold.resolve()
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      expect(releases(lockCalls)[0].query).toBe(`?force=false&keepDraft=true&token=${TOKEN}`)
      // 떠난 뒤라 원본을 다시 받지 않고, 편집을 시작하지 않아 신호도 없다.
      expect(pageGets).toBe(getsBeforeEdit)
      expect(beats).toHaveLength(0)
    } finally {
      hold.resolve()
    }
  }))

test('「편집」 뒤 원본을 다시 받는 사이 떠나도 잠금을 돌려준다(WP-3523)', () =>
  withSignedIn(async () => {
    const hold = deferred()
    // 화면을 띄울 때의 조회는 바로 답하고, 「편집」 뒤의 조회만 붙잡는다.
    let holding = false
    let heldGets = 0
    const { user, lockCalls } = open({
      leavable: true,
      handlers: [
        http.get(`/api/v1/wiki/pages/${PAGE_ID}`, async () => {
          if (holding) {
            heldGets++
            await hold.promise
          }
          return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3 }))
        }),
      ],
    })
    try {
      await screen.findByTestId('wiki-html-frame')
      holding = true
      await user.click(screen.getByTestId('wiki-html-mode-edit'))
      await waitFor(() => expect(heldGets).toBe(1))
      leave()
      hold.resolve()
      await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      expect(releases(lockCalls)[0].query).toBe(`?force=false&keepDraft=true&token=${TOKEN}`)
    } finally {
      hold.resolve()
    }
  }))

// ── 서버에 남은 저장본과 견주기(WP-3501) ───────────────────────────────────

/** 신호로 남긴 임시 저장본의 시각 T1, 다른 창이 덮은 뒤의 시각 T2. */
const DRAFT_T1 = '2026-11-02T09:01:00Z'
const DRAFT_T2 = '2026-11-02T09:03:00Z'

/** 신호 응답 — draftSavedAt 을 주지 않으면 필드 자체가 없는 옛 서버의 응답이다. */
const beatReply = (lock: WikiHtmlLockStatus, draftSavedAt?: string | null) =>
  HttpResponse.json(draftSavedAt === undefined ? lock : { ...lock, draftSavedAt })

/** 닫지 않음 — 「저장되지 않았다」 띠가 뜨고 소스가 남으며 이어 고칠 수 있다고 알리지 않는다. */
async function expectKeptOpen(text: string) {
  expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
  expect(sourceValue()).toContain(text)
  expect(screen.queryByText(/이어서 고칠 수 있어요/)).not.toBeInTheDocument()
}

/** 닫음 — 이어 고칠 수 있다고 알리고 편집 화면이 사라진다. */
async function expectClosedWithDraft() {
  expect(await screen.findByText(/이어서 고칠 수 있어요/)).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
}

test.each<[string, string | null | undefined, string | null | undefined, boolean]>([
  ['저장본이 지워졌으면(null) 닫지 않는다', DRAFT_T1, null, false],
  ['다른 창이 저장본을 덮었으면(다른 시각) 닫지 않는다', DRAFT_T1, DRAFT_T2, false],
  ['표기만 다른 같은 시각이면 닫는다', DRAFT_T1, '2026-11-02T09:01:00+00:00', true],
  ['마지막 응답에 필드가 없으면(옛 서버) 닫는다', DRAFT_T1, undefined, true],
  ['응답에 필드가 아예 없으면(옛 서버) 닫는다', undefined, undefined, true],
])('남긴 뒤 무입력으로 끝낼 때 mine=false — %s(WP-3501)', (_, keptAt, lastAt, closes) =>
  withFakeTimers(async () => {
    const { beats, handler } = recordBeats((n) => (n === 0 ? beatReply(MY_LOCK, keptAt) : beatReply(wikiHtmlLock(), lastAt)))
    const { user } = open({ handlers: [handler] })
    await editSource(user, '<p>남긴 내용</p>')
    await nextBeat(beats, 1)
    await advance(HTML_EDIT_IDLE_MS)
    if (closes) await expectClosedWithDraft()
    else await expectKeptOpen('<p>남긴 내용</p>')
    // 마지막 신호는 소스 없는 확인 신호다.
    expect(beats).toHaveLength(2)
    expect(beats[1].html).toBeUndefined()
  }))

test('남긴 뒤 다른 창이 편집을 시작했고(SSE) 저장본도 덮었으면 닫지 않는다(WP-3501)', () =>
  withFakeTimers(async () => {
    const { beats, handler } = recordBeats((n) =>
      n === 0 ? beatReply(MY_LOCK, DRAFT_T1) : beatReply(wikiHtmlLock(), DRAFT_T2),
    )
    const { user, queryClient } = open({ handlers: [handler] })
    await editSource(user, '<p>남긴 내용</p>')
    await nextBeat(beats, 1)
    lockedBySse(queryClient, wikiHtmlLock({ locked: true, holderId: 1, holderName: '나', acquiredAt: '2026-11-02T09:05:00Z' }))
    await advance(HTML_EDIT_END_WAIT_MS + 100)
    await expectKeptOpen('<p>남긴 내용</p>')
    expect(beats).toHaveLength(2)
    expect(beats[1].html).toBeUndefined()
  }))

/** 임시 저장본을 「이어 고치기」로 연다. */
async function continueDraft(user: ScreenUser) {
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await user.click(await screen.findByTestId('wiki-html-resume-continue'))
}

test('이어 고치기만 한 뒤 잠금이 풀렸고 저장본이 그대로면 닫는다(WP-3501)', async () => {
  const { beats, handler } = recordBeats(() => beatReply(wikiHtmlLock(), MY_DRAFT.updatedAt))
  const { user } = open({ draft: MY_DRAFT, handlers: [handler] })
  await continueDraft(user)
  await expectClosedWithDraft()
  expect(beats).toHaveLength(1)
})

test('이어 고치기만 한 뒤 잠금이 풀렸고 저장본이 지워졌으면 닫지 않는다(WP-3501)', async () => {
  const { handler } = recordBeats(() => beatReply(wikiHtmlLock(), null))
  const { user } = open({ draft: MY_DRAFT, handlers: [handler] })
  await continueDraft(user)
  expect(await screen.findByTestId('wiki-html-lock-lost')).toBeInTheDocument()
  await toSource(user)
  await expectKeptOpen(MY_DRAFT.html)
})

test('「이어 고치기」를 누르면 간격을 기다리지 않고 소스 없는 신호로 저장본을 넘겨받는다 — 기준 version 이 그대로라 다음 「편집」에도 남의 저장을 알린다(WP-3501)', async () => {
  const { beats, handler } = recordBeats()
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 5 }),
    draft: MY_DRAFT,
    handlers: [handler],
  })
  await continueDraft(user)
  await waitFor(() => expect(beats).toEqual([{ token: TOKEN }]))
})

/** 임시 저장본을 두고 「새로 시작」으로 연다. */
async function startFresh(user: ScreenUser) {
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await user.click(await screen.findByTestId('wiki-html-resume-fresh'))
}

test('「새로 시작」이면 소스 없이 앞 저장본을 이 편집의 것으로 넘겨받는 신호를 바로 한 번 보낸다(WP-3501)', () =>
  withFakeTimers(async () => {
    const { beats, handler } = recordBeats()
    const { user } = open({ draft: MY_DRAFT, handlers: [handler] })
    await startFresh(user)
    await toSource(user)
    await waitFor(() => expect(beats).toEqual([{ token: TOKEN }]))
    // 고치지 않았으면 더 보낼 것이 없다.
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await advance(1000)
    expect(beats).toHaveLength(1)
  }))

test('넘겨받는 신호가 연결 오류면 고치지 않았어도 다음 간격에 소스 없이 다시 보낸다(WP-3501)', () =>
  withFakeTimers(async () => {
    const { beats, handler } = recordBeats((n) => (n === 0 ? HttpResponse.error() : HttpResponse.json(MY_LOCK)))
    const { user } = open({ draft: MY_DRAFT, handlers: [handler] })
    await startFresh(user)
    await waitFor(() => expect(beats).toHaveLength(1))
    await advance(1000)
    await nextBeat(beats, 2)
    expect(beats[1]).toEqual({ token: TOKEN })
  }))

test('넘겨받는 신호가 계속 실패해도 고치지 않은 편집은 무입력이면 닫는다(WP-3501)', () =>
  withFakeTimers(async () => {
    const { handler } = recordBeats(() => HttpResponse.error())
    const { user } = open({ draft: MY_DRAFT, handlers: [handler] })
    await startFresh(user)
    await toSource(user)
    await advance(HTML_EDIT_IDLE_MS)
    await advance(1000)
    expect(await screen.findByText(/입력이 10분 동안 없어 편집을 마쳤습니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-source')).not.toBeInTheDocument()
    expect(screen.queryByText(/서버에 남기지 못해/)).not.toBeInTheDocument()
  }))

test('남은 저장본이 원본과 같아 묻지 않고 시작해도 넘겨받는 신호를 보낸다(WP-3501)', async () => {
  const { beats, handler } = recordBeats()
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, html: MY_DRAFT.html }),
    draft: MY_DRAFT,
    handlers: [handler],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await waitFor(() => expect(beats).toEqual([{ token: TOKEN }]))
  expect(screen.queryByTestId('wiki-html-resume-dialog')).not.toBeInTheDocument()
})

test('임시 저장본 없이 시작한 편집은 넘겨받는 신호를 보내지 않는다(WP-3501)', () =>
  withFakeTimers(async () => {
    const { beats, handler } = recordBeats()
    const { user } = open({ handlers: [handler] })
    await user.click(await screen.findByTestId('wiki-html-mode-edit'))
    await toSource(user)
    await advance(HTML_EDIT_HEARTBEAT_MS)
    await advance(1000)
    expect(beats).toEqual([])
  }))

test('이어 고친 뒤 더 고쳐도 신호는 처음 기준 version, 「저장」은 지금 version 을 싣는다(WP-3501)', () =>
  withFakeTimers(async () => {
    const { beats, handler } = recordBeats()
    const saves: unknown[] = []
    const { user } = open({
      detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 5 }),
      draft: { ...MY_DRAFT, pageChangedSince: true },
      handlers: [
        handler,
        http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, async ({ request }) => {
          saves.push(await request.json())
          return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 6 }))
        }),
      ],
    })
    await continueDraft(user)
    await waitFor(() => expect(beats).toHaveLength(1))
    await toSource(user)
    setSource('<p>더 고침</p>')
    await nextBeat(beats, 2)
    expect(beats[1]).toMatchObject({ html: '<p>더 고침</p>', baseVersion: 3 })
    await user.click(screen.getByTestId('wiki-html-source-save'))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0]).toMatchObject({ html: '<p>더 고침</p>', version: 5 })
  }))

test('이어 고치기 직후 신호가 연결 오류면 다음 간격에 다시 보낸다(WP-3501)', () =>
  withFakeTimers(async () => {
    const { beats, handler } = recordBeats((n) => (n === 0 ? HttpResponse.error() : HttpResponse.json(MY_LOCK)))
    const { user } = open({ draft: MY_DRAFT, handlers: [handler] })
    await continueDraft(user)
    await waitFor(() => expect(beats).toHaveLength(1))
    await advance(1000)
    await nextBeat(beats, 2)
    expect(beats[1]).toEqual({ token: TOKEN })
  }))

test.each([
  ['잠금 얻기가', 'lock'],
  ['원본 다시 받기가', 'page'],
])('「편집」을 누르고 떠난 뒤 %s 실패해도 다른 화면에 알리지 않는다(WP-3523)', (_, failing) =>
  withSignedIn(async () => {
    const hold = deferred()
    let holding = false
    let held = 0
    const answer = async (kind: string, ok: () => Response) => {
      if (!holding || kind !== failing) return ok()
      held++
      await hold.promise
      return rejected(503)
    }
    const { user, lockCalls } = open({
      leavable: true,
      handlers: [
        http.get(`/api/v1/wiki/pages/${PAGE_ID}`, () => answer('page', () => HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3 })))),
        http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => answer('lock', () => HttpResponse.json({ token: TOKEN, lock: MY_LOCK, draft: null }))),
      ],
    })
    try {
      await screen.findByTestId('wiki-html-frame')
      holding = true
      await user.click(screen.getByTestId('wiki-html-mode-edit'))
      await waitFor(() => expect(held).toBe(1))
      leave()
      hold.resolve()
      if (failing === 'page') await waitFor(() => expect(releases(lockCalls)).toHaveLength(1))
      await advance(1000)
      expect(document.querySelector('[data-sonner-toast]')).toBeNull()
    } finally {
      hold.resolve()
    }
  }))

// 지워졌거나 볼 수 없게 된 문서(WP-3636) — 상세 다시 받기가 404·403 이면 문서 대신 안내를 둔다.

/** 상세 GET 의 응답을 도중에 바꾼다 — reply(status) 뒤 다시 받으면 그 상태로 답한다. */
function switchableDetail() {
  let status = 200
  const handler = http.get(`/api/v1/wiki/pages/${PAGE_ID}`, () =>
    status === 200 ? HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3 })) : rejected(status),
  )
  const reply = (next: number) => {
    status = next
  }
  return { handler, reply }
}

/** 404 안내가 묻는 공유 조회(WP-987) — 덮는 공유가 없다. asked 는 물은 횟수. */
function noShareEntry() {
  const calls = { asked: 0 }
  const handler = http.get(`/api/v1/wiki/pages/${PAGE_ID}/entry`, () => {
    calls.asked++
    return rejected(404)
  })
  return { handler, calls }
}

/** 다른 사람이 이 문서를 지웠다는 알림(SSE)을 받는다. */
const receiveDeleted = (queryClient: QueryClient) =>
  act(() => handleWikiEvent(queryClient, 'wiki.page.deleted', { spaceId: 1, pageId: PAGE_ID }))

const refetchDetail = (queryClient: QueryClient) => act(() => queryClient.invalidateQueries({ queryKey: wikiKeys.page(PAGE_ID) }))

/** 상세 다시 받기가 실패로 끝날 때까지 기다린다. */
const detailFailed = (queryClient: QueryClient) =>
  waitFor(() => expect(queryClient.getQueryState(wikiKeys.page(PAGE_ID))?.status).toBe('error'))

async function expectUnavailable() {
  expect(await screen.findByTestId('wiki-page-unavailable')).toHaveTextContent('페이지를 불러올 수 없습니다')
  expect(screen.queryByTestId('wiki-html-document')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-frame')).not.toBeInTheDocument()
  expect(screen.queryByTestId('wiki-html-mode-edit')).not.toBeInTheDocument()
}

test('보던 HTML 문서가 지워지면 문서와 단추 대신 안내를 보인다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { queryClient } = open({ handlers: [detail.handler, noShareEntry().handler] })
  await screen.findByTestId('wiki-html-frame')
  detail.reply(404)
  receiveDeleted(queryClient)
  await expectUnavailable()
})

test('볼 권한이 없어지면(403) 공유를 묻지 않고 안내를 보인다(WP-3636)', async () => {
  const detail = switchableDetail()
  const entry = noShareEntry()
  const { queryClient } = open({ handlers: [detail.handler, entry.handler] })
  await screen.findByTestId('wiki-html-frame')
  detail.reply(403)
  await refetchDetail(queryClient)
  await expectUnavailable()
  expect(entry.calls.asked).toBe(0)
})

test('다시 받기가 서버 오류면 문서를 그대로 둔다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { queryClient } = open({ handlers: [detail.handler] })
  await screen.findByTestId('wiki-html-frame')
  detail.reply(500)
  await refetchDetail(queryClient)
  await detailFailed(queryClient)
  expect(screen.getByTestId('wiki-html-frame')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-page-unavailable')).not.toBeInTheDocument()
})

test('지워졌다가 되살아나 다시 받아지면 문서가 돌아온다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { queryClient } = open({ handlers: [detail.handler, noShareEntry().handler] })
  await screen.findByTestId('wiki-html-frame')
  detail.reply(404)
  receiveDeleted(queryClient)
  await expectUnavailable()
  detail.reply(200)
  await refetchDetail(queryClient)
  expect(await screen.findByTestId('wiki-html-frame')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-page-unavailable')).not.toBeInTheDocument()
})

test('편집 중에 지워지면 고치던 소스를 남기고, 취소하면 안내로 바뀐다(WP-3636)', async () => {
  const detail = switchableDetail()
  const release = vi.fn(() => rejected(404))
  const { user, queryClient } = open({
    handlers: [detail.handler, noShareEntry().handler, http.delete(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, release)],
  })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await toSource(user)
  setSource('<p>고치던 글</p>')
  detail.reply(404)
  receiveDeleted(queryClient)
  // 신호가 거절되기를 기다리지 않고 바로 저장되지 않는다고 알린다.
  expect(await screen.findByTestId('wiki-html-access-lost')).toHaveTextContent(ACCESS_LOST_TEXT)
  expect(sourceValue()).toBe('<p>고치던 글</p>')
  expect(screen.queryByTestId('wiki-page-unavailable')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await expectUnavailable()
  // 지워진 문서의 잠금 풀기도 거절되지만 편집은 끝났으니 실패로 알리지 않는다.
  await waitFor(() => expect(release).toHaveBeenCalledTimes(1))
  await settleAbsence()
  expect(screen.queryByText('편집을 취소하지 못했습니다')).not.toBeInTheDocument()
  expect(screen.queryByText('접근할 수 없습니다')).not.toBeInTheDocument()
})

test('저장이 거절돼 볼 수 없게 된 것을 알았으면, 취소한 뒤 옛 문서 대신 안내를 보인다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { user } = open({ handlers: [detail.handler, http.put(`/api/v1/wiki/pages/${PAGE_ID}/html`, () => rejected(403))] })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await toSource(user)
  setSource('<p>고치던 글</p>')
  detail.reply(403)
  await user.click(screen.getByTestId('wiki-html-source-save'))
  await screen.findByTestId('wiki-html-access-lost')
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await expectUnavailable()
})

test('이어 고칠지 묻는 동안 지워지면 창을 그대로 둔다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { user, queryClient } = open({ draft: MY_DRAFT, handlers: [detail.handler] })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-resume-dialog')
  detail.reply(404)
  receiveDeleted(queryClient)
  await detailFailed(queryClient)
  expect(screen.getByTestId('wiki-html-resume-dialog')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-page-unavailable')).not.toBeInTheDocument()
})

test('삭제 알림을 놓쳤어도 「편집」이 404 로 거절되면 안내로 바뀐다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { user } = open({
    handlers: [detail.handler, noShareEntry().handler, http.post(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, () => rejected(404))],
  })
  await screen.findByTestId('wiki-html-frame')
  detail.reply(404)
  await user.click(screen.getByTestId('wiki-html-mode-edit'))
  await expectUnavailable()
})

test('안내가 뜬 뒤 다시 받기가 서버 오류여도 문서가 되살아나지 않고, 성공해야 돌아온다(WP-3636)', async () => {
  const detail = switchableDetail()
  const entry = noShareEntry()
  const { queryClient } = open({ handlers: [detail.handler, entry.handler] })
  await screen.findByTestId('wiki-html-frame')
  detail.reply(404)
  receiveDeleted(queryClient)
  await expectUnavailable()
  // 다시 연결될 때의 따라잡기처럼 상세를 또 받는데 서버가 잠깐 실패한다 — 안내의 종류(공유를 물은 404)도 그대로라 다시 묻지 않는다.
  detail.reply(500)
  await refetchDetail(queryClient)
  await waitFor(() => expect(queryClient.getQueryState(wikiKeys.page(PAGE_ID))?.error).toMatchObject({ response: { status: 500 } }))
  await expectUnavailable()
  expect(entry.calls.asked).toBe(1)
  detail.reply(200)
  await refetchDetail(queryClient)
  expect(await screen.findByTestId('wiki-html-frame')).toBeInTheDocument()
})

test('편집 중에 지워진 뒤 다시 받기가 서버 오류여도 취소하면 안내로 바뀐다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { user, queryClient } = open({ handlers: [detail.handler, noShareEntry().handler] })
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await toSource(user)
  detail.reply(404)
  receiveDeleted(queryClient)
  await detailFailed(queryClient)
  detail.reply(500)
  await refetchDetail(queryClient)
  await waitFor(() => expect(queryClient.getQueryState(wikiKeys.page(PAGE_ID))?.error).toMatchObject({ response: { status: 500 } }))
  await user.click(screen.getByTestId('wiki-html-source-cancel'))
  await expectUnavailable()
})

// 스페이스가 통째로 지워지면 노트별 삭제 알림은 오지 않는다 — 스페이스 삭제 알림 하나로 그 안의 문서가 안내로 바뀐다.
test('보던 HTML 문서의 스페이스가 지워지면 안내로 바뀐다(WP-3636)', async () => {
  const detail = switchableDetail()
  const { queryClient } = open({ handlers: [detail.handler, noShareEntry().handler] })
  await screen.findByTestId('wiki-html-frame')
  detail.reply(404)
  act(() => handleResourceEvent(queryClient, { resource: 'wiki-space', op: 'deleted', spaceId: 1 }))
  await expectUnavailable()
})

/** 사이드바처럼 페이지 옆에서 이 문서(또는 스페이스)를 지우는 단추. */
function DeleteButtons() {
  const deletePage = useDeletePage(1)
  const deleteSpace = useDeleteSpace()
  return (
    <>
      <button type="button" onClick={() => deletePage.mutate(PAGE_ID)}>
        문서 지우기
      </button>
      <button type="button" onClick={() => deleteSpace.mutate(1)}>
        스페이스 지우기
      </button>
    </>
  )
}

// 삭제 알림(SSE)은 삭제 응답·화면 이동보다 먼저 올 수 있다 — 지운 본인에게 「불러올 수 없습니다」가 비치면 실패한 것처럼 보인다.
test.each([
  { button: '문서 지우기', path: `/api/v1/wiki/pages/${PAGE_ID}`, receive: receiveDeleted },
  {
    button: '스페이스 지우기',
    path: '/api/v1/wiki/spaces/1',
    receive: (queryClient: QueryClient) =>
      act(() => handleResourceEvent(queryClient, { resource: 'wiki-space', op: 'deleted', spaceId: 1 })),
  },
])('내가 「$button」 하는 동안에는 삭제 알림이 먼저 와도 안내를 그리지 않고, 끝나면 그린다(WP-3636)', async ({ button, path, receive }) => {
  const detail = switchableDetail()
  const entry = noShareEntry()
  const hold = createGate()
  const { user, queryClient } = open({
    beside: <DeleteButtons />,
    handlers: [
      detail.handler,
      entry.handler,
      http.delete(path, async () => {
        await hold.opened
        return rejected(500)
      }),
    ],
  })
  try {
    await screen.findByTestId('wiki-html-frame')
    await user.click(screen.getByRole('button', { name: button }))
    detail.reply(404)
    receive(queryClient)
    await detailFailed(queryClient)
    await settleAbsence()
    expect(screen.getByTestId('wiki-html-frame')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-page-unavailable')).not.toBeInTheDocument()
    expect(entry.calls.asked).toBe(0)
    // 지우기가 끝났는데도 이 화면에 남아 있으면 안내를 막지 않는다.
    hold.release()
    await expectUnavailable()
  } finally {
    hold.release()
  }
})

test('편집 중인 문서를 내가 지우면 편집 세션을 끝내, 떠날 때 지운 문서에 임시 저장을 보내지 않는다(WP-3636)', async () => {
  const detail = switchableDetail()
  const hold = createGate()
  const beats = vi.fn(() => rejected(404))
  const { user, queryClient } = open({
    leavable: true,
    beside: <DeleteButtons />,
    handlers: [
      detail.handler,
      noShareEntry().handler,
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/html-lock`, beats),
      http.delete(`/api/v1/wiki/pages/${PAGE_ID}`, async () => {
        await hold.opened
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  try {
    await user.click(await screen.findByTestId('wiki-html-mode-edit'))
    await toSource(user)
    setSource('<p>고치던 글</p>')
    await user.click(screen.getByRole('button', { name: '문서 지우기' }))
    detail.reply(404)
    receiveDeleted(queryClient)
    expect(await screen.findByTestId('wiki-html-access-lost')).toBeInTheDocument()
    leave()
    await settleAbsence()
    expect(beats).not.toHaveBeenCalled()
  } finally {
    hold.release()
  }
})

// ── 좁은 머리 줄의 페이지 메뉴(WP-3644) ─────────────────────────────────────

/** 「페이지 메뉴」를 연다. */
async function openHeaderMenu(user: ScreenUser) {
  await user.click(await screen.findByRole('button', { name: '페이지 메뉴' }))
  return screen.findByRole('menu')
}

/** 머리 줄에서 메뉴로 옮기는 단추들 — 메뉴 항목이 같은 testid 를 쓴다. */
const MOVED_TO_MENU = ['wiki-html-edit-lock-toggle', 'wiki-html-reupload', 'wiki-html-download', 'wiki-share-button', 'wiki-html-history']

test('compact 머리 줄은 보기 방식만 남기고 나머지 단추를 「페이지 메뉴」로 옮긴다(WP-3644)', async () => {
  headerTier.value = 'compact'
  const { user } = open()
  await screen.findByTestId('wiki-html-frame')
  expect(await screen.findByTestId('wiki-html-mode')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-menu')).toHaveAccessibleName('페이지 메뉴')
  for (const id of MOVED_TO_MENU) expect(screen.queryByTestId(id)).not.toBeInTheDocument()
  const menu = await openHeaderMenu(user)
  for (const id of MOVED_TO_MENU) expect(within(menu).getByTestId(id)).toBeInTheDocument()
  expect(within(menu).queryByRole('menuitemradio')).not.toBeInTheDocument()
  expect(within(menu).getByRole('menuitemcheckbox', { name: '수정 잠금' })).toHaveAttribute('aria-checked', 'false')
})

test.each([
  [{ shared: true }, 'wiki-page-shared-badge', '공유 중'],
  [{ shareExpired: true }, 'wiki-page-share-expired-badge', '공유 만료'],
])('compact 머리 줄은 「공유」를 메뉴로 옮겨도 공유 상태 표식을 남긴다(%o, WP-3644)', async (state, testId, name) => {
  headerTier.value = 'compact'
  open({ detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...state }) })
  expect(await screen.findByTestId(testId)).toHaveTextContent(name)
})

test('full 머리 줄에는 「페이지 메뉴」가 없다(WP-3644)', async () => {
  open()
  await screen.findByTestId('wiki-html-download')
  expect(screen.queryByTestId('wiki-html-menu')).not.toBeInTheDocument()
})

test('compact 메뉴의 「수정 잠금」은 잠금을 바꾸고 메뉴를 닫지 않는다(WP-3644)', async () => {
  headerTier.value = 'compact'
  const bodies: unknown[] = []
  let lockedNow = false
  const { user } = open({
    detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...(lockedNow ? EDIT_LOCKED : {}) }),
    handlers: [
      http.put(`/api/v1/wiki/pages/${PAGE_ID}/edit-lock`, async ({ request }) => {
        bodies.push(await request.json())
        lockedNow = true
        return HttpResponse.json(wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...EDIT_LOCKED }))
      }),
    ],
  })
  await screen.findByTestId('wiki-html-frame')
  await openHeaderMenu(user)
  await user.click(screen.getByTestId('wiki-html-edit-lock-toggle'))
  await waitFor(() => expect(bodies).toEqual([{ locked: true }]))
  await waitFor(() => expect(screen.getByTestId('wiki-html-edit-lock-toggle')).toHaveAttribute('aria-checked', 'true'))
  expect(screen.getByRole('menu')).toBeInTheDocument()
})

test('narrow 머리 줄은 보기·편집·소스를 메뉴의 단일 선택으로 두고, 「편집」을 누르면 편집이 시작된다(WP-3644)', async () => {
  headerTier.value = 'narrow'
  const { user, lockCalls } = open()
  await screen.findByTestId('wiki-html-frame')
  await screen.findByTestId('wiki-html-menu')
  expect(screen.queryByTestId('wiki-html-mode')).not.toBeInTheDocument()
  const menu = await openHeaderMenu(user)
  const radios = within(menu).getAllByRole('menuitemradio')
  expect(radios.map((r) => r.getAttribute('data-testid'))).toEqual(['wiki-html-mode-view', 'wiki-html-mode-edit', 'wiki-html-mode-source'])
  expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
  // 메뉴 맨 위에 있다.
  expect(menu.querySelector('[role^="menuitem"]')).toBe(radios[0])
  await user.click(radios[1])
  expect(await screen.findByTestId('wiki-html-source-save')).toBeInTheDocument()
  expect(screen.getByTestId('wiki-html-source-cancel')).toBeInTheDocument()
  expect(lockCalls).toEqual([{ method: 'POST' }])
  // 편집 중에는 「편집」이 지금 방식이고 「보기」는 막힌다.
  await openHeaderMenu(user)
  expect(screen.getByTestId('wiki-html-mode-edit')).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByTestId('wiki-html-mode-view')).toHaveAttribute('aria-disabled', 'true')
})

test('narrow + 수정 잠금이면 메뉴의 편집·다시 올리기가 막히고 까닭이 보인다(WP-3644)', async () => {
  headerTier.value = 'narrow'
  const { user } = open({ detail: () => wikiHtmlPageDetail({ id: PAGE_ID, version: 3, ...EDIT_LOCKED }) })
  await screen.findByTestId('wiki-html-frame')
  await openHeaderMenu(user)
  for (const id of ['wiki-html-reupload', 'wiki-html-mode-edit']) {
    const item = screen.getByTestId(id)
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveTextContent(EDIT_LOCKED_REASON)
    expect(item).toHaveAttribute('aria-description', EDIT_LOCKED_REASON)
  }
})

test('narrow + VIEWER 의 메뉴에는 소스·원본 내려받기·버전 기록만 있고 원본을 내려받는다(WP-3644)', async () => {
  headerTier.value = 'narrow'
  const spy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:html')
  // jsdom 은 download 속성을 몰라 누르면 이동을 시도해 뒤 테스트의 페이지 조회가 깨진다 — 누름은 흘려버린다.
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  try {
    const { user } = open({ role: 'VIEWER' })
    await screen.findByTestId('wiki-html-frame')
    await openHeaderMenu(user)
    for (const id of ['wiki-html-mode-edit', 'wiki-html-edit-lock-toggle', 'wiki-html-reupload', 'wiki-share-button']) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument()
    }
    expect(screen.getByTestId('wiki-html-mode-source')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-history')).toBeInTheDocument()
    await user.click(screen.getByTestId('wiki-html-download'))
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
  } finally {
    spy.mockRestore()
    clickSpy.mockRestore()
  }
})

/** 편집 단추의 글자 칸 — 접힌 단추는 글자를 지우지 않고 화면에서만 감춘다(sr-only). */
const labelOf = (testId: string, text: string) => within(screen.getByTestId(testId)).getByText(text)

test('narrow 머리 줄의 「취소」·「저장」은 아이콘만 보이고 접근 이름은 남는다(WP-3644)', async () => {
  headerTier.value = 'narrow'
  const { user } = open()
  await screen.findByTestId('wiki-html-frame')
  await openHeaderMenu(user)
  await user.click(screen.getByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-source-save')
  for (const [id, name] of [['wiki-html-source-cancel', '취소'], ['wiki-html-source-save', '저장']]) {
    expect(screen.getByTestId(id)).toHaveAccessibleName(name)
    expect(labelOf(id, name)).toHaveClass('sr-only')
    expect(screen.getByTestId(id).querySelector('svg')).not.toBeNull()
  }
})

test.each(['full', 'compact'] as const)('%s 머리 줄의 「취소」·「저장」은 글자를 보인다(WP-3644)', async (tier) => {
  headerTier.value = tier
  const { user } = open()
  await user.click(await screen.findByTestId('wiki-html-mode-edit'))
  await screen.findByTestId('wiki-html-source-save')
  expect(labelOf('wiki-html-source-cancel', '취소')).not.toHaveClass('sr-only')
  expect(labelOf('wiki-html-source-save', '저장')).not.toHaveClass('sr-only')
  // 「취소」의 X 는 접힌 때만 있다.
  expect(screen.getByTestId('wiki-html-source-cancel').querySelector('svg')).toBeNull()
})
