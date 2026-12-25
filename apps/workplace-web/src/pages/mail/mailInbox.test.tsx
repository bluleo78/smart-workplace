// 받은편지함(목록·상세·검색·동기화·보기·회신필요·AI 요약 카드) — 화면 테스트(WP-984, WP-995).
// 목록 쿼리 파라미터·빈 상태 문구·배지·읽음 반영·딥링크 선택·계정 전환·동기화 토스트는 브라우저 없이 판정되므로
// e2e/pages/mail/mail-inbox.spec.ts·mail.spec.ts 에서 옮겼다. 메일 화면 배선(@wiring)·좁은 화면 마스터-디테일·다운로드·
// iframe 이미지 디코딩·새 탭 링크·다크 본문 색·행 막대/토글 기하는 mail-inbox.spec.ts 의 E2E 가 지킨다.
// 메일 모듈(사이드바 + 받은편지함 + 작성 도크)만 renderScreen 으로 띄운다(testkit-b4).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import { gate } from '@/test/loadErrorRetry'
import type { EmailMessageSummary } from '@/types/mailMessage'

import { detail, mailAccount, summary } from '../../../e2e/factories/mail.factory'

const LIST = '/api/v1/mail/accounts/1/messages'

afterEach(() => {
  vi.useRealTimers()
})

/** 목록 두 건(10: 첨부·안 읽음, 11: 밥·읽음) — query 파라미터가 있으면 제목·발신자로 거른다(E2E stubMessages 와 같음). */
const twoRows = (): EmailMessageSummary[] => [
  summary(),
  summary({ id: 11, fromName: '밥', fromAddress: 'bob@example.com', subject: '점심 메뉴', snippet: '오늘 점심 뭐 드실래요', seen: true, hasAttachment: false }),
]
const searchableList = () =>
  record('get', LIST, ({ url }) => {
    const q = url.searchParams.get('query')?.toLowerCase() ?? ''
    const all = twoRows()
    const items = q
      ? all.filter((m) => [m.subject, m.fromName, m.fromAddress].some((s) => (s ?? '').toLowerCase().includes(q)))
      : all
    return HttpResponse.json(items)
  })

const detailHandler = (id = 10, over: Parameters<typeof detail>[0] = {}) =>
  http.get(`/api/v1/mail/messages/${id}`, () => HttpResponse.json(detail({ id, ...over })))

// ── 목록·검색 ─────────────────────────────────────────────

test('메일 행은 버튼이 아니고, 행 안 열기 버튼이 발신자+제목 이름을 갖는다 — 스니펫은 빠진다(#699·WP-1550)', async () => {
  renderMail('/mail/1', { messages: twoRows() })
  const row = await screen.findByTestId('mail-row-10')
  // WP-3162: 버튼이 아니라 목록 항목이다.
  expect(row).toHaveAttribute('role', 'listitem')
  expect(row).not.toHaveAttribute('tabindex')
  const open = screen.getByTestId('mail-row-open-10')
  expect(open.tagName).toBe('BUTTON')
  expect(open).toHaveAccessibleName('앨리스 프로젝트 회의 안내')
  expect(open.getAttribute('aria-label')).not.toContain('내일 오후 2시에 회의를 진행합니다')
})

test('열기 버튼에 초점을 두고 Enter·Space 로 메일이 열리고, 상세 요청은 한 번이다(WP-1550)', async () => {
  const d10 = record('get', '/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10 })))
  const d11 = record('get', '/api/v1/mail/messages/11', () => HttpResponse.json(detail({ id: 11, subject: '점심 메뉴' })))
  const { user, location } = renderMail('/mail/1', { messages: twoRows(), handlers: [d10.handler, d11.handler] })
  const open10 = await screen.findByTestId('mail-row-open-10')
  open10.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(location()).toMatch(/messageId=10/))
  expect(await screen.findByTestId('mail-detail')).toBeInTheDocument()
  expect(d10.calls.length).toBe(1)
  expect(open10).toHaveAttribute('aria-current', 'true')
  const open11 = screen.getByTestId('mail-row-open-11')
  open11.focus()
  await user.keyboard(' ')
  await waitFor(() => expect(location()).toMatch(/messageId=11/))
  await waitFor(() => expect(d11.calls.length).toBe(1))
  expect(open11).toHaveAttribute('aria-current', 'true')
  expect(open10).not.toHaveAttribute('aria-current')
})

test('행의 빈 곳(제목 줄)을 클릭해도 열리고, 열기 버튼 클릭은 상세를 한 번만 부른다(WP-1550)', async () => {
  const d10 = record('get', '/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10 })))
  const d11 = record('get', '/api/v1/mail/messages/11', () => HttpResponse.json(detail({ id: 11, subject: '점심 메뉴' })))
  const { user, location } = renderMail('/mail/1', { messages: twoRows(), handlers: [d10.handler, d11.handler] })
  await user.click(within(await screen.findByTestId('mail-row-10')).getByText('프로젝트 회의 안내'))
  await waitFor(() => expect(location()).toMatch(/messageId=10/))
  expect(await screen.findByTestId('mail-detail')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-open-11'))
  await waitFor(() => expect(location()).toMatch(/messageId=11/))
  await waitFor(() => expect(d11.calls.length).toBe(1))
})

test('검색어를 넣으면 query 파라미터로 다시 받아 걸러진 목록만 보인다', async () => {
  const list = searchableList()
  const { user } = renderMail('/mail/1', { handlers: [list.handler] })
  await screen.findByTestId('mail-row-11')
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-search'))
  await user.paste('점심')
  // 새 검색 결과가 그려질 때까지(요청 중엔 목록이 잠깐 비어 10 이 사라진 것처럼 보인다) 두 조건을 함께 기다린다.
  await waitFor(() => {
    expect(screen.queryByTestId('mail-row-10')).not.toBeInTheDocument()
    expect(screen.getByTestId('mail-row-11')).toBeInTheDocument()
  })
  expect(list.last().url.searchParams.get('query')).toBe('점심')
})

test('메일 검색은 헤더가 아니라 목록 칸 맨 위 키워드 필터(필터 줄)에 있다(WP-1355)', async () => {
  renderMail('/mail/1', { messages: twoRows() })
  const search = await screen.findByTestId('mail-search')
  expect(search).toHaveAttribute('placeholder', '제목·보낸사람')
  const list = screen.getByTestId('mail-list')
  expect(list).toContainElement(search)
  // 필터 줄이 목록 칸의 맨 위(숨은 구역 헤딩 h2 바로 뒤, WP-1889)이고, 받은편지함의 동기화·모두 읽음도 같은 줄에 합쳐졌다
  expect(list.firstElementChild?.tagName).toBe('H2') // 숨은 sr-only 구역 헤딩은 레이아웃에 자리를 차지하지 않는다
  // 위치 인덱스 대신 이름으로 찾은 헤딩의 바로 다음 형제가 필터 줄 바깥 루트(@container)여야 한다
  expect(within(list).getByRole('heading', { level: 2, name: '메일 목록' }).nextElementSibling).toBe(screen.getByTestId('mail-filter-line'))
  // 접근성 이름은 목적까지, 자리표시는 대상 필드만
  expect(search).toHaveAccessibleName('메일 필터: 제목·보낸사람')
  // 동기화 버튼은 키워드 뒤 왼쪽(chips), 모두 읽음은 오른쪽 끝 — DOM 순서 키워드 → 동기화 → 모두 읽음
  const syncBtn = screen.getByTestId('mail-sync')
  expect(search.compareDocumentPosition(syncBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(syncBtn.compareDocumentPosition(screen.getByTestId('mail-mark-all-read')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(within(screen.getByTestId('mail-filter-line')).getByTestId('mail-mark-all-read')).toBeInTheDocument()
  // 데스크톱 폭에서는 「모두 읽음」 글자가 보이는 라벨이다(sr-only 아님)
  expect(within(screen.getByTestId('mail-filter-line')).getByText('모두 읽음')).not.toHaveClass('sr-only')
  expect(screen.queryByLabelText('메일 검색')).not.toBeInTheDocument()
})

test('검색은 키 입력마다 다시 부르지 않고 300ms 디바운스 뒤 1회만 부른다(#814)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  const { location } = renderMail('/mail/1', { handlers: [list.handler] })
  const search = await screen.findByTestId('mail-search')
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(0))
  const initial = list.calls.length
  // 디바운스 타이머만 가상 시계로 돌린다 — 글자마다 onChange 가 나가게 접두어를 차례로 넣는다(키 입력과 같음).
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  for (const v of ['l', 'lu', 'lun', 'lunc', 'lunch']) fireEvent.change(search, { target: { value: v } })
  act(() => vi.advanceTimersByTime(299))
  // 299ms 까지는 검색어가 주소(=목록 쿼리 키)로 넘어가지 않는다.
  expect(location()).not.toMatch(/q=/)
  expect(list.calls.length).toBe(initial)
  act(() => vi.advanceTimersByTime(1000))
  expect(location()).toMatch(/q=lunch/)
  vi.useRealTimers()
  // 글자 수만큼이 아니라 정확히 1건만 더 나간다.
  await waitFor(() => expect(list.calls.length).toBe(initial + 1))
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(list.calls.length).toBe(initial + 1)
  expect(list.last().url.searchParams.get('query')).toBe('lunch')
})

test('snippet 없는 행은 미리보기 줄을 생략하고, 탭 제목은 「업무 · 메일」', async () => {
  renderMail('/mail/1', { messages: [summary(), summary({ id: 20, snippet: null })] })
  await screen.findByTestId('mail-row-20')
  expect(screen.getByTestId('mail-snippet-10')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-snippet-20')).not.toBeInTheDocument()
  await waitFor(() => expect(document.title).toBe('업무 · 메일 · Gen:iA Works'))
})

test('사이드바에 표준 LNB 타이틀 「메일」이 있다(#98)', async () => {
  renderMail('/mail/1', { messages: twoRows() })
  const sidebar = await screen.findByTestId('mail-sidebar')
  expect(within(sidebar).getByText('메일', { exact: true })).toBeInTheDocument()
})

// ── 계정 ─────────────────────────────────────────────

test('계정이 없으면 「계정 없음」 안내와 숨은 h1, 탭 제목은 화면 이름만', async () => {
  renderMail('/mail', { accounts: [] })
  const empty = await screen.findByTestId('mail-empty-accounts')
  expect(empty).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: '메일' })).toBeInTheDocument()
  // WP-2461: 데스크톱도 §B 4요소 — 제목 + 버튼 스타일 CTA(모바일과 같은 문구·이동 대상). CTA 는 Button asChild + Link 이므로 역할은 link다.
  // WP-3140: 사이드바도 같은 문구·CTA 라벨을 쓰므로 본문 빈 상태 영역(within(empty))에서 확인한다.
  expect(within(empty).getByText('연결된 메일 계정이 없습니다')).toBeInTheDocument()
  expect(within(empty).getByText('메일 계정을 연결하면 받은편지함을 여기서 볼 수 있습니다.')).toBeInTheDocument()
  expect(within(empty).getByRole('link', { name: '메일 계정 연결' })).toHaveAttribute('href', '/settings/mail')
  // WP-2461 redo: 데스크톱 CTA 도 모바일과 같은 testid — 어떤 분기에서도 같은 식별자로 찾는다.
  expect(screen.getByTestId('mail-connect-account')).toBeInTheDocument()
  expect(screen.getByTestId('mail-connect-account').closest('a')).toHaveAttribute('href', '/settings/mail')
  await waitFor(() => expect(document.title).toBe('메일 · Gen:iA Works'))
})

test.each(['/mail/99999', '/mail/abc', '/mail/99999?folder=drafts'])(
  '내 계정이 아닌 주소(%s)는 「찾을 수 없음」 안내, 목록 요청 없음(WP-926)',
  async (path) => {
    const list = record('get', '/api/v1/mail/accounts/:id/messages', () => HttpResponse.json(twoRows()))
    renderMail(path, { handlers: [list.handler] })
    expect(await screen.findByText('메일 계정을 찾을 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByText('새로고침 단추를 눌러보세요.')).not.toBeInTheDocument()
    // WP-1947 리뷰: 문구가 바뀌어도 빈 목록 자체가 없음을 지키도록 testid 로도 본다.
    expect(screen.queryByTestId('mail-list-empty')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('메일 계정을 찾을 수 없음 · 메일 · Gen:iA Works'))
    expect(list.calls).toEqual([])
  },
)

test('「메일함으로 돌아가기」는 첫 계정 메일함으로 보낸다(WP-926)', async () => {
  const { user, location } = renderMail('/mail/99999', { messages: twoRows() })
  await user.click(await screen.findByRole('button', { name: '메일함으로 돌아가기' }))
  await waitFor(() => expect(location()).toBe('/mail/1'))
  expect(await screen.findByTestId('mail-row-10')).toBeInTheDocument()
})

test('계정이 없을 때 계정 주소로 들어오면 /mail 의 계정 없음 안내로 보낸다(WP-926)', async () => {
  const { location } = renderMail('/mail/99999', { accounts: [] })
  expect(await screen.findByTestId('mail-empty-accounts')).toBeInTheDocument()
  expect(location()).toBe('/mail')
})

// ── 상세 선택 ─────────────────────────────────────────────

// WP-1364: Gen:iA Works 에서 보낸 메일이면 상세의 보낸 사람 옆에만 작은 표시가 붙는다(목록 행에는 없다).
test('Gen:iA Works 에서 보낸 메일은 상세 보낸 사람 옆에 표시가 있고 호버하면 툴팁이 뜬다(WP-1364)', async () => {
  renderMail('/mail/1?messageId=100', {
    messages: [summary({ id: 100, subject: '월간 보고서', seen: true })],
    handlers: [detailHandler(100, { subject: '월간 보고서', sentByGeniaWorks: true })],
  })
  const detailEl = await screen.findByTestId('mail-detail')
  const mark = await within(detailEl).findByTestId('mail-genia-mark')
  expect(within(mark).getByRole('img', { name: 'Gen:iA Works에서 보낸 메일' })).toBeInTheDocument()
  // 목록 행에는 표시가 없다.
  expect(within(screen.getByTestId('mail-row-100')).queryByTestId('mail-genia-mark')).not.toBeInTheDocument()
  fireEvent.focus(mark)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Gen:iA Works에서 보낸 메일')
})

test.each([[false], [undefined]])('sentByGeniaWorks=%s 이면 표시가 없다(WP-1364)', async (flag) => {
  renderMail('/mail/1?messageId=100', {
    messages: [summary({ id: 100, subject: '월간 보고서', seen: true })],
    handlers: [detailHandler(100, { subject: '월간 보고서', sentByGeniaWorks: flag })],
  })
  await screen.findByTestId('mail-detail')
  expect(screen.queryByTestId('mail-genia-mark')).not.toBeInTheDocument()
})

test('?messageId 로 직접 들어오면 그 메일이 선택돼 상세가 열린다(#474)', async () => {
  renderMail('/mail/1?messageId=100', {
    messages: [summary({ id: 100, subject: '월간 보고서', snippet: '이번 달 실적을 공유합니다', seen: false })],
    handlers: [detailHandler(100, { subject: '월간 보고서', bodyText: '이번 달 실적을 공유합니다.' })],
  })
  expect(await screen.findByTestId('mail-detail')).toHaveTextContent('월간 보고서')
})

test('제목이 보이지 않는 글자(제로폭 공백)뿐인 메일은 행·행 이름·상세에 「(제목 없음)」(WP-1110)', async () => {
  const zw = '\u200B\u200B'
  renderMail('/mail/1?messageId=100', {
    messages: [summary({ id: 100, fromName: '앨리스', subject: zw, snippet: '본문', seen: true })],
    handlers: [detailHandler(100, { subject: zw, bodyText: '본문' })],
  })
  const row = await screen.findByTestId('mail-row-100')
  expect(row).toHaveTextContent('(제목 없음)')
  expect(screen.getByTestId('mail-row-open-100')).toHaveAccessibleName('앨리스 (제목 없음)')
  expect(within(await screen.findByTestId('mail-detail')).getByRole('heading', { level: 2 })).toHaveTextContent('(제목 없음)')
})

test('제목이 머리말 「[기밀]」뿐인 기밀 메일은 머리말을 뺀 뒤 「(제목 없음)」으로 보인다(WP-2030·WP-1110)', async () => {
  renderMail('/mail/1?messageId=100', {
    messages: [summary({ id: 100, fromName: '앨리스', subject: '[기밀]', snippet: '본문', seen: true, confidential: true })],
    handlers: [detailHandler(100, { subject: '[기밀]', bodyText: '본문', confidential: true })],
  })
  const row = await screen.findByTestId('mail-row-100')
  expect(row).toHaveTextContent('(제목 없음)')
  expect(screen.getByTestId('mail-row-open-100')).toHaveAccessibleName('앨리스 (제목 없음) (기밀)')
  expect(within(await screen.findByTestId('mail-detail')).getByRole('heading', { level: 2 })).toHaveTextContent('(제목 없음)')
})

test('계정을 바꾸면 앞 계정의 선택이 풀리고 빈 상세 안내가 보인다(#474 회귀)', async () => {
  const { user, location } = renderMail('/mail/1?messageId=100', {
    accounts: [mailAccount(), mailAccount({ id: 2, emailAddress: 'work@example.com' })],
    handlers: [
      http.get(LIST, () => HttpResponse.json([summary({ id: 100, subject: '월간 보고서', seen: false })])),
      http.get('/api/v1/mail/accounts/2/messages', () => HttpResponse.json([])),
      detailHandler(100, { subject: '월간 보고서' }),
    ],
  })
  expect(await screen.findByTestId('mail-detail')).toHaveTextContent('월간 보고서')
  await user.click(screen.getByTestId('mail-account-switcher'))
  await user.click(await screen.findByTestId('mail-account-2'))
  await waitFor(() => expect(location()).toMatch(/^\/mail\/2/))
  const empty = await screen.findByTestId('mail-detail-empty')
  expect(empty).toHaveTextContent('메일을 선택하세요')
  expect(empty.querySelector('svg')).not.toBeNull()
})

test('메일을 열면 읽음 요청을 보내고 목록 행의 굵은 글씨·안 읽음 막대가 사라진다(#181·WP-155)', async () => {
  const read = record('post', '/api/v1/mail/messages/10/read')
  const { user } = renderMail('/mail/1', { messages: twoRows(), handlers: [detailHandler(), read.handler] })
  const row = await screen.findByTestId('mail-row-10')
  expect(row.querySelector('.font-semibold')).not.toBeNull()
  expect(screen.getByTestId('mail-unread-bar-10')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-unread-bar-11')).not.toBeInTheDocument()
  await user.click(row)
  await screen.findByTestId('mail-detail')
  await waitFor(() => expect(read.calls).toHaveLength(1))
  await waitFor(() => expect(screen.getByTestId('mail-row-10').querySelector('.font-semibold')).toBeNull())
  expect(screen.queryByTestId('mail-unread-bar-10')).not.toBeInTheDocument()
})

test('상세의 답장·전체답장·전달은 버튼이고, 답장을 누르면 인용문이 든 작성 도크가 열린다(#265)', async () => {
  const { user } = renderMail('/mail/1', { messages: twoRows(), handlers: [detailHandler()] })
  await user.click(await screen.findByTestId('mail-row-10'))
  for (const id of ['mail-reply', 'mail-reply-all', 'mail-forward']) {
    expect(await screen.findByTestId(id)).toHaveRole('button')
  }
  await user.click(screen.getByTestId('mail-reply'))
  expect(await screen.findByTestId('mail-compose-dock')).toBeInTheDocument()
  // 답장 인용문도 기본 펼침(WP-1746) — 토글 없이 원문 액자가 보인다.
  expect(screen.getByTestId('mail-compose-quote')).toHaveAttribute('open')
  expect(await screen.findByTestId('mail-compose-quote-frame')).toBeInTheDocument()
})

// ── 본문·첨부 ─────────────────────────────────────────────

test('인라인 이미지 조회가 실패하면 그 첨부는 목록에 남고 본문 참조는 원문(cid:) 그대로(WP-70)', async () => {
  const contents = record('get', '/api/v1/mail/attachments/5/content', () => HttpResponse.json({ message: '없음' }, { status: 404 }))
  const { user } = renderMail('/mail/1', {
    messages: twoRows(),
    handlers: [
      contents.handler,
      detailHandler(10, {
        bodyText: null,
        bodyHtml: '<p>안내</p><img id="inline" src="cid:7dc8b642.png">',
        attachments: [{ id: 5, filename: '7dc8b642.png', contentType: 'image/png', sizeBytes: 10, contentId: null }],
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  expect(await screen.findByTestId('mail-attachment-open-5', {}, { timeout: 10_000 })).toBeInTheDocument()
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('src="cid:7dc8b642.png"')
  // 메일 본문은 body 스크롤 스타일(WP-1749)을 받지 않는다 — 공용 머리말(SANDBOX_HEAD)만.
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).not.toContain('data-scrolling-document')
  expect(contents.calls.length).toBeGreaterThanOrEqual(1)
})

// WP-65 — 성공 짝: 본문 인라인 이미지(cid:)를 첨부 바이너리로 받아 data URI 로 치환한다(e2e mail-inbox 에서 옮김).
// Graph 경로는 contentId 가 null 이라 파일명으로 매칭하고, 매칭 없는 cid 는 원문 유지, 본문에 보인 인라인 이미지는 첨부 목록에서 빠진다.
test('본문 인라인 이미지 cid: 는 첨부를 받아 data URI 로 치환하고 첨부 목록에서 빠진다(WP-65·WP-70)', async () => {
  // 1x1 투명 PNG
  const png = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
    (c) => c.charCodeAt(0),
  )
  // octet-stream 응답도 첨부 메타 contentType(image/png)으로 보정돼야 한다
  const contents = record('get', '/api/v1/mail/attachments/:id/content', () =>
    new HttpResponse(png, { headers: { 'content-type': 'application/octet-stream' } }),
  )
  const { user } = renderMail('/mail/1', {
    messages: twoRows(),
    handlers: [
      contents.handler,
      detailHandler(10, {
        bodyText: null,
        bodyHtml: '<p>안내</p><img id="inline" src="cid:7dc8b642.png"><img id="missing" src="cid:none.png">',
        attachments: [
          { id: 5, filename: '7dc8b642.png', contentType: 'image/png', sizeBytes: png.length, contentId: null },
          { id: 6, filename: '안건.pdf', contentType: 'application/pdf', sizeBytes: 10, contentId: null },
        ],
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  await waitFor(() => expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toMatch(/<img id="inline" src="data:image\/png;base64,/), { timeout: 10_000 })
  // 접두만 본다 — jsdom XHR 이 바이너리 응답을 깨뜨려 바이트는 여기서 비교할 수 없다. 바이트·배선은 src/api/mailMessages.test.ts 머리 주석 참조.
  // 매칭 없는 cid 는 원문 그대로 둔다.
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('src="cid:none.png"')
  // 인라인 이미지(5)만 받아 왔고(PDF 첨부 6 은 받지 않음), 첨부 목록에는 일반 첨부(6)만 남는다.
  expect(contents.calls.map((c) => c.url.pathname)).toEqual(['/api/v1/mail/attachments/5/content'])
  expect(screen.getByTestId('mail-attachment-open-6')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-attachment-open-5')).not.toBeInTheDocument()
})

test('HTML 이 없어 text 본문을 보이면 이미지 첨부는 목록에 남고 조회하지 않는다(WP-70·WP-1725)', async () => {
  const contents = record('get', '/api/v1/mail/attachments/:id/content', () => new HttpResponse(''))
  const { user } = renderMail('/mail/1', {
    messages: twoRows(),
    handlers: [
      contents.handler,
      detailHandler(10, {
        bodyText: '안내 본문',
        bodyHtml: null,
        attachments: [{ id: 5, filename: '7dc8b642.png', contentType: 'image/png', sizeBytes: 10, contentId: null }],
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  expect(await screen.findByText('안내 본문')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-body-html')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-attachment-open-5')).toBeInTheDocument()
  expect(contents.calls).toHaveLength(0)
})

// WP-1725: 이 앱이 보낸 메일의 보낸편지함 사본은 text·HTML 을 모두 가진다 — text 를 먼저 보여 서명이 평문으로 보이던 회귀를 막는다.
test('text·HTML 본문을 모두 가진 메일은 HTML(서명 포함)을 iframe 으로 보이고 text 를 보이지 않는다(WP-1725)', async () => {
  const sig = '<div data-mail-signature=""><p><span style="color: #1f4e79"><b>홍길동</b></span> | 개발팀</p></div>'
  const { user } = renderMail('/mail/1', {
    messages: twoRows(),
    handlers: [
      detailHandler(10, {
        bodyText: '안내 본문\n\n홍길동 | 개발팀',
        bodyHtml: `<p>안내 본문</p><p></p>${sig}`,
      }),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  const frame = await screen.findByTestId('mail-body-html')
  const srcdoc = frame.getAttribute('srcdoc') ?? ''
  expect(srcdoc).toContain('data-mail-signature')
  expect(srcdoc).toContain('<b>홍길동</b>')
  // 평문(<pre>) 본문은 그리지 않는다.
  expect(within(screen.getByTestId('mail-detail')).queryByText(/홍길동 \| 개발팀/)).not.toBeInTheDocument()
})

// ── 동기화 ─────────────────────────────────────────────

const syncHandler = (reply: () => void = () => {}, result = { fetched: 2, saved: 2 }) =>
  record('post', '/api/v1/mail/accounts/1/sync', () => {
    reply()
    return HttpResponse.json(result)
  })

test('동기화 버튼 → sync 호출 후 「새 메일 2건을 받았습니다」 토스트', async () => {
  const sync = syncHandler()
  const { user } = renderMail('/mail/1', { messages: twoRows(), handlers: [sync.handler] })
  await user.click(await screen.findByTestId('mail-sync'))
  await waitFor(() => expect(sync.calls).toHaveLength(1))
  expect(await screen.findByText('새 메일 2건을 받았습니다')).toBeInTheDocument()
})

test('동기화 중 본문 보충 진행률(BODIES 1/2)을 보이다가 끝나면 진행 바가 사라진다', async () => {
  let done = false
  const sync = syncHandler()
  const { user } = renderMail('/mail/1', {
    messages: twoRows(),
    handlers: [
      sync.handler,
      http.get('/api/v1/mail/accounts/1/sync-status', () =>
        HttpResponse.json(done ? { phase: 'IDLE', total: 2, done: 2, running: false } : { phase: 'BODIES', total: 2, done: 1, running: true }),
      ),
    ],
  })
  await user.click(await screen.findByTestId('mail-sync'))
  expect(await screen.findByTestId('mail-sync-progress')).toHaveTextContent('본문 1/2')
  done = true
  await waitFor(() => expect(screen.queryByTestId('mail-sync-progress')).not.toBeInTheDocument(), { timeout: 5000 })
})

test('진행 중 상태를 받은 뒤 동기화 요청이 실패해도 새로고침 단추가 「동기화 중」에 멈추지 않는다(WP-3561)', async () => {
  const reply = gate()
  let running = false
  const status = record('get', '/api/v1/mail/accounts/1/sync-status', () => HttpResponse.json({ phase: 'HEADERS', total: 0, done: 0, running }))
  const sync = record('post', '/api/v1/mail/accounts/1/sync', async () => {
    await reply.promise
    running = false
    return HttpResponse.json({ message: '메일 서버에 연결하지 못했습니다' }, { status: 502 })
  })
  const { user, queryClient } = renderMail('/mail/1', { messages: twoRows(), handlers: [sync.handler, status.handler] })
  const button = await screen.findByTestId('mail-sync')
  // 상태 조회가 동기화 요청보다 먼저 닿아도 「진행 중」이도록 누르기 전에 켠다.
  running = true
  await user.click(button)
  // 요청이 실패하기 전에 서버의 「진행 중」이 캐시에 들어온 상태를 만든다.
  await waitFor(() => expect(queryClient.getQueryData(['mail-sync-status', 1])).toMatchObject({ running: true }))
  expect(button).toHaveAttribute('aria-busy', 'true')

  reply.release()
  await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
  await user.click(button)
  await waitFor(() => expect(sync.calls).toHaveLength(2))
})

test('한 계정을 동기화하는 중에 다른 계정으로 옮기면 그 계정 단추는 바쁘지 않고, 결과는 요청한 계정에 반영된다(WP-3561)', async () => {
  const reply = gate()
  let filling = false
  const status1 = http.get('/api/v1/mail/accounts/1/sync-status', () =>
    HttpResponse.json(filling ? { phase: 'BODIES', total: 2, done: 1, running: true } : { phase: 'IDLE', total: 0, done: 0, running: false }))
  const sync1 = record('post', '/api/v1/mail/accounts/1/sync', async () => {
    await reply.promise
    return HttpResponse.json({ fetched: 1, saved: 1 })
  })
  const sync2 = record('post', '/api/v1/mail/accounts/2/sync', () => HttpResponse.json({ message: '계정 2 동기화 실패' }, { status: 502 }))
  const list1 = record('get', LIST, () => HttpResponse.json(twoRows()))
  const { user, location } = renderMail('/mail/1', {
    accounts: [mailAccount(), mailAccount({ id: 2, emailAddress: 'work@example.com' })],
    handlers: [sync1.handler, sync2.handler, list1.handler, status1],
  })
  const goAccount = async (id: number) => {
    await user.click(screen.getByTestId('mail-account-switcher'))
    await user.click(await screen.findByTestId(`mail-account-${id}`))
    await waitFor(() => expect(location()).toMatch(new RegExp(`^/mail/${id}`)))
  }
  await user.click(await screen.findByTestId('mail-sync'))
  await waitFor(() => expect(screen.getByTestId('mail-sync')).toHaveAttribute('aria-busy', 'true'))

  await goAccount(2)
  await waitFor(() => expect(screen.getByTestId('mail-sync')).not.toHaveAttribute('aria-busy'))
  await user.click(screen.getByTestId('mail-sync'))
  await waitFor(() => expect(sync2.calls).toHaveLength(1))
  expect(await screen.findByText('계정 2 동기화 실패')).toBeInTheDocument()

  // 돌아오면 앞 계정은 아직 동기화 중이다 — 뒤에 누른 계정 2 의 결과에 가리지 않는다.
  await goAccount(1)
  await waitFor(() => expect(screen.getByTestId('mail-sync')).toHaveAttribute('aria-busy', 'true'))
  // 계정 2 를 보는 동안 계정 1 의 동기화가 끝나도 계정 1 의 목록을 새로 받아야 하는 것으로 표시한다.
  await goAccount(2)
  filling = true
  reply.release()
  expect(await screen.findByText('새 메일 1건을 받았습니다')).toBeInTheDocument()
  const before = list1.calls.length
  await goAccount(1)
  await waitFor(() => expect(list1.calls.length).toBeGreaterThan(before))
  // 마지막 호출은 실패한 계정 2 지만, 계정 1 의 본문 보충 진행률은 이어 보인다.
  expect(await screen.findByTestId('mail-sync-progress')).toHaveTextContent('본문 1/2')
  expect(sync1.calls).toHaveLength(1)
})

test('툴바에 「2분 전」 동기화 시각이 보이고, 새로고침 아이콘이 sync 를 부른다(#481)', async () => {
  const sync = syncHandler(undefined, { fetched: 0, saved: 0 })
  const { user } = renderMail('/mail/1', {
    accounts: [mailAccount({ lastSyncedAt: new Date(Date.now() - 2 * 60_000).toISOString() })],
    messages: twoRows(),
    handlers: [sync.handler],
  })
  expect(await screen.findByTestId('mail-synced-at')).toHaveTextContent('2분 전')
  expect(screen.getByTestId('mail-synced-at').querySelector('.bg-green-500')).not.toBeNull()
  await user.click(screen.getByTestId('mail-sync'))
  await waitFor(() => expect(sync.calls).toHaveLength(1))
})

test('lastSyncedAt=null 이면 「동기화 안 됨」이고 녹색 점이 없으며, 동기화하면 계정을 다시 받아 「동기화됨」(#481)', async () => {
  let synced = false
  const sync = syncHandler(() => (synced = true), { fetched: 1, saved: 1 })
  const { user } = renderMail('/mail/1', {
    messages: twoRows(),
    handlers: [
      sync.handler,
      http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount({ lastSyncedAt: synced ? new Date().toISOString() : null })])),
    ],
  })
  const at = await screen.findByTestId('mail-synced-at')
  expect(at).toHaveTextContent('동기화 안 됨')
  expect(at.querySelector('.bg-green-500')).toBeNull()
  await user.click(screen.getByTestId('mail-sync'))
  await waitFor(() => expect(screen.getByTestId('mail-synced-at')).toHaveTextContent('동기화됨'))
  expect(screen.getByTestId('mail-synced-at')).not.toHaveTextContent('동기화 안 됨')
})

// ── 보기·안 읽은 메일만(WP-186) ─────────────────────────────────────────────

const countsHandler = http.get('/api/v1/mail/accounts/1/unread-counts', () =>
  HttpResponse.json(unreadCounts({ inbox: 4, byCategory: { 업무: 2, 개인: 1, 알림: 1, 프로모션: 0, 뉴스레터: 0 } })),
)

// WP-1674: 안 읽은 수(분류 상태)가 오기 전에 업무 목록을 부르면, 분류가 꺼진 계정은 같은 첫 페이지를 두 번 받는다.
// 계정 목록이 주는 분류 상태로 첫 요청부터 맞는 보기를 부른다 — 안 읽은 수 응답을 잡아 두어 「오기 전」을 만든다.
function heldCounts(classificationActive: boolean) {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const handler = http.get('/api/v1/mail/accounts/1/unread-counts', async () => {
    await gate
    return HttpResponse.json(unreadCounts({ classificationActive, inbox: 2 }))
  })
  return { handler, release: () => release() }
}

test('분류가 꺼진 계정은 안 읽은 수가 오기 전에도 전체 받은편지함을 한 번만 부르고 업무 목록은 부르지 않는다(WP-1674)', async () => {
  const counts = heldCounts(false)
  const list = record('get', LIST, () => HttpResponse.json(twoRows()))
  renderMail('/mail/1?unread=true', {
    accounts: [mailAccount({ classificationActive: false })],
    handlers: [counts.handler, list.handler],
  })
  // 안 읽은 수를 잡아 둔 채로 목록이 그려진다 — 기다리지 않는다.
  expect(await screen.findByTestId('mail-row-10')).toBeInTheDocument()
  expect(list.calls.map((c) => c.url.searchParams.get('category'))).toEqual([null])
  expect(list.last().url.searchParams.get('unread')).toBe('true')
  counts.release()
  expect(await screen.findByTestId('mail-count-inbox')).toBeInTheDocument()
  expect(list.calls.length).toBe(1)
})

test('분류가 켜진 계정은 안 읽은 수가 오기 전에 업무 목록을 부른다(WP-1674)', async () => {
  const counts = heldCounts(true)
  const list = record('get', LIST, () => HttpResponse.json(twoRows()))
  renderMail('/mail/1', {
    accounts: [mailAccount({ classificationActive: true })],
    handlers: [counts.handler, list.handler],
  })
  expect(await screen.findByTestId('mail-row-10')).toBeInTheDocument()
  expect(list.calls.map((c) => c.url.searchParams.get('category'))).toEqual(['업무'])
  counts.release()
})

test('헤더는 받은편지함 › 업무, 분류 전 배지는 분류 대기 행에만, 토글을 켜면 unread=true 로 다시 받는다', async () => {
  const list = record('get', LIST, () =>
    HttpResponse.json([summary({ id: 10, categoryPending: true }), summary({ id: 11, aiCategory: '업무', seen: true })]),
  )
  const { user, location } = renderMail('/mail/1', { handlers: [countsHandler, list.handler] })
  expect(await screen.findByTestId('mail-badge-pending-10')).toHaveTextContent('분류 전')
  expect(screen.getByTestId('page-header')).toHaveTextContent('받은편지함')
  expect(screen.getByTestId('page-header')).toHaveTextContent('업무')
  expect(screen.queryByTestId('mail-badge-pending-11')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(location()).toMatch(/unread=true/))
  expect(screen.getByTestId('mail-unread-toggle')).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() => expect(list.last().url.searchParams.get('unread')).toBe('true'))
})

test('WP-1347: 분류 최종 실패 행의 「분류 전」 배지는 title 이 「분류하지 못했습니다」, 실패 표시 없는 행은 title 이 없다', async () => {
  renderMail('/mail/1', {
    handlers: [countsHandler],
    messages: [summary({ id: 10, categoryPending: true, categoryFailed: true }), summary({ id: 11, categoryPending: true })],
  })
  const failed = await screen.findByTestId('mail-badge-pending-10')
  expect(failed).toHaveTextContent('분류 전')
  expect(failed).toHaveAttribute('title', '분류하지 못했습니다')
  expect(screen.getByTestId('mail-badge-pending-11')).not.toHaveAttribute('title')
})

test('안 읽은 메일만 + 메일 열기 → 재조회에서 빠져도 남고, 보기를 바꾸면 빠진다', async () => {
  let opened = false
  const list = record('get', LIST, () => HttpResponse.json(opened ? [summary({ id: 11 })] : [summary({ id: 10 }), summary({ id: 11 })]))
  const read = record('post', '/api/v1/mail/messages/10/read')
  const { user, queryClient } = renderMail('/mail/1?unread=true', { handlers: [countsHandler, list.handler, read.handler, detailHandler()] })
  await user.click(await screen.findByTestId('mail-row-10'))
  await waitFor(() => expect(read.calls).toHaveLength(1))
  opened = true
  const before = list.calls.length
  // 60초 주기 재조회와 같은 재조회를 일으킨다 — 요청이 나갔는지 먼저 확인한다.
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(before))
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-filter-category-개인'))
  await user.click(screen.getByTestId('mail-filter-category-업무'))
  await waitFor(() => expect(screen.queryByTestId('mail-row-10')).not.toBeInTheDocument())
})

test('안 읽은 메일만 — 상세 조회 전에 재조회가 10 을 빼도 목록에 남는다(WP-230)', async () => {
  let opened = false
  const list = record('get', LIST, () => HttpResponse.json(opened ? [summary({ id: 11 })] : [summary({ id: 10 }), summary({ id: 11 })]))
  let releaseDetail!: () => void
  const gate = new Promise<void>((r) => (releaseDetail = r))
  const details = record('get', '/api/v1/mail/messages/10', async () => {
    await gate
    return HttpResponse.json(detail())
  })
  const read = record('post', '/api/v1/mail/messages/10/read')
  const { user, queryClient } = renderMail('/mail/1?unread=true', { handlers: [countsHandler, list.handler, details.handler, read.handler] })
  await user.click(await screen.findByTestId('mail-row-10'))
  await waitFor(() => expect(details.calls).toHaveLength(1))
  opened = true
  const before = list.calls.length
  await act(() => queryClient.refetchQueries({ queryKey: ['mail-messages'] }))
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(before))
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  releaseDetail()
  await waitFor(() => expect(read.calls).toHaveLength(1))
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
})

test('안 읽은 메일만 — 상세 도착 전에 다른 메일로 옮긴 메일은 유지하지 않는다(WP-230)', async () => {
  let readElsewhere = false
  const list = record('get', LIST, () => HttpResponse.json(readElsewhere ? [summary({ id: 11 })] : [summary({ id: 10 }), summary({ id: 11 })]))
  const { user, location, queryClient } = renderMail('/mail/1?unread=true', {
    handlers: [
      countsHandler,
      list.handler,
      // 10 의 상세는 끝내 오지 않는다 — 읽음 판정 전에 선택을 떠난 경우.
      http.get('/api/v1/mail/messages/10', () => new Promise<Response>(() => {})),
      detailHandler(11),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  await waitFor(() => expect(screen.getByTestId('mail-row-open-10')).toHaveAttribute('aria-current', 'true'))
  await user.click(screen.getByTestId('mail-row-11'))
  await waitFor(() => expect(location()).toMatch(/messageId=11/))
  readElsewhere = true
  const before = list.calls.length
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(before))
  await waitFor(() => expect(screen.queryByTestId('mail-row-10')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-row-11')).toBeInTheDocument()
})

test('토글 off→on 으로 돌아와도 읽은 메일은 되살아나지 않는다', async () => {
  let opened = false
  const list = record('get', LIST, ({ url }) => {
    const unread = url.searchParams.get('unread') === 'true'
    return HttpResponse.json(unread && opened ? [summary({ id: 11 })] : [summary({ id: 10 }), summary({ id: 11 })])
  })
  const read = record('post', '/api/v1/mail/messages/10/read')
  const { user, location, queryClient } = renderMail('/mail/1?unread=true', { handlers: [countsHandler, list.handler, read.handler, detailHandler()] })
  await user.click(await screen.findByTestId('mail-row-10'))
  await waitFor(() => expect(read.calls).toHaveLength(1))
  opened = true
  await user.click(screen.getByTestId('mail-unread-toggle')) // off
  await waitFor(() => expect(location()).not.toMatch(/unread=true/))
  expect(await screen.findByTestId('mail-row-10')).toBeInTheDocument()
  // staleTime 이 지난 것처럼 — 캐시된 옛 [10,11] 이 아니라 서버 응답 기준으로 본다.
  queryClient.invalidateQueries({ queryKey: ['mail-messages'] })
  await user.click(screen.getByTestId('mail-unread-toggle')) // on
  await waitFor(() => expect(location()).toMatch(/unread=true/))
  await waitFor(() => expect(screen.queryByTestId('mail-row-10')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-row-11')).toBeInTheDocument()
})

test('보낸편지함은 안 읽은 메일만 토글·분류 전 배지가 없다', async () => {
  renderMail('/mail/1?folder=sent', { handlers: [countsHandler], messages: [summary({ id: 10, categoryPending: true })] })
  await screen.findByTestId('mail-row-10')
  expect(screen.queryByTestId('mail-unread-toggle')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-badge-pending-10')).not.toBeInTheDocument()
})

test('보기별 빈 상태 문구 — 업무 + 안 읽은 메일만', async () => {
  renderMail('/mail/1?unread=true', { handlers: [countsHandler] })
  const empty = await screen.findByTestId('mail-view-empty')
  expect(empty).toHaveTextContent('업무 메일 중 안 읽은 메일이 없습니다.')
  // WP-1939: 안 읽은 메일 없음도 긍정 체크 — primary 색이고 muted 가 아니다.
  const icon = empty.querySelector('svg')!
  expect(icon).toHaveClass('text-primary')
  expect(icon).not.toHaveClass('text-muted-foreground')
})

// ── 사이드바 필터·회신필요(mail.spec) ─────────────────────────────────────────────

const aiAccount = [mailAccount({ aiEnabled: true })]

test('사이드바 회신필요 → URL needsReply=true, 목록 API 에 needsReply 를 싣는다', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  const { user, location } = renderMail('/mail/1', {
    accounts: aiAccount,
    handlers: [list.handler, http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ inbox: 2, needsReply: 2 })))],
  })
  await user.click(await screen.findByTestId('mail-filter-needsreply'))
  await waitFor(() => expect(location()).toMatch(/needsReply=true/))
  await waitFor(() => expect(list.last().url.searchParams.get('needsReply')).toBe('true'))
})

test('사이드바 분류(개인) → URL category=개인, 목록 API 에 category 를 싣는다', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  const { user, location } = renderMail('/mail/1', { accounts: aiAccount, handlers: [list.handler] })
  await user.click(await screen.findByTestId('mail-filter-category-개인'))
  await waitFor(() => expect(decodeURIComponent(location())).toMatch(/category=개인/))
  await waitFor(() => expect(list.last().url.searchParams.get('category')).toBe('개인'))
})

test('회신필요 메일엔 배지만 있고 처리완료 버튼이 없다(WP-146)', async () => {
  renderMail('/mail/1?needsReply=true', {
    accounts: aiAccount,
    messages: [summary({ id: 10, subject: '검토 요청', aiCategory: '업무', aiNeedsReply: true, seen: false })],
  })
  expect(await screen.findByTestId('mail-badge-needsreply-10')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-resolve-10')).not.toBeInTheDocument()
})

test('회신필요 메일을 열면 배지가 사라지고 안 읽은 수를 다시 받아 0 이면 사이드바 항목도 사라진다', async () => {
  const counts = record('get', '/api/v1/mail/accounts/1/unread-counts', (_c, n) =>
    HttpResponse.json(unreadCounts(n === 1 ? { inbox: 1, needsReply: 1 } : {})),
  )
  const { user } = renderMail('/mail/1', {
    accounts: aiAccount,
    messages: [summary({ id: 10, subject: '검토 요청', aiCategory: '업무', aiNeedsReply: true, seen: false })],
    handlers: [counts.handler, detailHandler(10, { seen: false })],
  })
  await screen.findByTestId('mail-filter-needsreply')
  await user.click(await screen.findByTestId('mail-row-10'))
  await waitFor(() => expect(screen.queryByTestId('mail-badge-needsreply-10')).not.toBeInTheDocument())
  await waitFor(() => expect(counts.calls.length).toBeGreaterThanOrEqual(2))
  await waitFor(() => expect(screen.queryByTestId('mail-filter-needsreply')).not.toBeInTheDocument())
})

test('회신필요 0건 → 긍정 빈 상태', async () => {
  renderMail('/mail/1?needsReply=true', { accounts: aiAccount })
  const empty = await screen.findByTestId('mail-needsreply-empty')
  expect(empty).toBeInTheDocument()
  // WP-1939: 긍정 체크는 규격 크기(h-10)에 primary — muted 와 함께 붙이지 않는다(06 §B, 이기는 쪽은 class 순서가 아니라 CSS 순서).
  const icon = empty.querySelector('svg')!
  expect(icon).toHaveClass('h-10', 'text-primary')
  expect(icon).not.toHaveClass('text-muted-foreground')
})

test('분류(개인) 0건 → 중립 빈 상태만 보인다', async () => {
  renderMail(`/mail/1?category=${encodeURIComponent('개인')}`, { accounts: aiAccount })
  expect(await screen.findByTestId('mail-category-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-list-empty')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-needsreply-empty')).not.toBeInTheDocument()
})

// ── 분류 보기의 분류 배지(WP-1348) — 지금 보는 분류와 같은 배지는 줄마다 되풀이하지 않는다 ──

/** 서버처럼 category 파라미터가 있으면 그 분류 메일만 돌려주는 목록 — 분류 보기 안 검색도 서버가 그 분류로 좁힌다. */
function categoryScopedList(rows: EmailMessageSummary[]) {
  return record('get', LIST, ({ url }) => {
    const category = url.searchParams.get('category')
    return HttpResponse.json(category ? rows.filter((r) => r.aiCategory === category) : rows)
  })
}

const mixedRows = () => [summary({ id: 10, aiCategory: '업무' }), summary({ id: 11, aiCategory: '개인' })]

test('hides category badge when it equals the current category view', async () => {
  // 업무 보기 안 검색 — 서버가 업무로 좁혀 돌려주고, 결과가 모두 업무라 업무 배지를 숨긴다.
  const list = categoryScopedList(mixedRows())
  renderMail(`/mail/1?q=${encodeURIComponent('회의')}`, { accounts: aiAccount, handlers: [list.handler] })
  await screen.findByTestId('mail-row-10')
  expect(list.last().url.searchParams.get('category')).toBe('업무')
  expect(screen.queryByTestId('mail-badge-category-10')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-row-11')).not.toBeInTheDocument()
})

test('shows category badge in all-inbox and search views', async () => {
  // 받은편지함 전체에서 검색 — 분류가 섞이므로 업무·개인 배지를 모두 보인다.
  const list = categoryScopedList(mixedRows())
  renderMail(`/mail/1?category=all&q=${encodeURIComponent('회의')}`, { accounts: aiAccount, handlers: [list.handler] })
  expect(await screen.findByTestId('mail-badge-category-10')).toHaveTextContent('업무')
  expect(screen.getByTestId('mail-badge-category-11')).toHaveTextContent('개인')
})

test('keeps needs-reply and pending badges in category view', async () => {
  renderMail('/mail/1', {
    accounts: aiAccount,
    messages: [summary({ id: 10, aiCategory: '업무', aiNeedsReply: true, seen: false }), summary({ id: 11, categoryPending: true })],
  })
  // 업무 보기에서 업무 배지는 숨지만 답장필요 배지는 남는다.
  expect(await screen.findByTestId('mail-badge-needsreply-10')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-badge-category-10')).not.toBeInTheDocument()
  // 「분류 전」 배지는 보기와 상관없이 그대로 보인다.
  expect(screen.getByTestId('mail-badge-pending-11')).toHaveTextContent('분류 전')
})

// ── AI 요약 카드(mail.spec) ─────────────────────────────────────────────

async function openFirstMail(aiEnabled: boolean, summaryHandler: NonNullable<Parameters<typeof renderMail>[1]>['handlers']) {
  const view = renderMail('/mail/1', {
    accounts: [mailAccount({ aiEnabled })],
    messages: [summary()],
    handlers: [detailHandler(), ...(summaryHandler ?? [])],
  })
  await view.user.click(await screen.findByTestId('mail-row-10'))
  await screen.findByTestId('mail-detail')
  return view
}

test('AI 요약은 응답 전엔 스켈레톤, 응답이 오면 요약 텍스트로 바뀐다', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await openFirstMail(true, [
    http.get('/api/v1/mail/messages/:id/summary', async () => {
      await gate
      return HttpResponse.json({ summary: '• 핵심 1\n• 핵심 2' })
    }),
  ])
  expect(await screen.findByTestId('mail-ai-summary-loading')).toBeInTheDocument()
  release()
  await waitFor(() => expect(screen.getByTestId('mail-ai-summary')).toHaveTextContent('핵심 1'))
  expect(screen.queryByTestId('mail-ai-summary-loading')).not.toBeInTheDocument()
})

test('개인 비서 OFF 계정 + 객관 요약 없음 → 카드·스켈레톤 모두 없다', async () => {
  const sum = record('get', '/api/v1/mail/messages/:id/summary', () => HttpResponse.json({ summary: null }))
  await openFirstMail(false, [sum.handler])
  await waitFor(() => expect(sum.calls.length).toBeGreaterThan(0))
  await act(() => new Promise((r) => setTimeout(r, 50)))
  expect(screen.queryByTestId('mail-ai-summary')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-ai-summary-loading')).not.toBeInTheDocument()
})

test('개인 비서 OFF 계정이어도 객관 요약이 있으면 카드를 보이고 스켈레톤은 없다', async () => {
  await openFirstMail(false, [http.get('/api/v1/mail/messages/:id/summary', () => HttpResponse.json({ summary: '• 객관 요약 텍스트' }))])
  expect(await screen.findByTestId('mail-ai-summary')).toHaveTextContent('객관 요약 텍스트')
  expect(screen.queryByTestId('mail-ai-summary-loading')).not.toBeInTheDocument()
})

// 스크린리더 헤딩 탐색용 숨은 구역 헤딩(WP-1889)
test('목록 칸·빈 상세에 숨은 구역 헤딩(h2)이 있어 헤딩 탐색으로 건너뛸 수 있다(WP-1889)', async () => {
  renderMail('/mail/1', { handlers: [searchableList().handler] })
  const list = await screen.findByTestId('mail-list')
  expect(within(list).getByRole('heading', { level: 2, name: '메일 목록' })).toHaveClass('sr-only')
  const empty = await screen.findByTestId('mail-detail-empty')
  expect(within(empty).getByRole('heading', { level: 2, name: '메일 상세' })).toHaveClass('sr-only')
})

// 메일을 열면 빈 상세의 숨은 h2 가 사라져 상세 칸의 h2 는 메일 제목뿐이어야 한다(WP-1889)
test('메일을 열면 상세 칸의 h2 는 메일 제목 하나뿐이다(WP-1889)', async () => {
  renderMail('/mail/1?messageId=100', {
    messages: [summary({ id: 100, subject: '월간 보고서' })],
    handlers: [detailHandler(100, { subject: '월간 보고서' })],
  })
  await screen.findByTestId('mail-detail')
  const pane = screen.getByTestId('mail-detail-pane')
  const h2s = within(pane).getAllByRole('heading', { level: 2 })
  expect(h2s).toHaveLength(1)
  expect(h2s[0]).toHaveTextContent('월간 보고서')
})

// 상세를 불러오는 동안(응답 전)과 조회가 실패한 뒤 모두 상세 구역 헤딩이 있다 — 헤딩 탐색이 상세 칸을 건너뛰지 않게(WP-1889)
test('메일 상세 로딩·조회 실패 상태에도 숨은 구역 헤딩(h2)이 있다(WP-1889)', async () => {
  const { promise, release } = gate()
  renderMail('/mail/1?messageId=100', {
    messages: [summary({ id: 100, subject: '월간 보고서' })],
    handlers: [
      http.get('/api/v1/mail/messages/100', async () => {
        await promise
        return HttpResponse.json({ message: 'boom' }, { status: 500 })
      }),
    ],
  })
  try {
    const loading = await screen.findByText('불러오는 중…', {}, { timeout: 10_000 })
    const pane = screen.getByTestId('mail-detail-pane')
    expect(pane).toContainElement(loading)
    expect(within(pane).getByRole('heading', { level: 2, name: '메일 상세' })).toHaveClass('sr-only')
  } finally {
    release()
  }
  const pane = screen.getByTestId('mail-detail-pane')
  expect(await within(pane).findByText('메일을 불러오지 못했습니다')).toBeInTheDocument()
  expect(within(pane).getByRole('heading', { level: 2, name: '메일 상세' })).toHaveClass('sr-only')
})

// ── 받은 기밀 메일 배지(WP-2030) ────────────────────────────────────────

test('기밀 메일 행은 배지와 「[기밀]」 뺀 제목을 보이고, 기밀 아닌 「[기밀] 공지」 행은 배지 없이 제목 그대로다(WP-2030)', async () => {
  renderMail('/mail/1', {
    messages: [
      summary({ id: 20, subject: '[기밀] 단가 협상안', confidential: true }),
      summary({ id: 21, subject: '[기밀] 공지', confidential: false }),
    ],
  })
  const row = await screen.findByTestId('mail-row-20')
  expect(within(row).getByTestId('mail-confidential-badge')).toHaveTextContent('기밀')
  expect(within(row).getByText('단가 협상안')).toBeInTheDocument()
  expect(within(row).queryByText('[기밀] 단가 협상안')).not.toBeInTheDocument()
  const plain = screen.getByTestId('mail-row-21')
  expect(within(plain).queryByTestId('mail-confidential-badge')).not.toBeInTheDocument()
  expect(within(plain).getByText('[기밀] 공지')).toBeInTheDocument()
})

test('기밀 메일 상세(데스크톱)는 제목 옆 배지와 「[기밀]」 뺀 제목을 보인다(WP-2030)', async () => {
  const { user } = renderMail('/mail/1', {
    handlers: [
      http.get(LIST, () => HttpResponse.json([summary({ id: 20, subject: '[기밀] 단가 협상안', confidential: true })])),
      http.get('/api/v1/mail/messages/20', () => HttpResponse.json(detail({ id: 20, subject: '[기밀] 단가 협상안', confidential: true }))),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-20'))
  const panel = await screen.findByTestId('mail-detail')
  expect(within(panel).getByTestId('mail-confidential-badge')).toBeInTheDocument()
  expect(within(panel).getByRole('heading', { level: 2, name: /단가 협상안/ })).not.toHaveTextContent('[기밀]')
})

test('받은편지함 목록 칸 경계에 「메일 목록 폭 조절」 손잡이가 하나 있고 필터 줄은 줄바꿈한다(WP-2268)', async () => {
  renderMail('/mail/1', { messages: twoRows() })
  await screen.findByTestId('mail-search')
  const list = screen.getByTestId('mail-list')
  expect(within(list).getAllByRole('separator', { name: '메일 목록 폭 조절' })).toHaveLength(1)
  expect(screen.getByTestId('filter-line-rest').querySelector('.flex-wrap')).not.toBeNull()
})
