// 모바일 메일 작성(WP-583) — 페이지 테스트(WP-971).
// 회신·전달 제목, 쓴 내용이 없을 때 ✕ 가 바로 닫는 것, 받는사람만 고쳐도 ✕ 가 임시저장하는 것은
// 브라우저 없이 판정되므로 e2e/pages/mobile/mail-compose-mobile.spec.ts 에서 옮겼다.
// 시스템 뒤로가기로 닫기(빈 작성 → 그냥 닫힘, 쓴 내용 → 임시저장 뒤 닫힘)와 새 메일 AI 초안의 하단 툴바 진입은 WP-2432 에서 옮겼다 —
// jsdom 은 BrowserRouter 의 세션 히스토리(history.back·history.state)를 브라우저처럼 움직인다.
// 화면 전체 덮기·서식 줄 위치·44px(@layout), 발송 배선 1건(@wiring)은 E2E 에 남는다.
// 앱 셸을 보지 않으므로 메일 모듈과 작성 도크만 renderScreen 으로 띄운다(WP-1002).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderMobileMail } from '@/test/kits/mobile/mobileMail'
import { settleAbsence } from '@/test/nextFrames'
import { mockViewport } from '@/test/viewport'

import { detail, mailAccount, summary } from '../../../e2e/factories/mail.factory'

// 모바일(iPhone 13·터치) — 파일 안 첫 렌더 전에 한 번.
mockViewport()

/** 받은편지함·메일 10 상세 — 임시저장 POST 본문은 drafts 에, 받는사람 연락처 검색어는 contactQueries 에 쌓는다. */
function mailApi({ aiEnabled = false, aiDraftGate }: { aiEnabled?: boolean; aiDraftGate?: Promise<void> } = {}) {
  const drafts: unknown[] = []
  const aiDrafts: unknown[] = []
  const contactQueries: string[] = []
  const handlers = [
    http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount({ aiEnabled })])),
    // 새 메일 AI 초안(compose-draft) — 요청 본문을 aiDrafts 에 쌓고, 바로 응답한다.
    http.post('/api/v1/mail/accounts/1/compose-draft', async ({ request }) => {
      aiDrafts.push(await request.json())
      // aiDraftGate 를 주면 풀릴 때까지 응답을 붙잡는다 — 생성 중 상태를 결정적으로 본다.
      if (aiDraftGate) await aiDraftGate
      return HttpResponse.json({ subject: '회의 변경 요청', body: '안녕하세요.\n\n목요일로 옮겨도 될까요?' })
    }),
    http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary()])),
    http.get('/api/v1/mail/messages/10', () => HttpResponse.json(detail())),
    // 화면이 함께 부르는 부가 조회 — 이 테스트는 보지 않으므로 빈 값·없음으로 둔다.
    http.get('/api/v1/mail/accounts/1/unread-counts', () =>
      HttpResponse.json({ classificationActive: false, inbox: 0, byCategory: {}, needsReply: 0 }),
    ),
    http.get('/api/v1/mail/messages/10/summary', () => new HttpResponse(null, { status: 404 })),
    http.get('/api/v1/mail/recent-recipients', () => HttpResponse.json([])),
    // 받는사람 칸에 글자가 들어가면(디바운스 뒤) 연락처 후보를 찾는다 — 빠뜨리면 부하가 클 때 이 조회가 테스트 안에 도착해
    // 「핸들러 없는 요청」으로 실패했다(WP-1174).
    http.get('/api/v1/contacts', ({ request }) => {
      contactQueries.push(new URL(request.url).searchParams.get('search') ?? '')
      return HttpResponse.json({ items: [], nextCursor: null, hasMore: false })
    }),
    http.post('/api/v1/mail/drafts', async ({ request }) => {
      drafts.push(await request.json())
      return HttpResponse.json({ id: 900 })
    }),
  ]
  return { handlers, drafts, aiDrafts, contactQueries }
}

/** 받은편지함에서 메일 10 을 열고 회신/전달 버튼이 뜰 때까지 기다린다. */
async function openMail() {
  const api = mailApi()
  const page = renderMobileMail('/mail/1', { handlers: api.handlers })
  await page.user.click(await screen.findByTestId('mail-row-10'))
  await screen.findByTestId('mail-reply')
  return { ...page, api }
}

// 회신 작성 화면은 제목이 「회신」이고 원문 인용이 붙는다. 아무것도 안 고쳤으면 ✕ 는 묻거나 저장하지 않고 닫는다.
test('회신은 제목이 「회신」, 쓴 내용이 없으면 ✕ 로 바로 닫는다', async () => {
  const { user, api } = await openMail()
  await user.click(screen.getByTestId('mail-reply'))
  const dock = await screen.findByTestId('mail-compose-dock')
  expect(within(dock).getByRole('heading', { name: '회신' })).toBeInTheDocument()
  expect(within(dock).getByTestId('mail-compose-quote')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  // 임시저장은 닫은 뒤 비동기로 나간다 — 「안 나간다」는 잠깐 기다려야 판정된다(부재 확인이라 조건 대기로 못 바꾼다).
  await settleAbsence(300)
  expect(api.drafts).toEqual([])
})

// 받는사람 칩만 바꿔도 「쓴 내용」으로 봐야 한다 — 놓치면 ✕ 가 고친 주소를 말없이 버린다.
test('받는사람만 고쳐도 쓴 내용으로 본다 — ✕ 가 임시저장한다', async () => {
  const { user, api } = await openMail()
  await user.click(screen.getByTestId('mail-reply'))
  await user.click(await screen.findByRole('button', { name: 'alice@example.com 빼기' }))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('other@test.local')
  // 후보 조회가 나간 뒤에 닫는다 — 사람이 후보를 보고 닫는 흐름이고, 조회가 이 테스트 안에서 끝나 다음 테스트로 새지 않는다.
  await waitFor(() => expect(api.contactQueries).toContain('other@test.local'))
  await user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  await waitFor(() => expect(api.drafts).toHaveLength(1))
  expect(api.drafts[0]).toMatchObject({ to: ['other@test.local'] })
})

// 전달 작성 화면의 제목은 「전달」 — 모바일 상단 바가 새 메일/회신/전달을 구분하는 유일한 표시다.
test('전달은 제목이 「전달」이다', async () => {
  const { user } = await openMail()
  await user.click(screen.getByTestId('mail-forward'))
  const dock = await screen.findByTestId('mail-compose-dock')
  expect(within(dock).getByRole('heading', { name: '전달' })).toBeInTheDocument()
})

// 시스템 뒤로가기(history.back)는 작성 화면만 닫는다 — 쓴 내용이 없으면 묻거나 저장하지 않고, 보던 메일(주소)에 머문다.
test('쓴 내용이 없으면 시스템 뒤로가기는 작성 화면만 닫고 보던 메일에 머문다', async () => {
  const { user, api } = await openMail()
  const url = window.location.href
  await user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-dock')
  act(() => window.history.back())
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  expect(window.location.href).toBe(url)
  expect(screen.getByTestId('mail-reply')).toBeInTheDocument()
  // 부재 확인 — 저장 요청은 닫은 뒤 비동기로 나가므로 잠깐 기다려야 판정된다.
  await settleAbsence(300)
  expect(api.drafts).toEqual([])
})

test('쓴 내용이 있으면 시스템 뒤로가기는 임시저장한 뒤 닫고, 보던 메일에 머물며 작성 표식이 남지 않는다(WP-577)', async () => {
  const { user, api } = await openMail()
  const url = window.location.href
  await user.click(screen.getByTestId('mail-reply'))
  await user.click(await screen.findByTestId('mail-composer-body'))
  await user.keyboard('길게 쓴 답장')
  act(() => window.history.back())
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  await waitFor(() => expect(api.drafts).toHaveLength(1))
  expect(api.drafts[0]).toMatchObject({ mode: 'reply', sourceMessageId: 10 })
  expect((api.drafts[0] as { bodyText: string }).bodyText).toContain('길게 쓴 답장')
  expect(await screen.findByText('임시보관함에 저장했습니다')).toBeInTheDocument()
  expect(window.location.href).toBe(url)
  expect(screen.getByTestId('mail-reply')).toBeInTheDocument()
  // 다음 뒤로가기가 헛돌지 않게 표식도 남지 않는다.
  expect(JSON.stringify(window.history.state?.usr ?? null)).not.toContain('mailCompose')
})

// 새 메일 AI 초안 — 모바일은 칩이 아니라 화면 맨 아래 서식 툴바의 「AI로 쓰기」로 연다. 생성 중엔 상단 보내기가 막히고, 끝나면 본문·제목이 채워진다.
test('새 메일 AI 초안 — 하단 툴바에서 열어 생성하면 payload 대로 요청하고 본문·제목이 채워진다', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const api = mailApi({ aiEnabled: true, aiDraftGate: gate })
  const { user } = renderMobileMail('/mail/1', { handlers: api.handlers })
  await user.click(await screen.findByTestId('mobile-sidebar-trigger'))
  await user.click(await screen.findByTestId('mail-compose-new'))
  const dock = await screen.findByTestId('mail-compose-dock')
  await user.click(within(dock).getByTestId('mail-compose-to'))
  await user.paste('jihoon@example.com')
  await user.click(within(within(dock).getByTestId('mail-composer-toolbar')).getByTestId('mail-ai-compose-open'))
  fireEvent.change(await screen.findByTestId('mail-ai-compose-instruction'), { target: { value: '회의를 목요일로 옮기자고 요청' } })
  await user.click(screen.getByTestId('mail-ai-compose-generate'))
  await waitFor(() => expect(api.aiDrafts).toHaveLength(1))
  expect(api.aiDrafts[0]).toEqual({ instruction: '회의를 목요일로 옮기자고 요청', to: ['jihoon@example.com'], cc: [], subject: null })
  // 응답이 붙잡힌 동안은 생성 중 — 표시가 보이고 상단 보내기는 막혀 있다.
  expect(await screen.findByTestId('mail-ai-compose-generating')).toBeInTheDocument()
  expect(screen.getByTestId('mail-compose-send')).toBeDisabled()
  release()
  await waitFor(() =>
    expect(Array.from(screen.getByTestId('mail-composer-body').querySelectorAll('p')).map((p) => p.textContent)).toEqual([
      '안녕하세요.',
      '',
      '목요일로 옮겨도 될까요?',
    ]),
  )
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('회의 변경 요청')
  expect(screen.getByTestId('mail-ai-compose-bar')).toBeInTheDocument()
  expect(screen.getByTestId('mail-compose-send')).toBeEnabled()
})
