// 메일 작성 도크(발송·답장·읽기 창 전환)·인용문 보존(#765·WP-69)·초안 코칭(AI 검토) — 화면 테스트(WP-984, WP-995).
// 발송 payload(본문+인용문 순서·무손실·누출 차단·inlineImages)·답장 inReplyTo·읽기 창 전환(슬롯 이동·대화상자·배경·inert 없음)·
// ✕ 임시저장·검토 탭 비활성·코칭 요청/교체/503 안내는 브라우저 없이 판정되므로
// mail-compose.spec.ts·mail-quote.spec.ts·mail-coaching.spec.ts 에서 옮겼다.
// E2E 에서 옮김 — e2e/pages/mail/mail-compose.spec.ts (WP-2419: region 랜드마크·열림 초점·400 토스트 상단 위치)
// 400 토스트 위치도 이 파일(아래 「도크 랜드마크·토스트 위치」)이 지킨다.
// 남은 E2E: 도크 배선(@wiring), IME·포커스·Tab·단축키(@input), 크기·스크롤·겹침·AI 패널 배치·다크 색(@layout),
// 인용 미리보기 이미지 디코딩(@platform).
// 메일 모듈 + 작성 도크만 renderScreen 으로 띄운다(testkit-b4). 본문(TipTap)은 클릭 뒤 키 입력으로 쓴다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { SANDBOX_HEAD, SCROLLING_DOCUMENT_STYLE } from '@/lib/sandboxedHtml'
import { settleHistory } from '@/test/history'
import { composeInPane as hostInPane } from '@/test/kits/mail/compose-pane'
import { record, renderMail } from '@/test/kits/mail/testkit-b4'
import type { UserGroupMemberHit } from '@/types/userGroup'

import { detail, draftDetail, mailAccount, summary } from '../../../e2e/factories/mail.factory'
import { personalNode } from '../../../e2e/factories/userGroups.factory'

afterEach(() => {
  vi.restoreAllMocks()
})

type SendBody = {
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  bodyHtml: string
  bodyText: string
  inReplyToMessageId: number | null
  inlineImages?: { attachmentId: number; contentId: string }[]
  mode?: string
  sourceMessageId?: number | null
  quoteRemoved?: boolean
  confidential?: boolean
}
const sendHandler = (reply?: () => Response) =>
  record<SendBody>('post', '/api/v1/mail/accounts/1/send', () => reply?.() ?? HttpResponse.json({ draftId: 900, sendAt: '2026-11-19T00:00:10Z' }))
const draftPosts = () =>
  record<{ mode: string; sourceMessageId: number | null; quoteRemoved: boolean; bodyHtml: string }>('post', '/api/v1/mail/drafts', () =>
    HttpResponse.json({ id: 77, version: 1, updatedAt: '2026-10-21T01:00:00Z' }),
  )
const chips = (field: 'to' | 'cc') => screen.queryAllByTestId(`mail-compose-${field}-chip`).map((el) => el.getAttribute('data-value'))

/** 본문 에디터에 글을 쓴다 — 클릭으로 초점을 두고 키를 친다(ProseMirror 가 입력을 문서로 읽는다). */
async function typeBody(user: ReturnType<typeof renderMail>['user'], text: string) {
  await user.click(screen.getByTestId('mail-composer-body'))
  await user.keyboard(text)
}

/** 원문 한 건(id 5)을 열어 둔 메일함. */
function withSource(over: Parameters<typeof detail>[0] = {}, extra: NonNullable<Parameters<typeof renderMail>[1]>['handlers'] = []) {
  return renderMail('/mail/1', {
    handlers: [
      ...(extra ?? []),
      http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 5, fromAddress: 'alice@example.com', fromName: 'Alice', subject: '원문' })])),
      http.get('/api/v1/mail/messages/5', () =>
        HttpResponse.json(detail({ id: 5, threadId: 't1', messageId: 'orig@x', fromAddress: 'alice@example.com', fromName: 'Alice', subject: '원문', bodyText: '원문 본문', bodyHtml: null, attachments: [], ...over })),
      ),
    ],
  })
}
async function openSource(view: ReturnType<typeof renderMail>) {
  await view.user.click(await screen.findByTestId('mail-row-5'))
  await screen.findByTestId('mail-reply')
}

// ── 작성·발송(mail-compose) ─────────────────────────────────────────────

test('서식 토글 — 굵게를 켜면 aria-pressed·켜짐 표시, 기울임은 그대로, 다시 누르면 꺼진다(WP-368)', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(await screen.findByTestId('mail-composer-body'))
  const bold = screen.getByRole('button', { name: '굵게' })
  const italic = screen.getByRole('button', { name: '기울임' })
  expect(bold).toHaveAttribute('aria-pressed', 'false')
  await user.click(bold)
  await waitFor(() => expect(bold).toHaveAttribute('aria-pressed', 'true'))
  expect(bold.className).toMatch(/border-primary/)
  expect(italic).toHaveAttribute('aria-pressed', 'false')
  expect(italic.className).not.toMatch(/(?<![:\w-])border-primary/)
  await user.click(bold)
  await waitFor(() => expect(bold).toHaveAttribute('aria-pressed', 'false'))
})

test('답장 → 받는사람은 발신자 칩, 제목 Re:, inReplyToMessageId 를 싣는다', async () => {
  const send = sendHandler()
  const view = withSource({}, [send.handler])
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  await waitFor(() => expect(chips('to')).toEqual(['alice@example.com']))
  await view.user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.inReplyToMessageId).toBe(5)
  expect(send.last().body.subject).toMatch(/^Re:/)
  expect(send.last().body.to).toEqual(['alice@example.com'])
})

// ── 기밀 표시(WP-2029) ─────────────────────────────────────────────────
// 서버가 「[기밀] 」 머리말과 Sensitivity 헤더를 붙인다 — 웹은 칸 글자 그대로 보내고 머리말은 표시만 한다.

test('기밀 토글 — 켜면 aria-pressed·[기밀] 머리말이 보이고 보내기 body 는 confidential:true·칸 글자 그대로, 다시 누르면 머리말이 사라진다(WP-2029)', async () => {
  const send = sendHandler()
  const { user } = renderMail('/mail/1', { handlers: [send.handler] })
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('rcpt@test.local')
  await user.click(screen.getByTestId('mail-compose-subject'))
  await user.paste('단가 협상안')
  const toggle = screen.getByRole('button', { name: '기밀' })
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByTestId('mail-compose-confidential-prefix')).not.toBeInTheDocument()
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('mail-compose-confidential-prefix')).toHaveTextContent('[기밀]')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.confidential).toBe(true)
  expect(send.last().body.subject).toBe('단가 협상안')
})

test('기밀 토글을 다시 누르면 머리말이 사라진다(WP-2029)', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  const toggle = screen.getByRole('button', { name: '기밀' })
  await user.click(toggle)
  expect(screen.getByTestId('mail-compose-confidential-prefix')).toBeInTheDocument()
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByTestId('mail-compose-confidential-prefix')).not.toBeInTheDocument()
})

test('제목 칸에 「[기밀] 견적」을 쓰고 토글을 켜면 칸은 「견적」이 되고, 꺼도 「견적」이 남는다(WP-2029)', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-subject'))
  await user.paste('[기밀] 견적')
  const toggle = screen.getByRole('button', { name: '기밀' })
  await user.click(toggle)
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('견적')
  await user.click(toggle)
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('견적')
})

test('답장 제목 「RE: [기밀] 단가」에서 토글을 켜면 칸은 그대로이고, 서버가 머리말을 더 붙이지 않으므로 앞 머리말도 보이지 않는다(WP-2029)', async () => {
  const send = sendHandler()
  const { user } = renderMail('/mail/1', { handlers: [send.handler] })
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('rcpt@test.local')
  await user.click(screen.getByTestId('mail-compose-subject'))
  await user.paste('RE: [기밀] 단가')
  const toggle = screen.getByRole('button', { name: '기밀' })
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('RE: [기밀] 단가')
  // 보이는 제목 = 받는 사람이 볼 제목(「RE: [기밀] 단가」) — 앞 머리말을 더 그리면 「[기밀] RE: [기밀] 단가」로 겹쳐 보인다
  expect(screen.queryByTestId('mail-compose-confidential-prefix')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.confidential).toBe(true)
  expect(send.last().body.subject).toBe('RE: [기밀] 단가')
})

test('토글을 켠 뒤 제목 칸에 「[기밀] 견적」을 쓰면 앞 머리말은 숨어 겹쳐 보이지 않는다(WP-2029)', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByRole('button', { name: '기밀' }))
  expect(screen.getByTestId('mail-compose-confidential-prefix')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-compose-subject'))
  await user.paste('[기밀] 견적')
  expect(screen.queryByTestId('mail-compose-confidential-prefix')).not.toBeInTheDocument()
})

test('토글 없이 보내면 confidential 은 false 이거나 없다(WP-2029)', async () => {
  const send = sendHandler()
  const { user } = renderMail('/mail/1', { handlers: [send.handler] })
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('rcpt@test.local')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.confidential ?? false).toBe(false)
})

test('기밀로 저장된 임시저장(되돌리기로 열림)은 토글이 켜진 채 열린다(WP-2029)', async () => {
  const send = sendHandler()
  const cancel = record('post', '/api/v1/mail/drafts/900/cancel-send', () =>
    HttpResponse.json(draftDetail({ id: 900, subject: '기밀 건', confidential: true, version: 2 })),
  )
  const view = renderMail('/mail/1', {
    handlers: [send.handler, cancel.handler, http.put('/api/v1/mail/drafts/900', () => HttpResponse.json({ version: 9, updatedAt: '2026-11-19T00:00:20Z', attachmentCount: 0 }))],
  })
  await view.user.click(await screen.findByTestId('mail-compose-new'))
  await view.user.click(screen.getByTestId('mail-compose-to'))
  await view.user.paste('rcpt@test.local')
  await view.user.click(screen.getByTestId('mail-compose-send'))
  await view.user.click(await screen.findByRole('button', { name: '되돌리기' }))
  await waitFor(() => expect(cancel.calls).toHaveLength(1))
  expect(await screen.findByRole('button', { name: '기밀' })).toHaveAttribute('aria-pressed', 'true')
})

test('기밀로 다시 연 임시저장에서 토글을 끄면 임시저장 PUT 에 confidential:false 가 실린다(WP-2029)', async () => {
  const send = sendHandler()
  const cancel = record('post', '/api/v1/mail/drafts/900/cancel-send', () =>
    HttpResponse.json(draftDetail({ id: 900, subject: '기밀 건', confidential: true, version: 2 })),
  )
  const put = record<{ confidential?: boolean }>('put', '/api/v1/mail/drafts/900', () =>
    HttpResponse.json({ version: 9, updatedAt: '2026-11-19T00:00:20Z', attachmentCount: 0 }),
  )
  const view = renderMail('/mail/1', { handlers: [send.handler, cancel.handler, put.handler] })
  await view.user.click(await screen.findByTestId('mail-compose-new'))
  await view.user.click(screen.getByTestId('mail-compose-to'))
  await view.user.paste('rcpt@test.local')
  await view.user.click(screen.getByTestId('mail-compose-send'))
  await view.user.click(await screen.findByRole('button', { name: '되돌리기' }))
  const toggle = await screen.findByRole('button', { name: '기밀' })
  await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'))
  // 되돌린 작성의 첫 저장(쓰기 형태 재저장)이 끝난 뒤 기준선을 잡는다.
  await waitFor(() => expect(put.calls.length).toBeGreaterThan(0))
  const before = put.calls.length
  await view.user.click(toggle)
  await waitFor(() => expect(put.calls.length).toBeGreaterThan(before), { timeout: 5000 })
  expect(put.last().body.confidential).toBe(false)
})

// ── 예약 보내기(WP-1787) ─────────────────────────────────────────────
// 보내기 옆 ▾ 의 프리셋은 보내기와 같은 정리(작성창 닫힘·draftId 등)를 거치고 요청에 sendAt(ISO)만 더한다.

test('▾ 에서 「내일 오전 9:00」을 고르면 send 요청에 sendAt(ISO)이 실리고 작성창이 닫히며 예약 토스트가 뜬다', async () => {
  const send = record<SendBody & { sendAt?: string }>('post', '/api/v1/mail/accounts/1/send', () =>
    HttpResponse.json({ draftId: 900, sendAt: '2026-11-19T00:00:10Z' }),
  )
  const view = withSource({}, [send.handler])
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  await waitFor(() => expect(chips('to')).toEqual(['alice@example.com']))
  await view.user.click(screen.getByTestId('mail-compose-schedule-trigger'))
  await view.user.click(await screen.findByTestId('mail-schedule-preset-tomorrow'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  const at = new Date(send.last().body.sendAt as string)
  expect(at.getHours()).toBe(9)
  expect(at.getMinutes()).toBe(0)
  expect(at.getTime()).toBeGreaterThan(Date.now())
  expect(send.last().body.to).toEqual(['alice@example.com'])
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  expect(await screen.findByText(/^예약됨 · /)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '예약 취소' })).toBeInTheDocument()
})

// 이 앱은 받는 사람이 없어도 보내기를 막지 않는다(서버가 거절) — ▾ 는 보내기와 같은 sendDisabled 를 따른다(여기선 보내는 중).
test('보내는 중에는 보내기와 ▾ 가 함께 disabled', async () => {
  let release!: (r: Response) => void
  const send = record('post', '/api/v1/mail/accounts/1/send', () => new Promise<Response>((r) => (release = r)))
  const view = withSource({}, [send.handler])
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  await waitFor(() => expect(chips('to')).toEqual(['alice@example.com']))
  expect(screen.getByTestId('mail-compose-schedule-trigger')).toBeEnabled()
  await view.user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(screen.getByTestId('mail-compose-send')).toBeDisabled()
  expect(screen.getByTestId('mail-compose-schedule-trigger')).toBeDisabled()
  release(HttpResponse.json({ draftId: 900, sendAt: '2026-11-19T00:00:10Z' }))
})

// ── 도크 랜드마크·토스트 위치(mail-compose.spec.ts 에서 옮김) ───────────────────

test('새 메일 도크는 「새 메일」 이름의 region 랜드마크이고, 열리면 받는 사람에 초점이 있다(#802)', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  const dock = await screen.findByTestId('mail-compose-dock')
  expect(dock).toHaveAttribute('role', 'region')
  // region 의 접근성 이름이 헤더 문구(「새 메일」)와 이어져 스크린리더가 랜드마크로 읽는다.
  expect(screen.getByRole('region', { name: '새 메일' })).toBe(dock)
  await waitFor(() => expect(screen.getByTestId('mail-compose-to')).toHaveFocus())
  // 에디터가 준비된 뒤에도(새 메일은 본문으로 초점을 넘기지 않는다) 받는 사람에 남는다.
  expect(bodyFocused()).toBe(false)
})

test('수신자 없이 보내 서버가 400 으로 거부하면 그 문구가 상단 토스트 영역에 뜨고 도크는 그대로 열려 있다(#692)', async () => {
  const msg = '수신자를 한 명 이상 입력하세요'
  const send = sendHandler(() => HttpResponse.json({ message: msg }, { status: 400 }))
  const { user } = renderMail('/mail/1', { handlers: [send.handler] })
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-subject'))
  await user.paste('제목만')
  await typeBody(user, '본문')
  await user.click(screen.getByTestId('mail-compose-send'))
  // 요청이 실제로 나갔고(거짓 통과 방지) 서버 문구가 토스트로 보인다.
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.to).toEqual([])
  expect(await screen.findByText(msg)).toBeInTheDocument()
  // 토스트는 화면 하단이 아니라 상단에 뜬다 — 하단 고정 작성 도크의 보내기 버튼을 가리지 않게(AppToaster position).
  expect(document.querySelector('[data-sonner-toaster]')).toHaveAttribute('data-y-position', 'top')
  expect(screen.getByTestId('mail-compose-dock')).toBeInTheDocument()
})

// ── 처음 초점(WP-1746) ─────────────────────────────────────────────
// 답장은 받는 사람이 이미 채워져 있으니 본문 첫 줄에서, 전달·새 메일은 받는 사람부터(#802). 에디터가 비동기로 준비된 뒤 옮긴다.

/** 지금 초점이 본문 에디터(ProseMirror contenteditable) 안에 있는가. */
const bodyFocused = () => screen.getByTestId('mail-composer-body').contains(document.activeElement)

test('답장을 열면 초점이 받는 사람이 아니라 본문 에디터에 있다', async () => {
  const view = withSource()
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-dock')
  await waitFor(() => expect(bodyFocused()).toBe(true))
  expect(screen.getByTestId('mail-compose-to')).not.toHaveFocus()
})

test('전체 답장도 본문 에디터에 초점이 간다', async () => {
  const view = withSource()
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply-all'))
  await screen.findByTestId('mail-compose-dock')
  await waitFor(() => expect(bodyFocused()).toBe(true))
})

test('전달·새 메일은 지금처럼 받는 사람에 초점이 있고 본문으로 옮기지 않는다(#802)', async () => {
  const view = withSource()
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-forward'))
  await screen.findByTestId('mail-compose-quote')
  await waitFor(() => expect(screen.getByTestId('mail-compose-to')).toHaveFocus())
  // 에디터가 준비된 뒤에도(인용문까지 그려진 뒤) 초점이 본문으로 넘어가지 않는다.
  await screen.findByTestId('mail-compose-quote-frame')
  expect(bodyFocused()).toBe(false)
  await view.user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  await view.user.click(screen.getByTestId('mail-compose-new'))
  await screen.findByTestId('mail-compose-dock')
  await waitFor(() => expect(screen.getByTestId('mail-compose-to')).toHaveFocus())
  expect(bodyFocused()).toBe(false)
})

test('제목을 지운 회신·전달 작성창의 머리 제목은 「회신」·「전달」이고, 제목이 있으면 그 제목이다(WP-1935)', async () => {
  // 제목을 고치면 임시저장이 나가므로 받아 줄 핸들러를 둔다.
  const drafts = draftPosts()
  const view = withSource({}, [drafts.handler])
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-dock')
  const subject = screen.getByTestId('mail-compose-subject') as HTMLInputElement
  // 제목이 있으면 그 제목 그대로(회귀 없음).
  const original = subject.value
  expect(original).not.toBe('')
  expect(screen.getByRole('heading', { level: 2, name: original })).toHaveAttribute('id', 'mail-compose-dock-title')
  // 제목을 지우면 「회신」, 공백뿐이어도 「회신」이고 구역 이름도 같다.
  await view.user.clear(subject)
  expect(screen.getByRole('heading', { level: 2, name: '회신' })).toHaveAttribute('id', 'mail-compose-dock-title')
  await view.user.type(subject, '  ')
  expect(screen.getByRole('heading', { level: 2, name: '회신' })).toBeInTheDocument()
  expect(screen.getByTestId('mail-compose-dock')).toHaveAccessibleName('회신')
  // 전달도 같다.
  await view.user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  await view.user.click(screen.getByTestId('mail-forward'))
  await screen.findByTestId('mail-compose-dock')
  await view.user.clear(screen.getByTestId('mail-compose-subject'))
  expect(screen.getByRole('heading', { level: 2, name: '전달' })).toHaveAttribute('id', 'mail-compose-dock-title')
})

test('답장 본문 초점은 한 번만 — 사용자가 제목으로 옮긴 뒤 다시 끌어오지 않는다', async () => {
  const view = withSource()
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  await waitFor(() => expect(bodyFocused()).toBe(true))
  await view.user.click(screen.getByTestId('mail-compose-subject'))
  await view.user.keyboard('x')
  expect(screen.getByTestId('mail-compose-subject')).toHaveFocus()
  expect(bodyFocused()).toBe(false)
})

test('인용문만 지워도 ✕ 는 임시저장(quoteRemoved)하고, 읽기 창에서 고친 제목·본문은 인용문을 지워도 그대로 발송된다', async () => {
  const send = sendHandler()
  const drafts = draftPosts()
  const view = withSource({ bodyText: '기밀 원문' }, [send.handler, drafts.handler])
  const { user } = view
  await openSource(view)
  await user.click(screen.getByTestId('mail-reply'))
  await user.click(await screen.findByTestId('mail-compose-quote-remove'))
  await user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  await waitFor(() => expect(drafts.calls).toHaveLength(1))
  expect(drafts.last().body).toMatchObject({ mode: 'reply', sourceMessageId: 5, quoteRemoved: true })
  expect(await screen.findByText('임시보관함에 저장했습니다')).toBeInTheDocument()

  await user.click(screen.getByTestId('mail-reply'))
  await user.click(await screen.findByRole('button', { name: '읽기 창으로' }))
  fireEvent.change(screen.getByTestId('mail-compose-subject'), { target: { value: '고친 제목' } })
  await typeBody(user, '직접 쓴 회신')
  await user.click(screen.getByTestId('mail-compose-quote-remove'))
  expect(screen.queryByTestId('mail-compose-quote')).not.toBeInTheDocument()
  // 호스트가 읽기 자리 슬롯 안으로 옮겼다(재마운트 없이 — 편집기·본문은 그대로).
  expect(hostInPane()).toBe(true)
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('고친 제목')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.subject).toBe('고친 제목')
  expect(send.last().body.bodyText).toContain('직접 쓴 회신')
  expect(send.last().body.bodyText).not.toContain('기밀 원문')
})

test('메일 모듈을 떠났다 돌아와도 작성 도크와 쓰던 받는사람·제목이 남는다(#183)', async () => {
  const { user, location } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('draft@example.com')
  // 칸을 떠나면 쓰던 주소가 칩으로 굳는다(앱 레일을 누르는 것과 같다).
  await user.click(screen.getByTestId('mail-compose-subject'))
  await user.paste('Draft survival test')
  // 앱 안 이동(다른 모듈) — 메일 레이아웃은 내려가도 도크는 앱 전역에 남는다.
  act(() => {
    window.history.pushState(null, '', '/projects')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(await screen.findByTestId('outside-mail')).toBeInTheDocument()
  expect(location()).toBe('/projects')
  expect(screen.getByTestId('mail-compose-dock')).toBeInTheDocument()
  act(() => {
    window.history.pushState(null, '', '/mail/1')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(await screen.findByTestId('mail-sidebar')).toBeInTheDocument()
  expect(chips('to')).toEqual(['draft@example.com'])
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('Draft survival test')
})

test('보낸편지함을 누르면 목록을 folder=SENT 로 받는다', async () => {
  const list = record('get', '/api/v1/mail/accounts/1/messages', () => HttpResponse.json([]))
  const { user } = renderMail('/mail/1', { handlers: [list.handler] })
  await user.click(await screen.findByTestId('mail-folder-sent'))
  await waitFor(() => expect(list.calls.map((c) => c.url.searchParams.get('folder'))).toContain('SENT'))
})

// ── 읽기 창 전환(mail-compose WP-1743) ─────────────────────────────────────────────

/** 새 메일을 읽기 창 상태로 연다(우측 하단에서 「읽기 창으로」 를 누른 상태). */
async function openNewInPane() {
  const view = renderMail('/mail/1')
  await view.user.click(await screen.findByTestId('mail-compose-new'))
  await screen.findByTestId('mail-compose-dock')
  await view.user.click(screen.getByRole('button', { name: '읽기 창으로' }))
  return view
}
const isPageInert = () => (screen.getByTestId('mail-compose-new').closest('[data-ai-page-root] > *') as HTMLElement).inert === true

test('「읽기 창으로」는 대화상자·배경·inert 없이 region 이고, 「우측 하단으로」로 돌아와도 region 그대로다', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  const dock = screen.getByTestId('mail-compose-dock')
  expect(dock).toHaveAttribute('role', 'region')
  expect(isPageInert()).toBe(false)
  await user.click(screen.getByRole('button', { name: '읽기 창으로' }))
  // 읽기 창은 페이지 일부 — 대화상자도 뒤 페이지 inert 도 없다.
  expect(hostInPane()).toBe(true)
  expect(dock).toHaveAttribute('role', 'region')
  expect(dock).not.toHaveAttribute('aria-modal')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(isPageInert()).toBe(false)
  await user.click(screen.getByRole('button', { name: '우측 하단으로' }))
  await waitFor(() => expect(hostInPane()).toBe(false))
  expect(dock).toHaveAttribute('role', 'region')
  expect(isPageInert()).toBe(false)
})

test('「읽기 창으로」 중 Esc 는 접지도 닫지도 하지 않고 쓰던 제목·본문을 유지한다', async () => {
  const { user } = await openNewInPane()
  fireEvent.change(screen.getByTestId('mail-compose-subject'), { target: { value: '읽기 창 제목' } })
  await typeBody(user, '읽기 창 본문')
  await user.keyboard('{Escape}')
  // Esc 로는 접히지 않는다 — 접기는 「우측 하단으로」 단추로만 한다.
  expect(hostInPane()).toBe(true)
  expect(screen.getByTestId('mail-compose-dock')).toHaveAttribute('role', 'region')
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('읽기 창 제목')
  expect(screen.getByTestId('mail-composer-body')).toHaveTextContent('읽기 창 본문')
})

test('「우측 하단으로」를 누르면 작은 창으로 돌아가고 쓰던 주소는 칩으로 굳는다', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('keep@test.local')
  await user.click(screen.getByRole('button', { name: '읽기 창으로' }))
  expect(hostInPane()).toBe(true)
  await user.click(screen.getByRole('button', { name: '우측 하단으로' }))
  await waitFor(() => expect(hostInPane()).toBe(false))
  await waitFor(() => expect(chips('to')).toEqual(['keep@test.local']))
})

test('최소화하면 본문이 숨겨지고(에디터 유지), 다시 누르면 작은 창으로 돌아온다', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByRole('button', { name: '최소화' }))
  // 최소화는 본문 영역에 hidden 을 걸어 숨긴다(에디터는 다시 만들지 않는다).
  expect(screen.getByTestId('mail-compose-to').closest('.hidden')).not.toBeNull()
  expect(screen.getByRole('button', { name: '최소화' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '최소화' }))
  expect(screen.getByTestId('mail-compose-to').closest('.hidden')).toBeNull()
  expect(screen.getByTestId('mail-compose-dock')).toHaveAttribute('role', 'region')
})

test('「읽기 창으로」에서 닫았다 다시 열면 우측 하단으로 열린다', async () => {
  const { user } = await openNewInPane()
  await user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  // 작성이 닫히면 읽기 자리가 다시 비워진다 — 호스트도 주차 칸으로 돌아오고 자리에 메일 상세가 돌아온다.
  await waitFor(() => expect(hostInPane()).toBe(false))
  await user.click(screen.getByTestId('mail-compose-new'))
  expect(await screen.findByTestId('mail-compose-dock')).toHaveAttribute('role', 'region')
  expect(hostInPane()).toBe(false)
})

test('「읽기 창으로」에서도 ✕ 는 묻지 않고 임시저장한 뒤 닫는다(WP-577)', async () => {
  const drafts = draftPosts()
  const view = renderMail('/mail/1', { handlers: [drafts.handler] })
  const { user } = view
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(await screen.findByRole('button', { name: '읽기 창으로' }))
  await typeBody(user, '지우면 안 되는 본문')
  await user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  await waitFor(() => expect(drafts.calls).toHaveLength(1))
  expect(drafts.last().body.bodyHtml).toContain('지우면 안 되는 본문')
  expect(await screen.findByText('임시보관함에 저장했습니다')).toBeInTheDocument()
})

test('AI 검토 탭 ✨ 는 선택 전엔 ai-accent, 선택되면 탭 활성색을 상속한다(§7.2 상태 색 우선)', async () => {
  const { user } = await openReplyForCoaching()
  const tab = screen.getByTestId('mail-review-tab')
  const icon = tab.querySelector('svg.lucide-sparkles')
  expect(icon).not.toBeNull()
  expect(icon).toHaveClass('text-ai-accent')
  await typeBody(user, '검토할 본문')
  await user.click(tab)
  expect(await screen.findByTestId('mail-coaching-note')).toBeInTheDocument()
  expect(tab.querySelector('svg.lucide-sparkles')).not.toHaveClass('text-ai-accent')
})

test('「읽기 창으로」에서 AI 검토 탭을 열면 에디터·서식 버튼은 숨고 검토 패널만 보인다', async () => {
  const coach = record('post', '/api/v1/mail/draft-coaching', () => HttpResponse.json({ notes: [], improvedBodyHtml: '<p>개선본</p>' }))
  const view = renderMail('/mail/1', { handlers: [coach.handler] })
  const { user } = view
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(await screen.findByRole('button', { name: '읽기 창으로' }))
  await typeBody(user, '검토할 본문')
  await user.click(screen.getByTestId('mail-review-tab'))
  expect(await screen.findByTestId('mail-coaching-panel')).toBeInTheDocument()
  expect(screen.getByTestId('mail-composer-body').closest('.hidden')).not.toBeNull()
  expect(screen.getByTestId('mail-composer-toolbar').closest('.hidden')).not.toBeNull()
})

// ── 인용문 보존(mail-quote, #765) ─────────────────────────────────────────────

/** 실제 메일처럼 완전 문서 + 표 + 인라인 style + 서명. */
const FULL_DOC_BODY = [
  '<html><head><style>body{color:red;font-family:Papyrus}</style></head><body>',
  '<p>안녕하세요, 인프라팀입니다.</p>',
  '<table><tr><th>항목</th><th>4분기(안)</th></tr>',
  '<tr><td bgcolor="#eeeeee" style="color:#0000ff">스토리지</td><td>25,900</td></tr></table>',
  '<p><font color="red">박지원 · 인프라팀 · 010-0000-0000</font></p>',
  '</body></html>',
].join('')

async function openQuoteMail(extra: NonNullable<Parameters<typeof renderMail>[1]>['handlers'] = []) {
  const view = withSource(
    { subject: '4분기 인프라 예산 재검토 요청', fromName: '박지원', fromAddress: 'jiwon.park@test.local', bodyHtml: FULL_DOC_BODY, bodyText: null },
    extra,
  )
  await openSource(view)
  return view
}

test('답장 인용문은 기본 펼침(WP-1746)이고 구분선·원문 머리와 함께 표·서식은 그대로, 원문 스타일·문서 래퍼는 새지 않으며 격리 머리말이 붙는다', async () => {
  const { user } = await openQuoteMail()
  await user.click(screen.getByTestId('mail-reply'))
  const quote = await screen.findByTestId('mail-compose-quote')
  expect(quote).toHaveAttribute('open')
  const srcDoc = screen.getByTestId('mail-compose-quote-frame').getAttribute('srcdoc')!
  expect(srcDoc).toContain('<table>')
  expect(srcDoc).toContain('bgcolor="#eeeeee"')
  expect(srcDoc).toContain('style="color:#0000ff"')
  expect(srcDoc).toContain('<font color="red">')
  expect(srcDoc).toContain('<hr>')
  expect(srcDoc).toContain('<b>보낸 사람:</b> 박지원 &lt;jiwon.park@test.local&gt;')
  // 슬림 스크롤바·링크 base(WP-275·WP-427)를 담은 공용 머리말이 붙는다 — 그 문자열 하나만 빼고 누출을 본다.
  expect(srcDoc).toContain(SANDBOX_HEAD)
  // 고정 높이로 스스로 스크롤하는 인용 칸이라 body 가 스크롤을 맡는다(WP-1749) — 우리 스타일이므로 누출 검사에서 함께 뺀다.
  expect(srcDoc).toContain(SCROLLING_DOCUMENT_STYLE)
  const original = srcDoc.replace(SANDBOX_HEAD, '').replace(SCROLLING_DOCUMENT_STYLE, '')
  for (const leak of ['<style', 'Papyrus', '<html', '<head']) expect(original).not.toContain(leak)
})

test('높이 토글(전체 높이)이 펼침 상태를 무너뜨리지 않는다', async () => {
  const { user } = await openQuoteMail()
  await user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-quote')
  await user.click(screen.getByText('전체 높이', { exact: true }))
  expect(screen.getByTestId('mail-compose-quote-frame').className).toMatch(/h-64/)
  expect(screen.getByTestId('mail-compose-quote')).toHaveAttribute('open')
})

test('전달 인용문은 기본 펼침이고 카드에 제목·발신자가 보이며, 접은 뒤엔 접힌 채다', async () => {
  const { user } = await openQuoteMail()
  await user.click(screen.getByTestId('mail-forward'))
  const quote = await screen.findByTestId('mail-compose-quote')
  expect(quote).toHaveAttribute('open')
  expect(screen.getByTestId('mail-compose-quote-frame')).toBeInTheDocument()
  expect(quote).toHaveTextContent('4분기 인프라 예산 재검토 요청')
  expect(quote).toHaveTextContent('박지원')
  await user.click(screen.getByTestId('mail-compose-quote-toggle'))
  await waitFor(() => expect(quote).not.toHaveAttribute('open'))
})

test('발송 payload 는 에디터 본문 + 인용문(wp_quote 감싸기) 순서이고 원문 무손실·누출 없음, 텍스트 대안에도 원문 머리가 「> 」 없이 실린다', async () => {
  const send = sendHandler()
  const { user } = await openQuoteMail([send.handler])
  await user.click(screen.getByTestId('mail-reply'))
  await typeBody(user, '스토리지 항목만 조정하면 될 것 같습니다.')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  const { bodyHtml: html, bodyText } = send.last().body
  expect(html.indexOf('스토리지 항목만')).toBeGreaterThanOrEqual(0)
  expect(html.indexOf('스토리지 항목만')).toBeLessThan(html.indexOf('<div class="wp_quote gmail_quote"><hr>'))
  expect(html).not.toContain('<blockquote')
  expect(html).toContain('<table>')
  expect(html).toContain('bgcolor="#eeeeee"')
  for (const leak of ['<style', 'Papyrus', '<html', '<head']) expect(html).not.toContain(leak)
  expect(bodyText).toContain('보낸 사람: 박지원 <jiwon.park@test.local>')
  expect(bodyText).toContain('제목: 4분기 인프라 예산 재검토 요청')
  expect(bodyText).not.toMatch(/^> /m)
  expect(bodyText.indexOf('스토리지 항목만')).toBeLessThan(bodyText.indexOf('보낸 사람:'))
})

test('본문 없이도 답장은 보낼 수 있지만 AI 검토는 비활성, 새 메일엔 인용문이 없고 검토도 비활성', async () => {
  const { user } = await openQuoteMail()
  await user.click(screen.getByTestId('mail-reply'))
  expect(await screen.findByTestId('mail-compose-send')).toBeEnabled()
  expect(screen.getByTestId('mail-review-tab')).toBeDisabled()
  await user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  await user.click(screen.getByTestId('mail-compose-new'))
  await screen.findByTestId('mail-compose-dock')
  expect(screen.queryByTestId('mail-compose-quote')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-review-tab')).toBeDisabled()
})

test('인용문 제거 버튼으로 지우면 블록이 사라지고 발송 payload 에 인용문이 없다', async () => {
  const send = sendHandler()
  const { user } = await openQuoteMail([send.handler])
  await user.click(screen.getByTestId('mail-reply'))
  await user.click(await screen.findByTestId('mail-compose-quote-remove'))
  expect(screen.queryByTestId('mail-compose-quote')).not.toBeInTheDocument()
  await typeBody(user, '기밀 문단 없이 회신합니다.')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.bodyHtml).not.toContain('wp_quote')
  expect(send.last().body.bodyHtml).not.toContain('보낸 사람:')
  expect(send.last().body.bodyHtml).toContain('기밀 문단 없이 회신합니다.')
})

test('인용문 있는 전달에서 형제 컴포넌트 key 중복 경고가 나지 않는다(#831)', async () => {
  const errors = vi.spyOn(console, 'error')
  const { user } = await openQuoteMail()
  await user.click(screen.getByTestId('mail-forward'))
  await screen.findByTestId('mail-compose-quote')
  const dup = errors.mock.calls.map((c) => c.map(String).join(' ')).filter((m) => /two children with the same key/i.test(m))
  expect(dup).toEqual([])
})

// ── 지난 원문 접기(WP-1747) ─────────────────────────────────────────────
// 스레드가 길어진 원문은 바로 앞 원문만 보이고, 지난 원문은 단추로 펼친다. 보낼 때는 원문 전체가 그대로 간다.

/** Gmail 이 만든 3통짜리 스레드 원문 — 단계마다 div.gmail_quote(머리 gmail_attr) 안에 blockquote.gmail_quote. */
const GMAIL_THREAD_BODY = [
  '<div dir="ltr">세 번째 답장 — 일정 확정했습니다.</div><br>',
  '<div class="gmail_quote gmail_quote_container">',
  '<div dir="ltr" class="gmail_attr">2026년 11월 17일 (화) 오후 3:00, Bob &lt;bob@test.local&gt;님이 작성:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div dir="ltr">두 번째 메일 — 목요일 어떠세요?</div><br>',
  '<div class="gmail_quote gmail_quote_container">',
  '<div dir="ltr" class="gmail_attr">2026년 11월 16일 (월) 오전 10:00, Alice &lt;alice@test.local&gt;님이 작성:<br></div>',
  '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
  '<div dir="ltr">첫 번째 메일 — 회의 일정 잡아 주세요.</div>',
  '</blockquote></div></blockquote></div>',
].join('')

async function openThreadMail(extra: NonNullable<Parameters<typeof renderMail>[1]>['handlers'] = []) {
  const view = withSource({ subject: 'Re: Re: 회의 일정', fromName: '홍길동', fromAddress: 'gildong@test.local', bodyHtml: GMAIL_THREAD_BODY, bodyText: null }, extra)
  await openSource(view)
  return view
}
const olderToggle = () => screen.getByTestId('mail-compose-quote-older-toggle')

test('지난 원문이 든 메일에 답장하면 바로 앞 원문만 보이고 「⋯ 이전 원문 2통」 단추는 접혀 있다', async () => {
  const { user } = await openThreadMail()
  await user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-quote-frame')
  expect(olderToggle()).toHaveTextContent('⋯ 이전 원문 2통')
  expect(olderToggle()).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-compose-quote-older-frame')).not.toBeInTheDocument()
  const recent = screen.getByTestId('mail-compose-quote-frame').getAttribute('srcdoc')!
  expect(recent).toContain('세 번째 답장')
  expect(recent).toContain('<b>보낸 사람:</b> 홍길동')
  expect(recent).not.toContain('두 번째 메일')
  expect(recent).not.toContain('첫 번째 메일')
})

test('「⋯ 이전 원문」 단추를 누르면 지난 원문 프레임이 펼쳐지고, 다시 누르면 사라진다', async () => {
  const { user } = await openThreadMail()
  await user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-quote-frame')
  await user.click(olderToggle())
  const older = await screen.findByTestId('mail-compose-quote-older-frame')
  expect(olderToggle()).toHaveAttribute('aria-expanded', 'true')
  expect(olderToggle()).toHaveTextContent('⋯ 이전 원문 접기')
  expect(older.getAttribute('srcdoc')).toContain('두 번째 메일')
  expect(older.getAttribute('srcdoc')).toContain('첫 번째 메일')
  await user.click(olderToggle())
  await waitFor(() => expect(screen.queryByTestId('mail-compose-quote-older-frame')).not.toBeInTheDocument())
  expect(olderToggle()).toHaveAttribute('aria-expanded', 'false')
  expect(olderToggle()).toHaveTextContent('⋯ 이전 원문 2통')
})

test('지난 원문을 접어 둔 채 보내도 발송 본문에는 원문 전체(셋째 메일까지)가 실린다', async () => {
  const send = sendHandler()
  const { user } = await openThreadMail([send.handler])
  await user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-quote-older-toggle')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  const html = send.last().body.bodyHtml
  expect(html).toContain('세 번째 답장')
  expect(html).toContain('두 번째 메일')
  expect(html).toContain('첫 번째 메일 — 회의 일정 잡아 주세요.')
})

test('지난 원문이 없는 메일에 답장하면 「⋯ 이전 원문」 단추가 없고 원문 프레임은 그대로 있다', async () => {
  const { user } = await openQuoteMail()
  await user.click(screen.getByTestId('mail-reply'))
  expect(await screen.findByTestId('mail-compose-quote-frame')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-compose-quote-older-toggle')).not.toBeInTheDocument()
})

// 참조·숨은참조 입력은 같은 Fragment 아래 형제라 key 가 서로 달라야 한다(WP-1594). 둘 다 작성 회차(instanceId)만 key 로 쓰면
// React 가 중복 key 경고를 내고 한쪽을 잘못 재사용·누락할 수 있다. 회차가 바뀌면 다시 그려 쓰던 조각을 버리는 의도(WP-945)도 함께 본다.
test('참조/숨은참조를 펼쳐도 형제 key 중복 경고가 없고 칸이 하나씩 보이며, 새 작성에서는 쓰던 조각이 비워진다(WP-1594)', async () => {
  const errors = vi.spyOn(console, 'error')
  // 조각을 남긴 채 닫으면 임시저장한다 — 그 요청을 받아 준다.
  const drafts = draftPosts()
  const { user } = renderMail('/mail/1', { handlers: [drafts.handler] })
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(await screen.findByRole('button', { name: '참조/숨은참조' }))
  expect(await screen.findAllByTestId('mail-compose-cc')).toHaveLength(1)
  expect(screen.getAllByTestId('mail-compose-bcc')).toHaveLength(1)
  const dup = errors.mock.calls.map((c) => c.map(String).join(' ')).filter((m) => /two children with the same key/i.test(m))
  expect(dup).toEqual([])

  // 참조 칸에 칩으로 굳지 않은 조각을 남긴 채 닫고 새로 열면 — 새 회차라 조각이 넘어오지 않는다.
  await user.type(screen.getByTestId('mail-compose-cc'), 'half-typed')
  await user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-cc')).not.toBeInTheDocument())
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(await screen.findByRole('button', { name: '참조/숨은참조' }))
  expect(await screen.findByTestId('mail-compose-cc')).toHaveValue('')
})

// ── 인용문 인라인 이미지(mail-quote, WP-69) ─────────────────────────────────────────────

async function openInlineMail(extra: NonNullable<Parameters<typeof renderMail>[1]>['handlers'] = []) {
  const view = withSource(
    {
      subject: '킥오프 참석자 조사',
      fromName: '남태현',
      fromAddress: 'thnam@test.local',
      bodyText: null,
      bodyHtml: '<p>회신 부탁드립니다.</p><img id="q-inline" src="cid:7dc8b642.png"><img id="q-gone" src="cid:none.png">',
      attachments: [
        { id: 21, filename: '7dc8b642.png', contentType: 'image/png', sizeBytes: 4, contentId: null },
        { id: 22, filename: '참석자조사.xlsx', contentType: 'application/vnd.ms-excel', sizeBytes: 100, contentId: null },
      ],
    },
    [
      ...(extra ?? []),
      http.get('/api/v1/mail/attachments/21/content', () =>
        new HttpResponse(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } }),
      ),
    ],
  )
  await openSource(view)
  return view
}

test('답장은 cid: 를 유지한 본문과 재첨부 대상(inlineImages)을 싣고, 맞는 첨부가 없는 cid 이미지는 뺀다', async () => {
  const send = sendHandler()
  const { user } = await openInlineMail([send.handler])
  await user.click(screen.getByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-quote')
  await waitFor(() => expect(screen.getByTestId('mail-compose-quote-frame').getAttribute('srcdoc')).toMatch(/id="q-inline" src="data:image\/png;base64,/))
  expect(screen.getByTestId('mail-compose-quote-frame').getAttribute('srcdoc')).not.toContain('q-gone')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  const sent = send.last().body
  expect(sent.bodyHtml).toContain('src="cid:7dc8b642.png"')
  expect(sent.bodyHtml).not.toContain('data:image')
  expect(sent.bodyHtml).not.toContain('cid:none.png')
  expect(sent.inlineImages).toEqual([{ attachmentId: 21, contentId: '7dc8b642.png' }])
})

test('전달도 인라인 이미지를 재첨부 대상으로 싣는다', async () => {
  const send = sendHandler()
  const { user } = await openInlineMail([send.handler])
  await user.click(screen.getByTestId('mail-forward'))
  await user.click(await screen.findByTestId('mail-compose-to'))
  await user.paste('peer@test.local')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.inlineImages).toEqual([{ attachmentId: 21, contentId: '7dc8b642.png' }])
  // 작성 문맥(WP-1786) — 대기 행이 전달·원본 연결을 남겨, 되돌리거나 임시보관함에서 다시 열어도 인용문을 다시 만든다.
  expect(send.last().body).toMatchObject({ mode: 'forward', sourceMessageId: 5, quoteRemoved: false, inReplyToMessageId: null })
})

test('인용문을 제거하면 재첨부 대상도 보내지 않는다', async () => {
  const send = sendHandler()
  const { user } = await openInlineMail([send.handler])
  await user.click(screen.getByTestId('mail-reply'))
  await user.click(await screen.findByTestId('mail-compose-quote-remove'))
  await typeBody(user, '인용 없이 회신')
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.inlineImages).toBeUndefined()
  // 인용문을 지운 답장 — 되돌려 열어도 인용문이 되살아나지 않게 지움 상태를 함께 싣는다(WP-1786).
  expect(send.last().body).toMatchObject({ mode: 'reply', sourceMessageId: 5, quoteRemoved: true, inReplyToMessageId: 5 })
})

test('서버가 인라인 이미지 용량 초과(400)로 거부하면 그 문구를 보이고 도크를 유지한다', async () => {
  const msg = '원본 메일의 이미지가 너무 커요(지금 11.0MB, 최대 10MB). 인용문을 제거하고 보내세요'
  const send = sendHandler(() => HttpResponse.json({ status: 400, error: 'Bad Request', message: msg }, { status: 400 }))
  const { user } = await openInlineMail([send.handler])
  await user.click(screen.getByTestId('mail-reply'))
  await user.click(await screen.findByTestId('mail-compose-send'))
  expect(await screen.findByText(msg)).toBeInTheDocument()
  expect(screen.getByTestId('mail-compose-dock')).toBeInTheDocument()
})

// ── 초안 코칭(mail-coaching) ─────────────────────────────────────────────

const coachHandler = (reply: () => Response = () => HttpResponse.json({ notes: [{ dimension: 'TONE', message: '명령조가 강합니다' }], improvedBodyHtml: '<p>다듬은 개선본입니다</p>' })) =>
  record<{ bodyHtml: string; bodyText: string }>('post', '/api/v1/mail/draft-coaching', reply)

async function openReplyForCoaching(coach = coachHandler()) {
  const view = renderMail('/mail/1', {
    accounts: [mailAccount({ aiEnabled: true })],
    handlers: [
      coach.handler,
      http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 7, fromAddress: 'alice@example.com' })])),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, fromAddress: 'alice@example.com', bodyText: '원문' }))),
      http.get('/api/v1/mail/messages/7/summary', () => HttpResponse.json({ summary: '• 요약' })),
    ],
  })
  await view.user.click(await screen.findByTestId('mail-row-7'))
  await view.user.click(await screen.findByTestId('mail-reply'))
  await screen.findByTestId('mail-compose-dock')
  return { ...view, coach }
}

test('AI 검토 탭 → 노트·개선본(격리 프레임) → 개선본으로 교체하면 본문이 바뀌고 인용문은 남으며, 요청엔 인용문이 없다', async () => {
  const { user, coach } = await openReplyForCoaching()
  await typeBody(user, '자료 빨리 보내주세요')
  await user.click(screen.getByTestId('mail-review-tab'))
  expect(await screen.findByTestId('mail-coaching-note')).toHaveTextContent('명령조가 강합니다')
  const improved = screen.getByTestId('mail-coaching-improved')
  await waitFor(() => expect(improved.getAttribute('srcdoc')).toContain('다듬은 개선본입니다'))
  expect(improved.getAttribute('srcdoc')).toContain(SANDBOX_HEAD)
  // #765 — 코칭 요청에 남의 원문(인용문)이 실리지 않는다. 백엔드는 bodyText 만 읽으므로 그 필드가 실제 관문이다.
  const req = coach.last().body
  expect(req.bodyHtml).toContain('자료 빨리 보내주세요')
  expect(req.bodyHtml).not.toContain('wp_quote')
  expect(req.bodyHtml).not.toContain('보낸 사람:')
  expect(req.bodyText).toContain('자료 빨리 보내주세요')
  expect(req.bodyText).not.toContain('보낸 사람:')
  expect(req.bodyText).not.toContain('원문')
  await user.click(screen.getByTestId('mail-coaching-apply'))
  await waitFor(() => expect(screen.getByTestId('mail-composer-body')).toHaveTextContent('다듬은 개선본입니다'))
  expect(screen.getByTestId('mail-compose-quote')).toBeInTheDocument()
})

test('AI 꺼짐(503) → 서버 문구를 검토 탭 안에 안내한다', async () => {
  const msg = '이 계정은 AI 비서가 꺼져 있습니다. 계정 설정에서 켜주세요.'
  const { user } = await openReplyForCoaching(coachHandler(() => HttpResponse.json({ message: msg }, { status: 503 })))
  await typeBody(user, 'AI 꺼진 상태 테스트')
  await user.click(screen.getByTestId('mail-review-tab'))
  expect(await screen.findByTestId('mail-coaching-error')).toHaveTextContent(msg)
})

test('서식을 넣고 보내면 bodyHtml 에 인라인 style 과 표가 실리고 class 는 없다(WP-1524)', async () => {
  const send = sendHandler()
  const { user } = renderMail('/mail/1', { handlers: [send.handler] })
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('bob@example.com')
  fireEvent.change(screen.getByTestId('mail-compose-subject'), { target: { value: '서식 메일' } })
  await typeBody(user, '빨간 글씨')
  // 본문 전체를 고른 뒤 서식 줄을 펼쳐 글자색 빨강을 건다
  await user.keyboard('{Control>}a{/Control}')
  await user.click(screen.getByRole('button', { name: '서식' }))
  await user.click(await screen.findByRole('button', { name: '글자색' }))
  await user.click(await screen.findByRole('menuitem', { name: '글자색 빨강' }))
  // 선택을 접어 커서를 글 끝에 두고 2×2 표를 격자에서 고른다
  await user.keyboard('{ArrowRight}')
  await user.click(screen.getByRole('button', { name: '표 넣기' }))
  const grid = await screen.findByTestId('mail-table-grid')
  await user.click(within(grid).getByRole('button', { name: '2행 2열 표' }))
  await user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  const html = send.last().body.bodyHtml
  expect(html).toContain('color: #dc2626')
  expect(html).toContain('<th ')
  expect(html).toContain('<table')
  expect(html).not.toContain('class=')
})

// ── 보내기 대기열 되돌리기(WP-1786) ─────────────────────────────────────
// 보내기는 서버 대기열에 올라가고 10초 안에 되돌릴 수 있다 — 되돌리면 서버가 돌려준 임시보관으로 쓰기 창이 다시 열린다(완료 기준 1).

test('보낸 뒤 「메일 보냄 · 되돌리기」 → cancel-send → 같은 받는사람·제목으로 쓰기 창이 다시 열린다', async () => {
  const send = record<SendBody & { draftId?: number }>('post', '/api/v1/mail/accounts/1/send', () =>
    HttpResponse.json({ draftId: 88, sendAt: '2026-11-19T00:00:10Z' }),
  )
  const cancel = record('post', '/api/v1/mail/drafts/88/cancel-send', () =>
    HttpResponse.json(draftDetail({ id: 88, to: ['rcpt@test.local'], subject: '되돌릴 메일', bodyHtml: '<p>되돌릴 본문</p>', bodyText: '되돌릴 본문', version: 2 })),
  )
  // 되돌린 작성은 저장 안 된 작성으로 열려 곧 쓰기 형태로 다시 저장한다(PUT).
  const view = renderMail('/mail/1', { handlers: [send.handler, cancel.handler, http.put('/api/v1/mail/drafts/88', () => HttpResponse.json({ version: 9, updatedAt: '2026-11-19T00:00:20Z', attachmentCount: 0 }))] })
  await view.user.click(await screen.findByTestId('mail-compose-new'))
  await view.user.click(screen.getByTestId('mail-compose-to'))
  await view.user.paste('rcpt@test.local')
  await view.user.click(screen.getByTestId('mail-compose-subject'))
  await view.user.paste('되돌릴 메일')
  await view.user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  expect(await screen.findByText('메일 보냄')).toBeInTheDocument()

  await view.user.click(screen.getByRole('button', { name: '되돌리기' }))
  await waitFor(() => expect(cancel.calls).toHaveLength(1))
  await waitFor(() => expect(screen.getByTestId('mail-compose-subject')).toHaveValue('되돌릴 메일'))
  expect(chips('to')).toEqual(['rcpt@test.local'])
  expect(screen.getByTestId('mail-composer-body')).toHaveTextContent('되돌릴 본문')
})

test('되돌리기가 늦으면(409 ALREADY_SENDING) 「이미 보냄」을 알리고 쓰기 창을 열지 않는다', async () => {
  const send = record('post', '/api/v1/mail/accounts/1/send', () => HttpResponse.json({ draftId: 89, sendAt: '2026-11-19T00:00:10Z' }))
  const cancel = record('post', '/api/v1/mail/drafts/89/cancel-send', () =>
    HttpResponse.json({ status: 409, message: '이미 보내는 중이에요', errors: { code: 'ALREADY_SENDING' } }, { status: 409 }),
  )
  const view = renderMail('/mail/1', { handlers: [send.handler, cancel.handler] })
  await view.user.click(await screen.findByTestId('mail-compose-new'))
  await view.user.click(screen.getByTestId('mail-compose-to'))
  await view.user.paste('rcpt@test.local')
  await view.user.click(screen.getByTestId('mail-compose-send'))
  await view.user.click(await screen.findByRole('button', { name: '되돌리기' }))
  expect(await screen.findByText('이미 보냄')).toBeInTheDocument()
  expect(cancel.calls).toHaveLength(1)
  expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument()
})

test('되돌린 전달은 원본 메일로 인용 블록을 다시 만든다 — 본문에 인용문이 두 번 붙지 않는다(WP-1786)', async () => {
  const send = record<SendBody>('post', '/api/v1/mail/accounts/1/send', () => HttpResponse.json({ draftId: 92, sendAt: '2026-11-19T00:00:10Z' }))
  const cancel = record('post', '/api/v1/mail/drafts/92/cancel-send', () =>
    HttpResponse.json(
      draftDetail({
        id: 92,
        mode: 'forward',
        sourceMessageId: 5,
        to: ['peer@test.local'],
        subject: 'Fwd: 킥오프 참석자 조사',
        bodyHtml: '<p>참고하세요</p><div class="wp_quote gmail_quote"><hr><p>회신 부탁드립니다.</p></div>',
        inReplyToMessageId: null,
      }),
    ),
  )
  const { user } = await openInlineMail([send.handler, cancel.handler, http.put('/api/v1/mail/drafts/92', () => HttpResponse.json({ version: 9, updatedAt: '2026-11-19T00:00:20Z', attachmentCount: 0 }))])
  await user.click(screen.getByTestId('mail-forward'))
  await user.click(await screen.findByTestId('mail-compose-to'))
  await user.paste('peer@test.local')
  await user.click(screen.getByTestId('mail-compose-send'))
  await user.click(await screen.findByRole('button', { name: '되돌리기' }))
  await waitFor(() => expect(cancel.calls).toHaveLength(1))
  const quote = await screen.findByTestId('mail-compose-quote')
  // 원본으로 다시 만든 전달 카드 — 제목·보낸 사람이 채워진다.
  expect(quote).toHaveTextContent('킥오프 참석자 조사')
  expect(quote).toHaveTextContent('남태현')
  expect(screen.getByTestId('mail-composer-body')).toHaveTextContent('참고하세요')
  expect(screen.getByTestId('mail-composer-body')).not.toHaveTextContent('회신 부탁드립니다')
})

test('되돌린 메일은 고치지 않고 닫아도 쓰기 형태로 다시 저장한다 — 인용문(wp_quote)·cid 이미지가 남지 않는다(WP-1786)', async () => {
  const send = record('post', '/api/v1/mail/accounts/1/send', () => HttpResponse.json({ draftId: 93, sendAt: '2026-11-19T00:00:10Z' }))
  // 서버 행은 보내기 요청 형태 그대로다 — 본문 뒤 인용문, 붙여 넣은 이미지는 cid.
  const cancel = record('post', '/api/v1/mail/drafts/93/cancel-send', () =>
    HttpResponse.json(
      draftDetail({
        id: 93,
        mode: 'forward',
        sourceMessageId: null,
        to: ['rcpt@test.local'],
        subject: '되돌린 전달',
        bodyHtml: '<p>참고 <img src="cid:pasted-701@genia-works"></p><div class="wp_quote gmail_quote"><hr><p>원문</p></div>',
        inlineUploads: [{ attachmentId: 701, contentId: 'pasted-701@genia-works' }],
        attachments: [{ id: 701, name: 'image.png', size: 68, mimeType: 'image/png', source: 'upload' }],
        version: 4,
      }),
    ),
  )
  const put = record<{ bodyHtml: string; version: number; inlineUploads: unknown[] }>('put', '/api/v1/mail/drafts/93', () =>
    HttpResponse.json({ version: 5, updatedAt: '2026-11-19T00:00:20Z', attachmentCount: 1 }),
  )
  const view = renderMail('/mail/1', {
    handlers: [
      send.handler,
      cancel.handler,
      put.handler,
      http.get('/api/v1/files/701/content', () => new HttpResponse('PNG', { headers: { 'content-type': 'image/png' } })),
    ],
  })
  await view.user.click(await screen.findByTestId('mail-compose-new'))
  await view.user.click(screen.getByTestId('mail-compose-to'))
  await view.user.paste('rcpt@test.local')
  await view.user.click(screen.getByTestId('mail-compose-send'))
  await view.user.click(await screen.findByRole('button', { name: '되돌리기' }))
  await waitFor(() => expect(screen.getByTestId('mail-compose-subject')).toHaveValue('되돌린 전달'))
  // 손대지 않고 바로 닫는다.
  await view.user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(put.calls).toHaveLength(1))
  const body = put.last().body
  expect(body.version).toBe(4)
  expect(body.bodyHtml).not.toContain('wp_quote')
  expect(body.bodyHtml).not.toContain('cid:pasted')
  expect(body.bodyHtml).toContain('/api/v1/files/701/content')
  expect(body.inlineUploads).toEqual([{ attachmentId: 701, contentId: 'pasted-701@genia-works' }])
})

// ── 받은 기밀 메일 답장·전달(WP-2030) ──────────────────────────────────

test('기밀 메일 답장 → 기밀 토글이 켜지고 제목 칸은 「Re: 단가」(머리말 제외)(WP-2030)', async () => {
  const view = withSource({ subject: '[기밀] 단가', confidential: true })
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  const toggle = await screen.findByRole('button', { name: '기밀' })
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('Re: 단가')
})

test('기밀 메일 전달 → 기밀 토글이 켜지고 제목 칸은 「Fwd: 단가」(WP-2030)', async () => {
  const view = withSource({ subject: '[기밀] 단가', confidential: true })
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-forward'))
  const toggle = await screen.findByRole('button', { name: '기밀' })
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('Fwd: 단가')
})

test('기밀이 아닌 메일 답장 → 기밀 토글은 꺼져 있다(WP-2030)', async () => {
  const view = withSource({ subject: '[기밀] 공지', confidential: false })
  await openSource(view)
  await view.user.click(screen.getByTestId('mail-reply'))
  const toggle = await screen.findByRole('button', { name: '기밀' })
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
})

// ── 수신인 칩 옮기기(WP-2150) ─────────────────────────────────────────
// 칩 메뉴 「참조로 옮기기」 로 옮긴 칩은 받는사람에서 빠지고 참조 맨 끝에 붙으며, 임시저장 본문의 to/cc 에 그대로 반영된다.
// 옮기는 동안 다른 칸에 쓰던 값(제목·참조 조각)은 그대로 남는다 — 셋 다 부모의 단일 칸 상태가 맡는다.

/** 임시보관함의 임시저장 하나 — 목록 행을 눌러 그 내용으로 작성창을 연다(서명 테스트와 같은 패턴). */
function draftRowHandlers(d: ReturnType<typeof draftDetail>) {
  const row = {
    id: d.id,
    accountId: d.accountId,
    mode: d.mode,
    to: d.to,
    subject: d.subject,
    preview: '',
    attachmentCount: 0,
    updatedAt: d.updatedAt,
  }
  return [
    http.get('/api/v1/mail/drafts', () => HttpResponse.json([row])),
    http.get('/api/v1/mail/drafts/count', () => HttpResponse.json({ count: 1 })),
    http.get(`/api/v1/mail/drafts/${d.id}`, () => HttpResponse.json(d)),
  ]
}

test('메뉴로 칩을 참조로 옮기면 받는사람에서 빠지고 참조 맨 끝에 보이며 임시저장 본문에 반영된다(WP-2150)', async () => {
  const d = draftDetail({ id: 7, to: ['hong@x.test', 'kim@x.test'], cc: ['lee@x.test'], subject: '주간 회의' })
  const put = record<{ to: string[]; cc: string[] }>('put', '/api/v1/mail/drafts/7', () =>
    HttpResponse.json({ id: 7, version: d.version + 1, updatedAt: d.updatedAt, attachmentCount: 0 }),
  )
  const view = renderMail('/mail/1?folder=drafts', { handlers: [...draftRowHandlers(d), put.handler] })
  await view.user.click(await screen.findByTestId('mail-draft-row-7'))
  await screen.findByTestId('mail-compose-to')
  await waitFor(() => expect(chips('to')).toEqual(['hong@x.test', 'kim@x.test']))

  // 받는사람 첫 칩(hong) 메뉴 → 「참조로 옮기기」.
  await view.user.click(screen.getAllByTestId('mail-compose-to-chip-menu')[0])
  await view.user.click(screen.getByRole('menuitem', { name: '참조로 옮기기' }))
  await waitFor(() => expect(chips('to')).toEqual(['kim@x.test']))
  await waitFor(() => expect(chips('cc')).toEqual(['lee@x.test', 'hong@x.test']))

  // 자동 저장(1.5초)이 임시저장 본문의 to/cc 에 옮긴 결과를 그대로 싣는다.
  await waitFor(() => {
    expect(put.calls.length).toBeGreaterThan(0)
    expect(put.last().body.to).toEqual(['kim@x.test'])
    expect(put.last().body.cc).toEqual(['lee@x.test', 'hong@x.test'])
  })
})

// 임시저장 본문뿐 아니라 발송 요청의 to/cc/bcc 도 옮긴 칸 그대로 가야 한다(완료 기준 8 — 발송 절반).
test('칩을 참조로 옮긴 뒤 보내면 발송 요청의 to/cc 에 옮긴 칸이 그대로 실린다(WP-2150 완료 기준 8)', async () => {
  const send = sendHandler()
  const d = draftDetail({ id: 8, to: ['hong@x.test', 'kim@x.test'], cc: ['lee@x.test'], subject: '주간 회의' })
  const view = renderMail('/mail/1?folder=drafts', { handlers: [...draftRowHandlers(d), send.handler] })
  await view.user.click(await screen.findByTestId('mail-draft-row-8'))
  await screen.findByTestId('mail-compose-to')
  await waitFor(() => expect(chips('to')).toEqual(['hong@x.test', 'kim@x.test']))

  await view.user.click(screen.getAllByTestId('mail-compose-to-chip-menu')[0])
  await view.user.click(screen.getByRole('menuitem', { name: '참조로 옮기기' }))
  await waitFor(() => expect(chips('to')).toEqual(['kim@x.test']))
  await waitFor(() => expect(chips('cc')).toEqual(['lee@x.test', 'hong@x.test']))

  await view.user.click(screen.getByTestId('mail-compose-send'))
  await waitFor(() => expect(send.calls).toHaveLength(1))
  expect(send.last().body.to).toEqual(['kim@x.test'])
  expect(send.last().body.cc).toEqual(['lee@x.test', 'hong@x.test'])
})

// 완료 기준 8 — 저장한 뒤 다시 여는 왕복까지 본다. PUT 이 오면 서버 초안을 그대로 바꿔 다음 오픈이 저장한 내용을 돌려 준다.
test('옮긴 칸을 임시저장하고 닫았다가 다시 열면 그 칸 그대로 보인다(WP-2150 완료 기준 8)', async () => {
  const d = draftDetail({ id: 9, to: ['hong@x.test', 'kim@x.test'], cc: ['lee@x.test'], subject: '주간 회의' })
  const put = record<{ to: string[]; cc: string[] }>('put', '/api/v1/mail/drafts/9', (call) => {
    d.to = call.body.to
    d.cc = call.body.cc
    d.version += 1
    return HttpResponse.json({ id: 9, version: d.version, updatedAt: d.updatedAt, attachmentCount: 0 })
  })
  const view = renderMail('/mail/1?folder=drafts', { handlers: [...draftRowHandlers(d), put.handler] })
  await view.user.click(await screen.findByTestId('mail-draft-row-9'))
  await screen.findByTestId('mail-compose-to')
  await waitFor(() => expect(chips('to')).toEqual(['hong@x.test', 'kim@x.test']))

  await view.user.click(screen.getAllByTestId('mail-compose-to-chip-menu')[0])
  await view.user.click(screen.getByRole('menuitem', { name: '참조로 옮기기' }))
  await waitFor(() => expect(chips('cc')).toEqual(['lee@x.test', 'hong@x.test']))
  await waitFor(() => expect(put.calls.length).toBeGreaterThan(0))

  // 닫고 같은 임시저장을 다시 연다 — 저장한 to/cc 가 칸에 그대로 남았는지(왕복) 본다.
  await view.user.click(screen.getByTestId('mail-compose-close'))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-to')).toBeNull())
  await view.user.click(await screen.findByTestId('mail-draft-row-9'))
  await screen.findByTestId('mail-compose-to')
  await waitFor(() => expect(chips('to')).toEqual(['kim@x.test']))
  await waitFor(() => expect(chips('cc')).toEqual(['lee@x.test', 'hong@x.test']))
})

test('받는사람 칩을 옮긴 뒤에도 제목과 참조 칸에 쓰던 값은 그대로 남는다(WP-2150)', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  // 받는사람 — 붙여 넣은 주소 뒤 쉼표로 칩을 굳힌다.
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('hong@x.test,')
  await waitFor(() => expect(chips('to')).toEqual(['hong@x.test']))
  // 제목, 그리고 아직 조각(쉼표 없음)인 참조 값을 넣는다.
  await user.click(screen.getByRole('button', { name: '참조/숨은참조' }))
  await user.click(screen.getByTestId('mail-compose-subject'))
  await user.paste('주간 회의')
  await user.click(screen.getByTestId('mail-compose-cc'))
  await user.paste('lee@x.test')

  // 받는사람 칩을 참조로 옮긴다 — 이동이 실제로 일어났음을 먼저 본다.
  await user.click(screen.getAllByTestId('mail-compose-to-chip-menu')[0])
  await user.click(screen.getByRole('menuitem', { name: '참조로 옮기기' }))
  await waitFor(() => expect(chips('cc')).toContain('hong@x.test'))
  expect(chips('to')).toEqual([])

  // 제목·참조에 쓰던 값은 그대로 남는다(참조는 조각이 칩이 되었든 글자 그대로).
  expect(screen.getByTestId('mail-compose-subject')).toHaveValue('주간 회의')
  const cc = screen.getByTestId('mail-compose-cc') as HTMLInputElement
  expect([...chips('cc'), cc.value]).toContain('lee@x.test')
})

test('칩 이름 단추의 스크린리더 안내는 영어 기본이 아니라 한국어 칩 메뉴 사용법이다(WP-2150)', async () => {
  const { user } = renderMail('/mail/1')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('hong@x.test,')
  await waitFor(() => expect(chips('to')).toEqual(['hong@x.test']))
  // 초점을 준 끌기 단추는 aria-describedby 로 dnd-kit 안내를 읽힌다 — 기본은 영어 "Space 로 집으라"인데
  // KeyboardSensor 가 없어 거짓이고, 키보드로 옮기는 길은 칩 메뉴다(WP-2150 최종 리뷰, 완료 기준 9).
  const menuButton = screen.getByTestId('mail-compose-to-chip-menu')
  const describedBy = menuButton.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  const instructions = describedBy!
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
  expect(instructions).toMatch(/[가-힣]/)
  expect(instructions).not.toContain('To pick up')
  expect(instructions).toContain('메뉴')
})

/** 내 그룹 한 줄(개발 주간회의) — 받는사람 그룹 넣기를 실제 도크 배선에서 확인할 때 쓴다(WP-2150 2차 반려 ①). */
const weeklyGroupTree = { shared: [], personal: [personalNode({ id: 20, name: '개발 주간회의' })] }
/** 그 그룹의 지금 구성원 — 인원 수(3)와 고를 때 받아 푸는 목록이 같은 데이터여야 토스트 문구가 나온다. */
const weeklyGroupMembers: UserGroupMemberHit[] = [
  { targetType: 'MEMBER', targetId: 11, name: '김개발', email: 'kim@iacloud.kr', title: null, organization: null, groupId: 20, groupPath: [] },
  { targetType: 'EXTERNAL', targetId: 100, name: 'David Han', email: 'dhan@partner.co.kr', title: null, organization: null, groupId: 20, groupPath: [] },
  { targetType: 'EXTERNAL', targetId: 101, name: 'Erin', email: 'erin@partner.co.kr', title: null, organization: null, groupId: 20, groupPath: [] },
]

// MailRecipientInput.test.tsx 는 MailComposeDock 의 배선(칩 조작마다 chipOpSeq 올리기)을 흉내 난 하네스라, 그 테스트만으로는
// 진짜 도크가 chipOpSeq 를 넘기지 않는 한 실수로도 통과한다. 이 파일은 진짜 MailComposeDock 에서 같은 상황을 다시 본다.
test('구성원을 받는 사이 실제 작성 도크에서 칩을 빼도 그룹 넣기가 끊기지 않는다(WP-2150 2차 반려 ①)', async () => {
  let release: () => void = () => {}
  let gated = false
  const gate = new Promise<void>((r) => (release = r))
  const { user } = renderMail('/mail/1', {
    handlers: [
      http.get('/api/v1/user-groups', () => HttpResponse.json(weeklyGroupTree)),
      http.get('/api/v1/user-groups/member-counts', () => HttpResponse.json([{ groupId: 20, total: 3, external: 2 }])),
      http.get('/api/v1/user-groups/20/members/search', async () => {
        if (gated) await gate
        return HttpResponse.json(weeklyGroupMembers)
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-compose-new'))
  // 받는사람에 하나 미리 넣어 둔다 — 받는 도중에 뺄 칩이 있어야 한다.
  await user.click(screen.getByTestId('mail-compose-to'))
  await user.paste('hong@x.test,')
  await waitFor(() => expect(chips('to')).toEqual(['hong@x.test']))
  // 부서 글자를 친다 — 조직·그룹 후보 아래 「개발 주간회의」가 인원 수와 함께 나온다.
  await user.type(screen.getByTestId('mail-compose-to'), '주간')
  await screen.findByTestId('mail-recipient-group-suggestion')
  await waitFor(() => expect(screen.getByTestId('mail-recipient-group-count')).toHaveTextContent('3명'))

  gated = true
  await user.click(screen.getByTestId('mail-recipient-group-suggestion'))
  // 받는 도중에 칸 안에서 앞 칩을 뺀다 — 작성 도크가 칸 상태를 고친 것이지 바깥이 값을 통째로 바꾼 게 아니다.
  await user.click(screen.getByRole('button', { name: 'hong@x.test 빼기' }))
  release()

  expect(await screen.findByText('개발 주간회의에서 3명을 넣었습니다.')).toBeInTheDocument()
  expect(chips('to')).toEqual(['김개발 <kim@iacloud.kr>', 'David Han <dhan@partner.co.kr>', 'Erin <erin@partner.co.kr>'])
})

test('작성 도크가 열린 상태에서 최소화 단추에 초점 있으면 Esc 는 읽기 창을 닫지 않는다', async () => {
  const { user, location } = renderMail('/mail/1?messageId=7', {
    handlers: [
      http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 7, seen: true })])),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, seen: true }))),
    ],
  })
  await screen.findByTestId('mail-detail')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await screen.findByTestId('mail-compose-dock')
  screen.getByTestId('mail-compose-minimize').focus()
  await user.keyboard('{Escape}')
  // 닫힘이 늦게(주소 이동 정리 뒤) 와도 잡아내도록 — 비동기 이동이 끝날 틱을 흘린 뒤 주소에 messageId=7 이 남아 있는지 본다
  // (waitFor 는 첫 확인에서 통과해 늦은 닫힘을 놓쳤다 — WP-3022 리뷰 후속 3).
  await settleHistory()
  expect(location()).toContain('messageId=7')
  expect(screen.getByTestId('mail-detail')).toBeInTheDocument()
})

test('작성 도크가 열린 상태에서 초점이 도크 밖(body)이어도 Esc 는 상세를 닫지 않는다', async () => {
  const { user, location } = renderMail('/mail/1?messageId=7', {
    handlers: [
      http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 7, seen: true })])),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, seen: true }))),
    ],
  })
  await screen.findByTestId('mail-detail')
  await user.click(await screen.findByTestId('mail-compose-new'))
  await screen.findByTestId('mail-compose-dock')
  // 가드가 e.target 만 보던 때는 도크 밖에서 누른 Esc 가 상세를 닫아 글 쓰는 중 읽기가 사라졌다 — 도크 열림 상태로 가드한다(WP-3022 리뷰 후속 2).
  fireEvent.keyDown(document.body, { key: 'Escape' })
  await settleHistory()
  expect(location()).toContain('messageId=7')
  expect(screen.getByTestId('mail-detail')).toBeInTheDocument()
})
