// 모바일 AI 시트(WP-191) — 페이지 테스트(WP-981).
// 탭바 ✦ 칸의 열림 상태(aria-expanded·토글)와 보던 탭 강조 유지, 탭 루트 목록에서 연 시트의 화면 참고 칩 문구(없는 화면 포함)는
// 브라우저 없이 판정되므로 e2e/pages/mobile/ai-sheet.spec.ts 에서 옮겼다. WP-2432: 진입 버튼 ✦(탭바·채팅방 헤더)의 생성 중·완료 점·해제도
// 열린 통합 SSE 에 프레임을 밀어 넣는 판정이라 옮겼다. 시트 위치·키보드·애니메이션(CSS)·겹침(@layout), 끌어 닫기·터치 스크롤(@input)은 E2E 에 남는다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { ask, fillInput, liveChat, msg, sendButton, sessionItem, settle, summary, TITLE_A, TITLE_B, TITLE_C } from '@/test/kits/ai/testkit-b2a'
import { renderMobile } from '@/test/kits/mobile/shell'
import { controlOnline } from '@/test/offline'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import { mockViewport } from '@/test/viewport'

import { wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'

mockViewport()
// 끊는 테스트가 있어, 테스트가 끝날 때마다 다시 연결한다.
const { goOffline, goOnline } = controlOnline()

/** path 를 열고 탭바 ✦ 로 AI 시트를 연다. */
async function openSheetAt(path: string, handlers: RequestHandler[] = []) {
  const view = renderPage(path, { handlers })
  await view.user.click(await screen.findByTestId('mobile-tab-ai', {}, { timeout: PAGE_LOAD_TIMEOUT }))
  return { ...view, sheet: await screen.findByTestId('ai-sheet') }
}

// AI 칸은 화면이 아니라 시트 — 보던 탭의 aria-current 를 빼앗지 않고, 열림은 aria-expanded 로만 알린다. 다시 누르면 닫힌다.
test('AI 를 열어도 보던 탭 강조가 유지되고 AI 칸은 열림 상태만 갖는다', async () => {
  const { user } = await openSheetAt('/chat')
  const ai = screen.getByTestId('mobile-tab-ai')
  expect(screen.getByTestId('mobile-tab-chat')).toHaveAttribute('aria-current', 'page')
  expect(ai).toHaveAttribute('aria-expanded', 'true')
  expect(ai).not.toHaveAttribute('aria-current')
  await user.click(ai)
  await waitFor(() => expect(ai).toHaveAttribute('aria-expanded', 'false'))
})

// 탭 루트 목록에서 연 시트도 「지금 보는 목록」을 화면 참고 칩으로 보인다(WP-191).
describe('목록 화면 컨텍스트 칩', () => {
  for (const [path, label] of [
    ['/chat', '채팅 목록'],
    ['/tasks', '작업 목록'],
    ['/drive', '드라이브 공간 목록'],
  ] as const) {
    test(`${path} 목록에서 연 시트에 화면 참고 칩: ${label}`, async () => {
      const { sheet } = await openSheetAt(path, [
        // 드라이브는 공간 목록 화면에서 쿼터를 부른다.
        http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 })),
      ])
      expect(await within(sheet).findByTestId('chat-context-chip')).toHaveTextContent(label)
    })
  }

  // 위젯 본문은 비워 둔 최소 레이아웃 — 칩은 레이아웃 해석만으로 등록된다.
  test('홈에서 연 시트에 화면 참고 칩: 홈 대시보드', async () => {
    const { sheet } = await openSheetAt('/', [
      http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: false, vapidPublicKey: null })),
    ])
    expect(await within(sheet).findByTestId('chat-context-chip')).toHaveTextContent('홈 대시보드')
  })

  // 받기 전에 끊긴 홈은 빈 위젯 목록을 AI 에 알리지 않는다(WP-3604) — 다시 연결돼 받으면 칩이 생긴다.
  test('홈 배치를 받기 전에 끊기면 칩이 없고, 다시 연결되면 홈 대시보드 칩이 보인다', async () => {
    goOffline()
    const { sheet } = await openSheetAt('/', [
      http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: false, vapidPublicKey: null })),
    ])
    await screen.findByTestId('dashboard-load-error')
    expect(within(sheet).queryByTestId('chat-context-chip')).not.toBeInTheDocument()

    goOnline()
    expect(await within(sheet).findByTestId('chat-context-chip')).toHaveTextContent('홈 대시보드')
  })

  test('노트 공간 목록에서 연 시트에 화면 참고 칩: 위키 스페이스 이름', async () => {
    const { sheet } = await openSheetAt('/wiki/spaces/1', [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 1, type: 'PERSONAL', name: '내 위키', role: 'OWNER' })])),
      http.get('/api/v1/wiki/spaces/1/pages', () => HttpResponse.json([wikiPageSummary({ id: 101, title: '개인 메모' })])),
    ])
    // 셸이 페이지보다 먼저 그려져(WP-2021) 스페이스 이름을 받기 전 칩(「#1」)이 먼저 보일 수 있다 — 이름이 채워질 때까지 기다린다.
    await waitFor(() => expect(within(sheet).getByTestId('chat-context-chip')).toHaveTextContent('위키 스페이스 내 위키'))
  })

  // 앱 목록은 참고할 데이터가 없는 런처 화면 — 칩을 등록하지 않는다.
  test('앱 목록에서 연 시트엔 칩이 없다', async () => {
    await openSheetAt('/apps')
    expect(await screen.findByTestId('chat-input')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-context-chip')).not.toBeInTheDocument()
  })
})

// 진입 버튼 ✦ 는 전역 채팅 스토어에서 파생된다 — 열려 있는 동안은 idle, 닫힌 사이 생성 중이면 pending, 닫힌 사이 끝나면 완료 점, 열면 해제.
describe('✦ 진입 버튼 생성 중·완료 표시(WP-2432)', () => {
  const A = { correlationId: 'corr-a', sessionId: 's-a' }

  test('닫힌 탭바 ✦: 생성 중이면 pending, 닫힌 사이 끝나면 완료 점, 열면 해제', async () => {
    const live = liveChat()
    live.queueStart(A)
    const { user } = renderPage('/chat', { handlers: live.handlers })
    const tab = await screen.findByTestId('mobile-tab-ai', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(tab).toHaveAttribute('data-ai-activity', 'idle')
    await user.click(tab)
    await screen.findByTestId('ai-sheet')
    await ask(live, '요약해줘')
    // 생성이 실제로 시작된 신호(중단 단추)를 본 뒤에 — 시작 전 idle 로 헛통과하지 않게 한다.
    await screen.findByTestId('chat-stop')
    // 열려 있는 동안엔 표시하지 않는다.
    expect(tab).toHaveAttribute('data-ai-activity', 'idle')
    await user.click(tab) // AI 칸 토글로 닫는다
    await waitFor(() => expect(tab).toHaveAttribute('data-ai-activity', 'pending'))
    expect(tab).toHaveAttribute('aria-label', 'AI 비서, 답변 생성 중')
    await live.push('delta', { ...A, text: '요약했어요' })
    await live.push('done', { ...A, widgets: null })
    await waitFor(() => expect(tab).toHaveAttribute('data-ai-activity', 'done'))
    expect(within(tab).getByTestId('ai-trigger-dot')).toBeInTheDocument()
    await user.click(tab)
    await waitFor(() => expect(screen.getByTestId('chat-panel')).toHaveTextContent('요약했어요'))
    await user.click(tab)
    await waitFor(() => expect(tab).toHaveAttribute('data-ai-activity', 'idle'))
  })

  test('헤더 ✦(채팅방)도 같은 표시를 쓴다', async () => {
    const live = liveChat()
    live.queueStart({ correlationId: 'corr-b', sessionId: 's-b' })
    const { user } = renderMobile('/chat/channels/1', { handlers: live.handlers })
    const btn = await screen.findByTestId('mobile-back-ai', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(btn)
    await screen.findByTestId('ai-sheet')
    await ask(live, '질문')
    await user.click(screen.getByTestId('ai-panel-close'))
    await waitFor(() => expect(btn).toHaveAttribute('data-ai-activity', 'pending'))
    await live.push('done', { correlationId: 'corr-b', sessionId: 's-b', widgets: null })
    await waitFor(() => expect(btn).toHaveAttribute('data-ai-activity', 'done'))
  })
})

// E2E 에서 옮김 — e2e/pages/mobile/ai-chat-attachments.spec.ts (닫은 사이 전송이 거절되는 경로)
// 입력창(첨부 초안)이 언마운트된 시트에서는 거절된 전송의 미리보기 blob URL 을 돌려받을 곳이 없어, 거절이 정해질 때 턴이 해제해야 한다.
describe('AI 시트 — 닫은 사이 전송 거절', () => {
  // setup.ts 가 깐 빈 구현으로 되돌려 다른 테스트에 이 spy 가 새지 않게 한다.
  let createSpy: { mockRestore: () => void } | undefined
  let revokeSpy: { mockRestore: () => void } | undefined
  afterEach(() => {
    createSpy?.mockRestore()
    revokeSpy?.mockRestore()
  })

  test('시트를 닫은 사이 전송이 거절되면 턴에서 첨부가 빠지고 넘겼던 미리보기 URL 도 해제된다', async () => {
    let n = 0
    createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:preview-${n++}`)
    const revoke = (revokeSpy = vi.spyOn(URL, 'revokeObjectURL'))
    // POST /ai/chat(수락) 응답을 테스트가 풀 때까지 붙잡아 둔다 — 그동안 전송은 아직 수락 전이다.
    let reject!: () => void
    const gate = new Promise<void>((r) => (reject = r))
    let starts = 0
    const live = liveChat()
    const { user } = await openSheetAt('/chat', [
        http.post('/api/v1/home/attachments', () => HttpResponse.json([{ fileId: 9310, originalName: 'site.png', mimeType: 'image/png', sizeBytes: 100 }])),
        http.post('/api/v1/ai/chat', async () => {
          starts++
          await gate
          return HttpResponse.json({ status: 400, error: 'Bad Request', message: '첨부 파일을 사용할 수 없어요. 파일을 다시 올려 주세요.' }, { status: 400 })
        }),
        ...live.handlers,
    ])
    fireEvent.change(screen.getByTestId('ai-composer-file-input'), {
      target: { files: [new File([new Uint8Array(3)], 'site.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(screen.getByTestId('ai-composer-attachments')).toHaveTextContent('site.png'))
    await user.click(within(screen.getByTestId('chat-panel')).getByTestId('chat-send'))
    await waitFor(() => expect(starts).toBe(1))
    // 수락 전 — 낙관적 턴이 로컬 미리보기로 그려진다.
    const thumb = await within(screen.getAllByTestId('chat-turn')[0]).findByTestId('attachment-image-9310')
    const previewUrl = thumb.getAttribute('src') ?? ''
    expect(previewUrl).toMatch(/^blob:preview-/)

    // 수락 전에 시트를 닫는다 — 입력창(첨부 초안)이 언마운트된다. 초안이 턴에 넘긴 미리보기는 아직 해제되지 않는다.
    await user.click(screen.getByTestId('mobile-tab-ai'))
    await waitFor(() => expect(screen.queryByTestId('ai-sheet')).not.toBeInTheDocument())
    expect(revoke).not.toHaveBeenCalledWith(previewUrl)

    reject()
    await waitFor(() => expect(revoke).toHaveBeenCalledWith(previewUrl))
    await user.click(screen.getByTestId('mobile-tab-ai'))
    await screen.findByTestId('ai-sheet')
    expect(within(screen.getAllByTestId('chat-turn')[0]).queryByTestId('message-attachments')).not.toBeInTheDocument()
  })
})

// E2E 에서 옮김 — e2e/pages/mobile/ai-multi-session.spec.ts (WP-266). 패널(데스크톱) 변형의 긴 문구는 aiChatPanelLive.test.tsx 가 지킨다.
test('시트: 다른 창에서 답변 중이면 짧은 안내(「다른 창에서 답변 중입니다…」)를 보이고 보내기를 막는다', async () => {
  const live = liveChat()
  live.setSessions([summary('s-a', TITLE_A, 1)])
  live.setMessages('s-a', [msg(1, 'USER', TITLE_A), msg(2, 'ASSISTANT', '요약본입니다')])
  const { user } = await openSheetAt('/chat', live.handlers)
  await user.click(await screen.findByTestId('ai-sheet-session-switcher'))
  await user.click(within(sessionItem(TITLE_A)).getByTestId('chat-session-select'))
  await waitFor(() => expect(screen.getByTestId('chat-panel')).toHaveTextContent('요약본입니다'))
  live.holdMessages('s-a')
  await live.push('delta', { correlationId: 'corr-o', sessionId: 's-a', text: 'x' })
  expect(await screen.findByTestId('chat-busy-elsewhere')).toHaveTextContent(/^다른 창에서 답변 중입니다\. 끝나면 보낼 수 있습니다\.$/)
  fillInput('나도 물어볼게')
  expect(sendButton()).toBeDisabled()
})

// ── E2E 에서 옮김 — e2e/pages/mobile/ai-multi-session.spec.ts (WP-190·265, 리뷰 반영 WP-2419) ──
// 시트의 대화 목록 버튼 점·aria-label·목록 상태 문구·상한 안내의 [대화 목록 보기]·SSE 재연결 안내는 브라우저 없이 판정된다.
// 390px 가로 넘침만 실브라우저 기하라 E2E(ai-multi-session @layout)에 남는다.
describe('시트 멀티 세션(WP-190·265)', () => {
  const A = { correlationId: 'corr-a', sessionId: 's-a' }

  test('다른 대화가 답변 중이면 대화 목록 버튼에 점·접근 이름, 목록엔 「답변 생성 중…」 (WP-190)', async () => {
    const live = liveChat()
    live.queueStart(A)
    live.setSessions([summary('s-a', TITLE_A, 1)])
    const { user } = await openSheetAt('/chat', live.handlers)
    const trigger = screen.getByTestId('ai-sheet-session-switcher')
    await ask(live, TITLE_A)
    expect(within(trigger).queryByTestId('chat-session-switcher-dot')).not.toBeInTheDocument() // 현재 대화 자신은 제외
    await user.click(screen.getByTestId('ai-sheet-new-session'))
    expect(await within(trigger).findByTestId('chat-session-switcher-dot')).toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-label', '대화 목록, 다른 대화 답변 중')
    await user.click(trigger)
    await waitFor(() => expect(sessionItem(TITLE_A)).toBeTruthy())
    expect(within(sessionItem(TITLE_A)).getByTestId('chat-session-status')).toHaveTextContent('답변 생성 중…')
  })

  test('다른 대화에 새 답변이 도착하면 점·접근 이름·목록 문구가 「새 답변」으로 바뀐다 (WP-190)', async () => {
    const live = liveChat()
    live.queueStart(A)
    live.setSessions([summary('s-a', TITLE_A, 1)])
    const { user } = await openSheetAt('/chat', live.handlers)
    const trigger = screen.getByTestId('ai-sheet-session-switcher')
    await ask(live, TITLE_A)
    await user.click(screen.getByTestId('ai-sheet-new-session'))
    await live.push('done', { ...A, widgets: null })
    await waitFor(() => expect(trigger).toHaveAttribute('aria-label', '대화 목록, 다른 대화에 새 답변'))
    expect(within(trigger).getByTestId('chat-session-switcher-dot')).toBeInTheDocument()
    await user.click(trigger)
    await waitFor(() => expect(sessionItem(TITLE_A)).toBeTruthy())
    expect(within(sessionItem(TITLE_A)).getByTestId('chat-session-status')).toHaveTextContent('새 답변')
  })

  test('동시 답변 상한 안내의 [대화 목록 보기]가 시트 목록을 연다 (WP-190)', async () => {
    const live = liveChat()
    live.queueStart(A)
    live.queueStart({ correlationId: 'corr-b', sessionId: 's-b' })
    live.queueStart({ correlationId: 'corr-c', sessionId: 's-c' })
    live.setSessions([summary('s-c', TITLE_C, 1), summary('s-b', TITLE_B, 2), summary('s-a', TITLE_A, 3)])
    const { user } = await openSheetAt('/chat', live.handlers)
    for (const t of [TITLE_A, TITLE_B, TITLE_C]) {
      await ask(live, t)
      await user.click(screen.getByTestId('ai-sheet-new-session'))
    }
    const notice = await screen.findByTestId('chat-limit-notice')
    await user.click(within(notice).getByRole('button', { name: '대화 목록 보기' }))
    await waitFor(() => expect(sessionItem(TITLE_B)).toBeTruthy())
  })

  // SSE 재연결(앱의 백오프 1~2초)을 실제로 기다린다 — 끊긴 사이 조각은 이어 붙이지 않고, 받은 부분 아래에 안내한다(WP-265).
  test('답변 중 SSE 가 다시 이어지면 받은 부분 아래에 안내한다 (WP-265)', async () => {
    const live = liveChat()
    live.queueStart(A)
    live.setSessions([summary('s-a', TITLE_A, 1)])
    await openSheetAt('/chat', live.handlers)
    await ask(live, TITLE_A)
    await live.push('delta', { ...A, text: '첫 문단입니다.' })
    live.setActive([{ sessionId: 's-a', correlationId: 'corr-a', startedAt: '2026-10-05T00:00:00Z' }])
    await live.reconnect()
    expect(await screen.findByTestId('chat-reconnected', {}, { timeout: 5_000 })).toBeVisible()
    expect(screen.getByTestId('chat-panel')).toHaveTextContent('첫 문단입니다.')
    // 끊긴 사이 조각은 이어 붙이지 않는다.
    await live.push('delta', { ...A, text: ' 이어진 조각' })
    await settle()
    expect(screen.getByTestId('chat-panel')).not.toHaveTextContent('이어진 조각')
  }, 20_000)
})

// E2E 에서 옮김 — e2e/pages/mobile/ai-chat-attachments.spec.ts (새 대화로 옮기면 첨부 초안이 빈다, WP-2419 리뷰 반영)
test('시트: 첨부를 올린 뒤 새 대화로 옮기면 첨부 초안이 빈다', async () => {
  const { user } = await openSheetAt('/chat', [
    http.post('/api/v1/home/attachments', () => HttpResponse.json([{ fileId: 9301, originalName: 'memo.txt', mimeType: 'text/plain', sizeBytes: 3 }])),
  ])
  fireEvent.change(screen.getByTestId('ai-composer-file-input'), {
    target: { files: [new File(['memo'], 'memo.txt', { type: 'text/plain' })] },
  })
  await waitFor(() => expect(screen.getByTestId('ai-composer-attachments')).toHaveTextContent('memo.txt'))
  await user.click(screen.getByTestId('ai-sheet-new-session'))
  await waitFor(() => expect(screen.queryByTestId('ai-composer-attachments')).not.toBeInTheDocument())
})
