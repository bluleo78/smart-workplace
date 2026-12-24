// 설정 › 메일 계정(MailSettingsPage + MailAccountsSection + MailAccountDialog) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 연결 테스트 → 저장 → 목록, 테스트 실패·저장 막힘 이유(WP-928), 포트·표시 이름 검증(WP-907·WP-929), 전역 개인 비서 토글 payload·토스트,
// 수정 다이얼로그(계정별 AI 토글 없음·id 기반 연결 테스트 #448), 연결 테스트 연타·실패 안내·다시 연 다이얼로그 잠금(WP-1770), 연결 칸을 고치면 통과 결과 무효·실패 결과는 남김(WP-1790), 삭제 확인, 공급자 기본값(WP-879)과 늦게 온 기본값,
// Outlook(M365) 팝업 흐름(성공·실패 메시지·팝업 차단·/start 실패)은 브라우저 없이 판정되므로 e2e/pages/profile/mail-accounts.spec.ts·
// settings-layout.spec.ts 에서 옮겼다. 메일 계정 화면 배선(@wiring)은 mail-accounts.spec.ts, 긴 주소의 가로 넘침(@layout)은 settings-layout.spec.ts 에 남는다.
// 팝업은 window.open 을 가짜 창으로 바꾸고, 팝업이 보내는 결과는 같은 출처의 message 이벤트로 흉내 낸다(E2E 도 같은 방식이었다).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { useM365Connect } from '@/hooks/useM365Connect'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { MailAccountResponse } from '@/types/mailAccount'

import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'
import { createMailSignature } from '../../../e2e/factories/mailSignature.factory'
import MailSettingsPage from './MailSettingsPage'

/** 기본 메일 계정 픽스처(e2e mail-accounts.spec 과 같은 값). */
function account(overrides?: Partial<MailAccountResponse>): MailAccountResponse {
  return {
    id: 1,
    provider: 'IMAP',
    emailAddress: 'me@example.com',
    displayName: '내 계정',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    imapSecurity: 'SSL_TLS',
    imapUsername: 'me@example.com',
    smtpHost: 'smtp.gmail.com',
    smtpPort: 587,
    smtpSecurity: 'STARTTLS',
    smtpUsername: 'me@example.com',
    aiEnabled: false,
    notifyMode: 'WORK',
    lastSyncedAt: null,
    lastTestedAt: '2026-06-03T00:00:00Z',
    createdAt: '2026-06-03T00:00:00Z',
    updatedAt: '2026-06-03T00:00:00Z',
    ...overrides,
  }
}

const ok = { imapOk: true, imapError: null, smtpOk: true, smtpError: null }
type Call = { method: string; path: string; body: unknown }

type Opts = {
  accounts?: MailAccountResponse[]
  /** 연결 테스트 응답 — 부를 때마다 앞에서 하나씩 꺼낸다(마지막 값은 계속 쓴다). */
  tests?: Array<Record<string, unknown>>
  /** 연결 테스트 응답 상태 — 부를 때마다 앞에서 하나씩 꺼낸다(비면 200). 200 이 아니면 오류 본문을 준다(WP-1770). */
  testStatus?: number[]
  /** 기본 공급자 판단 — 프라미스를 주면 그 값이 풀릴 때까지 응답을 붙든다. */
  preferred?: boolean | Promise<boolean>
  /** /mail/oauth/m365/start 응답 상태(기본 200). */
  startStatus?: number
  /** /start 가 돌려주는 인가 주소(WP-3420). */
  authorizeUrl?: string
  /** /start 응답을 붙들 프라미스 — 부를 때마다 앞에서 하나씩 꺼낸다(WP-3284). */
  startGates?: Array<Promise<void>>
  /** /start 응답 상태 — 부를 때마다 앞에서 하나씩 꺼낸다(비면 startStatus, WP-3284). */
  startStatuses?: number[]
  /** 연결 테스트 응답을 붙들 프라미스 — 부를 때마다 앞에서 하나씩 꺼내 그 값이 풀릴 때까지 응답을 미룬다(WP-1770). */
  testGates?: Array<Promise<void>>
  /** 계정 생성(POST) 응답을 붙들 프라미스 — 부를 때마다 앞에서 하나씩 꺼낸다(WP-3304). */
  createGates?: Array<Promise<void>>
  /** 계정 수정(PUT) 응답 상태 — 부를 때마다 앞에서 하나씩 꺼낸다(비면 200, WP-3270). */
  updateStatus?: number[]
  /** 계정 수정(PUT) 응답을 붙들 프라미스 — 부를 때마다 앞에서 하나씩 꺼낸다(WP-3270). */
  updateGates?: Array<Promise<void>>
  /** 계정 목록(GET) 응답을 붙들 프라미스 — 부를 때마다 앞에서 하나씩 꺼낸다(WP-3386). */
  listGates?: Array<Promise<void> | undefined>
  /** 임시보관 개수 응답의 보내기 대기 수(WP-1786, 계정 삭제 확인창 안내). */
  queued?: number
}

/** 메일 계정 화면을 띄운다 — 서버 목록은 상태로 들고 생성·삭제·AI 토글을 반영한다. 쓰기 요청은 calls 에 쌓인다. */
async function openMail({ accounts = [], tests = [ok], testStatus = [], testGates = [], preferred = false, startStatus = 200, queued = 0, updateStatus = [], updateGates = [], startGates = [], startStatuses = [], createGates = [], listGates = [], authorizeUrl = 'https://login.microsoftonline.com/authorize?x=1' }: Opts = {}) {
  let list = [...accounts]
  const calls: Call[] = []
  const record = async (request: Request) => {
    const text = await request.text()
    const call = { method: request.method, path: new URL(request.url).pathname, body: text ? JSON.parse(text) : null }
    calls.push(call)
    return call
  }
  const nextTest = () => (tests.length > 1 ? tests.shift() : tests[0])
  // 연결 테스트 응답 — testStatus 가 200 이 아니면 서버 오류를 낸다(WP-1770)
  const testResponse = async () => {
    await testGates.shift()
    const status = testStatus.shift() ?? 200
    // 5xx 본문은 서버 내부 영문 문구 — 화면엔 호출 측 한국어 안내가 보여야 한다(WP-1879)
    return status === 200 ? HttpResponse.json(nextTest()) : HttpResponse.json({ message: 'An unexpected error occurred' }, { status })
  }
  const view = renderScreen(<MailSettingsPage />, {
    path: '/settings/mail',
    handlers: [
      http.get('/api/v1/mail/oauth/m365/status', async () => HttpResponse.json({ preferred: await preferred })),
      // 계정 목록 아래 「서명」 카드(WP-1517)가 부른다 — 이 파일은 계정만 보므로 빈 서명. 서명 카드 판정은 mailSignature.test.tsx.
      http.get('/api/v1/mail/signature', () => HttpResponse.json(createMailSignature())),
      // 「작성 방식」 카드(WP-1744)가 부른다 — 기본(우측 하단). 카드 판정은 mailComposeMode.test.tsx.
      http.get('/api/v1/mail/settings', () => HttpResponse.json(createMailSettings())),
      http.get('/api/v1/mail/accounts', async () => {
        await listGates.shift()
        return HttpResponse.json(list)
      }),
      // 계정 삭제 확인창이 보내기 대기 수를 읽는다(WP-1786) — 읽기라 calls 에 쌓지 않는다.
      http.get('/api/v1/mail/drafts/count', () => HttpResponse.json({ count: 0, queued })),
      http.post('/api/v1/mail/accounts/test', async ({ request }) => {
        await record(request)
        return testResponse()
      }),
      http.post('/api/v1/mail/accounts/:id/test', async ({ request }) => {
        await record(request)
        return testResponse()
      }),
      http.post('/api/v1/mail/accounts', async ({ request }) => {
        await record(request)
        await createGates.shift()
        const created = account()
        list = [created]
        return HttpResponse.json(created)
      }),
      // 계정 수정 — 요청은 받자마자 적고, 응답은 updateGates·updateStatus 대로 낸다(WP-3270)
      http.put('/api/v1/mail/accounts/:id', async ({ request, params }) => {
        const { body } = await record(request)
        await updateGates.shift()
        const status = updateStatus.shift() ?? 200
        if (status !== 200) return HttpResponse.json({ message: 'server error' }, { status })
        // 서버처럼 받은 값을 저장해 돌려준다 — 비밀번호는 응답에 없다
        const saved = { ...(body as Record<string, unknown>) }
        delete saved.password
        list = list.map((a) => (a.id === Number(params.id) ? { ...a, ...saved } : a))
        // 분류 켜짐은 목록 응답에만 있다(WP-1674)
        const response: Partial<(typeof list)[number]> = { ...list.find((a) => a.id === Number(params.id)) }
        delete response.classificationActive
        return HttpResponse.json(response)
      }),
      http.patch('/api/v1/mail/accounts/ai-enabled', async ({ request }) => {
        const { body } = await record(request)
        list = list.map((a) => ({ ...a, aiEnabled: (body as { aiEnabled: boolean }).aiEnabled }))
        return new HttpResponse(null, { status: 204 })
      }),
      http.delete('/api/v1/mail/accounts/:id', async ({ request, params }) => {
        await record(request)
        list = list.filter((a) => a.id !== Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
      http.get('/api/v1/mail/oauth/m365/start', async ({ request }) => {
        await record(request)
        // 게이트·상태는 부른 순서대로 먼저 꺼낸다 — 앞 요청을 붙든 채 뒤 요청이 먼저 끝나게 한다(WP-3284)
        const hold = startGates.shift()
        const status = startStatuses.shift() ?? startStatus
        await hold
        return status === 200
          ? HttpResponse.json({ authorizeUrl })
          : HttpResponse.json({ message: 'server error' }, { status })
      }),
    ],
  })
  await screen.findByTestId('mail-accounts-section')
  return { ...view, calls }
}

type User = Awaited<ReturnType<typeof openMail>>['user']
const byId = (id: string) => document.getElementById(id) as HTMLInputElement

/** id 칸을 비우고 value 를 붙여 넣는다(키마다 user.type 하지 않는다). */
async function fill(user: User, id: string, value: string) {
  await user.clear(byId(id))
  if (value) await user.paste(value)
}

/** 추가 다이얼로그를 연다. */
async function openAdd(user: User) {
  await user.click(screen.getByTestId('mail-add-trigger'))
  return screen.findByTestId('mail-account-dialog')
}

/** 직접 입력 IMAP 필드를 채운다(비밀번호 포함). */
async function fillImap(user: User, password = 'pw') {
  await fill(user, 'mail-email', 'me@example.com')
  await fill(user, 'mail-imap-host', 'imap.x.com')
  await fill(user, 'mail-imap-user', 'me@example.com')
  await fill(user, 'mail-smtp-host', 'smtp.x.com')
  await fill(user, 'mail-smtp-user', 'me@example.com')
  await fill(user, 'mail-pw', password)
}

/** Radix Select(콤보박스)에서 옵션을 고른다. */
async function choose(user: User, combobox: string, option: string) {
  await user.click(screen.getByRole('combobox', { name: combobox }))
  await user.click(await screen.findByRole('option', { name: option }))
}

/** 계정 1 의 수정 대화상자를 연다 — 비밀번호 없이 바로 저장할 수 있다. */
async function openEdit(user: User) {
  await user.click(within(await screen.findByTestId('mail-account-row-1')).getByRole('button', { name: '수정' }))
  await screen.findByTestId('mail-account-dialog')
}
const putCalls = (calls: Call[]) => calls.filter((c) => c.method === 'PUT')
const testCalls = (calls: Call[]) => calls.filter((c) => c.path.endsWith('/test'))

describe('계정 추가', () => {
  // WP-1770 — 연결 테스트를 연타해도 요청은 한 번만 나간다(유효성 검사 동안에도 잠김).
  test('연결 테스트를 더블클릭해도 요청은 한 번만 나간다 (WP-1770)', async () => {
    const { user, calls } = await openMail()
    await openAdd(user)
    await fillImap(user)
    // user-event 의 dblClick 은 클릭 사이에 비동기 틈이 있어 수정 전에도 통과했다 — 같은 틱에 두 번 눌러 유효성 검사 대기 구간을 재현한다.
    // 테스트 중 버튼은 disabled 가 아닌 aria-disabled 라 클릭이 그대로 들어온다(WP-3259) — 두 번째 클릭을 막는 것은 ref 다
    // (EventDialog submittingRef #584 와 같은 패턴).
    const button = screen.getByTestId('mail-test-button')
    fireEvent.click(button)
    fireEvent.click(button)
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(testCalls(calls)).toHaveLength(1)
  })

  // WP-3270 — 결과와 같은 렌더에 생긴 status 리전은 스크린리더가 건너뛰기 쉬우므로, 리전은 미리 두고 내용만 바꾼다.
  test('연결 테스트 결과는 미리 떠 있는 안내 영역에 채워진다 (WP-3270)', async () => {
    const hold = gate()
    const { user } = await openMail({ testGates: [Promise.resolve(), hold.promise] })
    await openAdd(user)
    const region = screen.getByTestId('mail-test-status')
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toBeEmptyDOMElement()
    // 빈 리전은 흐름에서 빠져 폼 간격을 더하지 않는다
    expect(region).toHaveClass('sr-only')

    await fillImap(user)
    const button = screen.getByTestId('mail-test-button')
    await user.click(button)
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(screen.getByTestId('mail-test-status')).toBe(region)
    expect(region).toHaveTextContent('IMAP 연결됨')
    expect(region).not.toHaveClass('sr-only')

    // 같은 결과로 다시 테스트해도 비었다가 다시 채워져야 새로 읽힌다
    await user.click(button)
    await waitFor(() => expect(region).toBeEmptyDOMElement())
    hold.release()
    await waitFor(() => expect(region).toHaveTextContent('IMAP 연결됨'))
    expect(screen.getByTestId('mail-test-status')).toBe(region)
  })

  test('연결 테스트가 서버 오류로 끝나도 다시 누를 수 있다 (WP-1770)', async () => {
    const { user, calls } = await openMail({ testStatus: [500, 200] })
    await openAdd(user)
    await fillImap(user)
    const button = screen.getByTestId('mail-test-button')
    await user.click(button)
    await waitFor(() => expect(testCalls(calls)).toHaveLength(1))
    // 5xx 영문 내부 문구는 호출 측 안내로 바꿔 보인다 — 실패가 조용히 묻히지 않고 영문도 새지 않는다(WP-1879)
    expect(await screen.findByText('연결 테스트에 실패했습니다')).toBeInTheDocument()
    expect(screen.queryByText('An unexpected error occurred')).not.toBeInTheDocument()
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    await user.click(button)
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(testCalls(calls)).toHaveLength(2)
  })

  test('유효성 검사에서 막힌 뒤 칸을 고치면 다시 보낸다 (WP-1770)', async () => {
    const { user, calls } = await openMail()
    await openAdd(user)
    await fillImap(user)
    await fill(user, 'mail-imap-host', '')
    await user.click(screen.getByTestId('mail-test-button'))
    // 검사가 끝나 칸 오류가 보인 뒤에 요청이 0건인지 본다 — 검사 도중이라 0건인 것과 구분
    await within(screen.getByTestId('mail-account-dialog')).findByText('IMAP 호스트를 입력하세요')
    expect(testCalls(calls)).toHaveLength(0)
    await fill(user, 'mail-imap-host', 'imap.x.com')
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(testCalls(calls)).toHaveLength(1)
  })

  // WP-1770 — 닫았다 다시 연 뒤 늦게 온 옛 응답이 새 화면의 결과·잠금을 건드리지 않는다.
  test('다이얼로그를 닫았다 다시 열면 옛 연결 테스트 응답이 결과·저장 가능 여부에 쓰이지 않는다 (WP-1770)', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { user, calls } = await openMail({ testGates: [gate] })
    await openAdd(user)
    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    await waitFor(() => expect(testCalls(calls)).toHaveLength(1))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
    await openAdd(user)
    await fillImap(user)
    // 옛 응답이 이제 도착한다
    await act(async () => {
      release()
      await delay(50)
    })
    expect(screen.queryByTestId('mail-test-imap')).not.toBeInTheDocument()
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')
    const button = screen.getByTestId('mail-test-button')
    expect(button).not.toHaveAttribute('aria-disabled')
    await user.click(button)
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(testCalls(calls)).toHaveLength(2)
  })

  // WP-1790 — 테스트한 값과 지금 값(연결 칸)이 같을 때만 결과를 쓴다. 표시 이름은 연결과 무관.
  test('연결 테스트 통과 뒤 연결 칸을 고치면 결과를 지우고 저장을 막는다, 표시 이름은 그대로, 되돌리면 다시 열린다 (WP-1790)', async () => {
    const { user, calls } = await openMail()
    await openAdd(user)
    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(screen.getByTestId('mail-save-button')).not.toHaveAttribute('aria-disabled')
    await fill(user, 'mail-display', '내 메일')
    expect(screen.getByTestId('mail-save-button')).not.toHaveAttribute('aria-disabled')
    expect(screen.getByTestId('mail-test-imap')).toBeInTheDocument()
    await fill(user, 'mail-imap-host', 'imap.other.com')
    expect(screen.queryByTestId('mail-test-imap')).not.toBeInTheDocument()
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('mail-save-blocked-reason')).toHaveTextContent(
      '저장하려면 먼저 「연결 테스트」로 IMAP·SMTP 연결을 확인하세요.',
    )
    await fill(user, 'mail-imap-host', 'imap.x.com')
    expect(screen.getByTestId('mail-test-imap')).toBeInTheDocument()
    expect(screen.getByTestId('mail-save-button')).not.toHaveAttribute('aria-disabled')
    await fill(user, 'mail-pw', 'other')
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')
    expect(testCalls(calls)).toHaveLength(1)
  })

  test('테스트가 도는 중에 연결 칸을 고치면 늦게 온 통과 결과로 저장이 열리지 않는다 (WP-1790)', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { user, calls } = await openMail({ testGates: [gate] })
    await openAdd(user)
    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    await waitFor(() => expect(testCalls(calls)).toHaveLength(1))
    await fill(user, 'mail-smtp-host', 'smtp.other.com')
    await act(async () => {
      release()
    })
    // 응답이 실제로 도착해 테스트가 끝났다(버튼이 다시 눌린다) — 그 뒤에도 결과는 보이지 않고 저장은 막혀 있다
    await waitFor(() => expect(screen.getByTestId('mail-test-button')).not.toHaveAttribute('aria-disabled'))
    expect(screen.queryByTestId('mail-test-imap')).not.toBeInTheDocument()
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')
    // 테스트한 값으로 되돌리면 늦게 온 통과 결과가 그 값의 결과로 보인다 — 결과가 버려진 게 아니라 지문으로 가려졌던 것
    await fill(user, 'mail-smtp-host', 'smtp.x.com')
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(screen.getByTestId('mail-save-button')).not.toHaveAttribute('aria-disabled')
  })

  // WP-1790 — 통과 뒤 다른 빠른 설정을 고르면 호스트·포트가 바뀌어 결과가 무효가 된다(프리셋은 결과를 직접 지우지 않고 지문 비교에 맡긴다).
  test('연결 테스트 통과 뒤 다른 빠른 설정을 고르면 결과가 사라지고 저장이 막힌다 (WP-1790)', async () => {
    const { user } = await openMail()
    await openAdd(user)
    await choose(user, '빠른 설정(provider)', 'Gmail')
    await fill(user, 'mail-email', 'me@example.com')
    await fill(user, 'mail-imap-user', 'me@example.com')
    await fill(user, 'mail-smtp-user', 'me@example.com')
    await fill(user, 'mail-pw', 'app-password')
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(screen.getByTestId('mail-save-button')).not.toHaveAttribute('aria-disabled')
    await choose(user, '빠른 설정(provider)', 'Naver')
    await waitFor(() => expect(screen.queryByTestId('mail-test-imap')).not.toBeInTheDocument())
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')
  })

  // WP-1790 리뷰 후속 — 실패 결과는 연결 칸을 고쳐도 남긴다(고치는 동안 오류를 봐야 한다). 지금 값이 아니라는 보조 문구만 붙고 저장은 그대로 막힌다.
  test('연결 테스트 실패 뒤 연결 칸을 고쳐도 오류 줄이 남고, 성공했던 쪽은 통과로 보이지 않으며 「값을 바꿨습니다」 안내가 붙는다 (WP-1790)', async () => {
    const { user } = await openMail({ tests: [{ imapOk: true, imapError: null, smtpOk: false, smtpError: 'SMTP 인증 실패' }] })
    await openAdd(user)
    await fillImap(user, 'bad')
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-smtp')).toHaveTextContent('SMTP 인증 실패')
    expect(screen.queryByTestId('mail-test-stale')).not.toBeInTheDocument()
    await fill(user, 'mail-pw', 'bad2')
    expect(screen.getByTestId('mail-test-smtp')).toHaveTextContent('SMTP 인증 실패')
    // 성공했던 쪽은 테스트 안 한 값이라 「연결됨」(통과)으로 보이지 않는다
    expect(screen.getByTestId('mail-test-imap')).toHaveTextContent('IMAP 바꾸기 전 값으로 연결됨')
    expect(screen.getByTestId('mail-test-stale')).toHaveTextContent('값을 바꿨습니다 — 다시 테스트하세요.')
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('mail-save-blocked-reason')).toHaveTextContent(
      '값을 바꿨습니다 — 바꾼 값으로 다시 연결 테스트를 해야 저장할 수 있습니다.',
    )
    // 테스트한 값으로 되돌리면 지금 값의 결과라 보조 문구가 사라지고 원래 안내로 돌아간다
    await fill(user, 'mail-pw', 'bad')
    expect(screen.queryByTestId('mail-test-stale')).not.toBeInTheDocument()
    expect(screen.getByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(screen.getByTestId('mail-save-blocked-reason')).toHaveTextContent(
      '연결 테스트를 통과해야 저장할 수 있습니다. 위 오류를 고친 뒤 다시 테스트하세요.',
    )
  })

  // WP-3284 — 연 채로 계정 목록이 재조회돼(다른 탭의 AI 토글) 기본값이 바뀌어도 폼을 다시 초기화하지 않는다.
  test('창을 연 채 계정 목록의 AI 기본값이 바뀌어도 쓰던 값과 연결 테스트 결과가 남고, 저장에는 바뀐 기본값이 실린다 (WP-3284)', async () => {
    const { user, calls, queryClient } = await openMail({ accounts: [account()] })
    await openAdd(user)
    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-result')).toBeInTheDocument()
    // 다른 탭의 변경이 재조회로 들어온 것처럼 캐시를 바꾸고, 화면에 반영될 틈을 준다
    await act(async () => {
      queryClient.setQueryData(['mail-accounts'], [account({ aiEnabled: true })])
      await delay(50)
    })
    expect(byId('mail-imap-host')).toHaveValue('imap.x.com')
    expect(screen.getByTestId('mail-test-result')).toBeInTheDocument()
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/mail/accounts'))).toBe(true))
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/mail/accounts'))?.body).toMatchObject({
      aiEnabled: true,
      imapHost: 'imap.x.com',
    })
  })

  // WP-3284 — 새 계정은 열 때의 기본값도 그대로 실어야 한다(칸이 없는 값이라 저장할 때 싣는다).
  test('AI 기본값이 켜져 있으면 새 계정도 켜진 채 저장된다 (WP-3284)', async () => {
    const { user, calls } = await openMail({ accounts: [account({ aiEnabled: true })] })
    // 목록이 온 뒤에 연다 — 그 전에 열면 기본값이 아직 false 라 효과 순서를 고정하지 못한다
    await screen.findByTestId('mail-account-row-1')
    await openAdd(user)
    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-result')).toBeInTheDocument()
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/mail/accounts'))).toBe(true))
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/mail/accounts'))?.body).toMatchObject({
      aiEnabled: true,
    })
  })

  test('메일 계정 페이지 제목은 사이드바 메뉴 라벨과 같다 (#651)', async () => {
    await openMail()
    expect(screen.getByRole('heading', { name: '메일 계정' })).toBeInTheDocument()
  })

  // WP-1772 — 선택칸 4개의 접근 이름은 보이는 라벨과 같다(WCAG 2.5.3 — Radix 의 숨은 native select 는 접근성 트리 밖).
  test('추가 대화상자의 선택칸 4개는 보이는 라벨을 이름으로 갖는다 (WP-1772)', async () => {
    const { user } = await openMail()
    await openAdd(user)
    for (const name of ['공급자', '빠른 설정(provider)', 'IMAP 보안', 'SMTP 보안']) {
      expect(screen.getByRole('combobox', { name })).toBeInTheDocument()
    }
    // 프리셋을 고른 뒤에도 이름은 라벨 그대로(값 글자로 바뀌지 않는다)
    await choose(user, '빠른 설정(provider)', 'Gmail')
    expect(screen.getByRole('combobox', { name: '빠른 설정(provider)' })).toHaveTextContent('Gmail')
  })

  test('Gmail 프리셋으로 연결 테스트 성공 → 저장 → 목록에 보인다', async () => {
    const { user, calls } = await openMail()
    await openAdd(user)
    await choose(user, '빠른 설정(provider)', 'Gmail')
    await fill(user, 'mail-email', 'me@example.com')
    await fill(user, 'mail-imap-user', 'me@example.com')
    await fill(user, 'mail-smtp-user', 'me@example.com')
    await fill(user, 'mail-pw', 'app-password')
    // 테스트 전 저장 버튼은 비활성.
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')

    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(screen.getByTestId('mail-test-smtp')).toHaveTextContent('SMTP 연결됨')
    // 프리셋이 호스트를 채워 보냈다.
    expect(testCalls(calls)[0].body).toMatchObject({ imapHost: 'imap.gmail.com', smtpHost: 'smtp.gmail.com' })

    await user.click(screen.getByTestId('mail-save-button'))
    const row = await screen.findByTestId('mail-account-row-1')
    expect(row).toHaveTextContent('me@example.com')
    // 공급자 칸 — IMAP 은 호스트(M365_GRAPH 의 Outlook 라벨 규칙은 mailAccountProvider.test 가 지킨다).
    expect(row).toHaveTextContent('imap.gmail.com')
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/v1/mail/accounts')?.body).toMatchObject({ emailAddress: 'me@example.com' })
  })

  test('목록이 비면 안내를 보이고 전역 개인 비서 토글은 숨긴다', async () => {
    await openMail()
    expect(await screen.findByText(/연결된 메일 계정이 없습니다/)).toBeInTheDocument()
    expect(screen.queryByTestId('mail-ai-global-section')).not.toBeInTheDocument()
  })

  test('연결 테스트가 실패하면 오류를 보이고 저장은 막힌다', async () => {
    const { user } = await openMail({ tests: [{ imapOk: false, imapError: '인증 실패 — 사용자명 또는 비밀번호를 확인하세요', smtpOk: true, smtpError: null }] })
    await openAdd(user)
    await fillImap(user, 'bad')
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-result')).toHaveTextContent('인증 실패')
    expect(screen.getByTestId('mail-save-button')).toHaveAttribute('aria-disabled', 'true')
  })

  // WP-907 — 포트 칸을 비우거나 소수를 넣으면 zod 영어 원문 대신 한국어 안내를 보이고 연결 테스트를 보내지 않는다.
  test('포트 칸이 비거나 소수면 한국어 안내를 보이고 연결 테스트를 보내지 않는다 (WP-907)', async () => {
    const { user, calls } = await openMail()
    const dialog = within(await openAdd(user))
    await fillImap(user)
    await fill(user, 'mail-imap-port', '')
    await fill(user, 'mail-smtp-port', '587.5')
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await dialog.findByText('포트를 입력하세요')).toBeInTheDocument()
    expect(dialog.getByText('포트는 소수점 없는 정수여야 합니다')).toBeInTheDocument()
    expect(dialog.queryByText(/Invalid input|expected/)).not.toBeInTheDocument()
    expect(testCalls(calls)).toHaveLength(0)
  })

  // WP-928 — 저장 버튼이 연결 테스트 전까지 이유 없이 회색이었다. 막힌 이유와 할 일을 보이고, 통과하면 사라진다.
  test('연결 테스트 전·실패 시 저장이 막힌 이유를 보이고, 통과하면 사라진다 (WP-928)', async () => {
    const { user } = await openMail({ tests: [{ imapOk: false, imapError: '인증 실패', smtpOk: true, smtpError: null }, ok] })
    await openAdd(user)
    const save = screen.getByTestId('mail-save-button')
    expect(save).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('mail-save-blocked-reason')).toHaveTextContent('저장하려면 먼저 「연결 테스트」로 IMAP·SMTP 연결을 확인하세요.')
    expect(save).toHaveAttribute('aria-describedby', 'mail-save-blocked-reason')

    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    await waitFor(() =>
      expect(screen.getByTestId('mail-save-blocked-reason')).toHaveTextContent('연결 테스트를 통과해야 저장할 수 있습니다. 위 오류를 고친 뒤 다시 테스트하세요.'),
    )

    await user.click(screen.getByTestId('mail-test-button'))
    await waitFor(() => expect(screen.queryByTestId('mail-save-blocked-reason')).not.toBeInTheDocument())
    expect(save).not.toHaveAttribute('aria-disabled')
    expect(save).not.toHaveAttribute('aria-describedby')
  })

  // WP-929 — 표시 이름 120자 초과는 연결 테스트를 눌러도 반응이 없었다. 칸 아래 오류를 그리고 요청은 보내지 않는다.
  test('표시 이름이 120자를 넘으면 오류 문구가 보이고 연결 테스트 요청은 나가지 않는다 (WP-929)', async () => {
    const { user, calls } = await openMail()
    await openAdd(user)
    await fillImap(user)
    await fill(user, 'mail-display', '가'.repeat(121))
    await user.click(screen.getByTestId('mail-test-button'))
    await waitFor(() => expect(byId('mail-display-error')).toHaveTextContent('표시 이름은 120자 이하여야 합니다'))
    expect(byId('mail-display')).toHaveAttribute('aria-invalid', 'true')
    expect(testCalls(calls)).toHaveLength(0)
  })
})

describe('저장 중 「저장」 단추', () => {
  // WP-3304 — 저장 중 「저장」에 disabled 가 걸리면 초점이 떨어진다. 저장 중 연결 칸은 고칠 수 없다(WP-3386).
  test('저장 중에는 연결 칸이 고쳐지지 않고 「저장」은 disabled 가 아니며, 다시 눌러도 요청은 한 번이다 (WP-3304)', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ createGates: [hold.promise] })
    const postCalls = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/mail/accounts')
    await openAdd(user)
    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    await screen.findByTestId('mail-test-imap')
    const save = screen.getByTestId('mail-save-button')
    await user.click(save)
    await waitFor(() => expect(postCalls()).toHaveLength(1))
    await user.click(byId('mail-imap-host'))
    await user.keyboard('.y')
    expect(byId('mail-imap-host')).toHaveValue('imap.x.com')
    expect(save).toHaveAttribute('aria-disabled', 'true')
    expect(save).not.toBeDisabled()
    await user.click(save)
    // 두 번째 제출이 요청까지 갔다면 기록될 틈을 준 뒤 센다
    await settleAbsence(50)
    expect(postCalls()).toHaveLength(1)
    expect(save).toHaveFocus()
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  // 저장 중에는 칸이 잠겨 잘못된 값을 만들 수 없다(WP-3386) — 다시 눌러도 오류가 뜨거나 초점이 튀지 않는다.
  test('저장 중에 칸을 지우려 해도 값이 남고, 다시 눌러도 검증 오류가 뜨거나 초점이 옮겨 가지 않는다 (WP-3304)', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ accounts: [account()], updateGates: [hold.promise] })
    await openEdit(user)
    const save = screen.getByTestId('mail-save-button')
    await user.click(save)
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    await user.click(byId('mail-imap-host'))
    await user.keyboard('{Control>}a{/Control}{Backspace}')
    expect(byId('mail-imap-host')).toHaveValue('imap.gmail.com')
    await user.click(save)
    // 검증은 비동기라 오류가 그려질 틈을 준 뒤 본다
    await settleAbsence(50)
    expect(screen.queryByText('IMAP 호스트를 입력하세요')).not.toBeInTheDocument()
    expect(save).toHaveFocus()
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  // disabled 가 아니라 aria-disabled 라 누름과 칸의 Enter 가 폼까지 온다 — 폼이 직접 막아야 한다.
  test('연결 테스트 전에는 「저장」을 누르거나 칸에서 Enter 를 쳐도 요청도 검증 오류도 없다 (WP-3304)', async () => {
    const { user, calls } = await openMail()
    await openAdd(user)
    await user.click(screen.getByTestId('mail-save-button'))
    await user.click(byId('mail-display'))
    await user.keyboard('{Enter}')
    await settleAbsence(50)
    expect(screen.queryByText('IMAP 호스트를 입력하세요')).not.toBeInTheDocument()
    // 값을 다 채워도 테스트 전이면 저장되지 않는다
    await fillImap(user)
    await user.click(screen.getByTestId('mail-save-button'))
    await settleAbsence(50)
    expect(calls).toHaveLength(0)
  })
})

describe('저장 중 입력 잠금 (WP-3386)', () => {
  const INPUT_IDS = ['mail-email', 'mail-display', 'mail-imap-host', 'mail-imap-port', 'mail-imap-user', 'mail-smtp-host', 'mail-smtp-port', 'mail-smtp-user', 'mail-pw']

  test('수정 창: 저장하는 동안 친 값은 들어가지 않고, 실패하면 풀려 고친 값으로 다시 저장된다', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ accounts: [account()], updateStatus: [500], updateGates: [hold.promise] })
    await openEdit(user)
    await fill(user, 'mail-display', '새 이름')
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    for (const id of INPUT_IDS) expect(byId(id)).toHaveAttribute('readonly')
    await user.click(byId('mail-display'))
    await user.keyboard('더')
    expect(byId('mail-display')).toHaveValue('새 이름')
    expect(byId('mail-display')).toHaveFocus()
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(byId('mail-display')).not.toHaveAttribute('readonly'))
    for (const id of INPUT_IDS) expect(byId(id)).not.toHaveAttribute('readonly')
    expect(byId('mail-display')).toHaveValue('새 이름')
    await fill(user, 'mail-display', '또 고침')
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(2))
    expect(putCalls(calls)[1].body).toMatchObject({ displayName: '또 고침' })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  // 선택 칸은 disabled 없이 잠근다 — 닫힌 칸에서 글자를 치면 Radix 가 목록을 열지 않고도 값을 바꾼다.
  test('추가 창: 저장하는 동안 선택 칸은 열리지도 글자로 바뀌지도 않는다', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ createGates: [hold.promise] })
    await openAdd(user)
    await fillImap(user)
    await user.click(screen.getByTestId('mail-test-button'))
    await screen.findByTestId('mail-test-imap')
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/mail/accounts')).toHaveLength(1))
    // [칸 이름, 잠기지 않았다면 값을 바꿀 글자] — Outlook·Gmail·STARTTLS·SSL/TLS 로 바뀌는 글자다
    const selects = [['공급자', 'O'], ['빠른 설정(provider)', 'G'], ['IMAP 보안', 'S'], ['SMTP 보안', 'S']]
    for (const [name, key] of selects) {
      const combobox = screen.getByRole('combobox', { name })
      expect(combobox).toHaveAttribute('aria-disabled', 'true')
      expect(combobox).not.toBeDisabled()
      const before = combobox.textContent
      await user.click(combobox)
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      act(() => combobox.focus())
      await user.keyboard(key)
      expect(combobox.textContent).toBe(before)
    }
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  // 빠른 설정이 고른 이름을 창이 들고 있으면, 돌아왔을 때 이름만 남아 같은 항목을 다시 골라도 채워지지 않는다.
  test('공급자를 바꿨다 돌아오면 빠른 설정이 비어 같은 항목을 다시 골라 채울 수 있다', async () => {
    const { user } = await openMail()
    await openAdd(user)
    await choose(user, '빠른 설정(provider)', 'Gmail')
    await fill(user, 'mail-imap-host', 'imap.x.com')
    await choose(user, '공급자', 'Outlook (Microsoft 365)')
    await choose(user, '공급자', 'IMAP (앱 비밀번호)')
    expect(screen.getByRole('combobox', { name: '빠른 설정(provider)' })).toHaveTextContent('직접 입력')
    expect(byId('mail-imap-host')).toHaveValue('imap.x.com')
    await choose(user, '빠른 설정(provider)', 'Gmail')
    expect(byId('mail-imap-host')).toHaveValue('imap.gmail.com')
  })

  test('저장 중 닫았다 다시 연 창은 고칠 수 있고, 앞 저장이 실패해도 쓰던 값이 남는다', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ accounts: [account()], updateStatus: [500], updateGates: [hold.promise] })
    await openEdit(user)
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
    await openEdit(user)
    expect(byId('mail-display')).not.toHaveAttribute('readonly')
    await fill(user, 'mail-display', '새 창 값')
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(screen.getByTestId('mail-save-button')).not.toHaveAttribute('aria-disabled'))
    expect(byId('mail-display')).toHaveValue('새 창 값')
    expect(byId('mail-display')).not.toHaveAttribute('readonly')
  })

  // 저장 전 값을 든 채 다른 칸만 고쳐 저장하면 방금 저장한 값이 되돌아간다. 목록을 다시 받기 전에도 막혀야 해서 그 응답을 붙들어 둔다.
  test('저장 중 닫았다 다시 연 창은 앞 저장이 끝나면 고치지 않은 칸을 저장된 값으로 채우고, 그 값으로 저장한다', async () => {
    const hold = gate()
    const refetch = gate()
    const { user, calls, queryClient } = await openMail({
      accounts: [account({ classificationActive: false })],
      updateGates: [hold.promise],
      listGates: [undefined, refetch.promise],
    })
    await openEdit(user)
    await fill(user, 'mail-display', '새 이름')
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
    await openEdit(user)
    expect(byId('mail-display')).toHaveValue('내 계정')
    await fill(user, 'mail-imap-host', 'imap.new.com')
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(byId('mail-display')).toHaveValue('새 이름'))
    expect(byId('mail-imap-host')).toHaveValue('imap.new.com')
    // 저장 응답에 없는 목록 전용 값은 남는다
    expect(queryClient.getQueryData(['mail-accounts'])).toMatchObject([{ displayName: '새 이름', classificationActive: false }])
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(2))
    expect(putCalls(calls)[1].body).toMatchObject({ displayName: '새 이름', imapHost: 'imap.new.com' })
    refetch.release()
  })

  test('연 채로 같은 계정이 다시 오면 고친 칸(선택 칸·비밀번호 포함)은 남고 나머지만 새 값이 된다', async () => {
    const { user, queryClient } = await openMail({ accounts: [account()] })
    await openEdit(user)
    await choose(user, 'IMAP 보안', 'STARTTLS')
    await fill(user, 'mail-pw', 'new-pw')
    await act(async () => {
      queryClient.setQueryData(['mail-accounts'], [
        account({ imapSecurity: 'NONE', smtpSecurity: 'SSL_TLS', smtpPort: 465, displayName: null }),
      ])
      await delay(50)
    })
    expect(screen.getByRole('combobox', { name: 'IMAP 보안' })).toHaveTextContent('STARTTLS')
    expect(byId('mail-pw')).toHaveValue('new-pw')
    expect(screen.getByRole('combobox', { name: 'SMTP 보안' })).toHaveTextContent('SSL/TLS')
    expect(byId('mail-smtp-port')).toHaveValue(465)
    expect(byId('mail-display')).toHaveValue('')
  })

  test('수정 창을 연 사이 계정이 목록에서 빠져도 「추가」 창으로 바뀌지 않고 쓰던 값이 남는다', async () => {
    const { user, queryClient } = await openMail({ accounts: [account()] })
    await openEdit(user)
    await fill(user, 'mail-display', '쓰던 값')
    await act(async () => {
      queryClient.setQueryData(['mail-accounts'], [account({ smtpPort: 465 })])
      await delay(50)
    })
    await act(async () => {
      queryClient.setQueryData(['mail-accounts'], [])
      await delay(50)
    })
    expect(screen.getByRole('dialog', { name: '메일 계정 수정' })).toBeInTheDocument()
    expect(byId('mail-display')).toHaveValue('쓰던 값')
    // 창을 열 때 값이 아니라 마지막으로 본 값이 남는다
    expect(byId('mail-smtp-port')).toHaveValue(465)
  })

  test('연결 테스트에 실패한 뒤 연결 칸이 새 값으로 채워지면 옛 결과를 지운다', async () => {
    const { user, queryClient } = await openMail({
      accounts: [account()],
      tests: [{ ...ok, smtpOk: false, smtpError: 'refused' }],
    })
    await openEdit(user)
    await user.click(screen.getByTestId('mail-test-button'))
    await screen.findByTestId('mail-test-smtp')
    await act(async () => {
      queryClient.setQueryData(['mail-accounts'], [account({ smtpPort: 465 })])
      await delay(50)
    })
    expect(byId('mail-smtp-port')).toHaveValue(465)
    expect(screen.queryByTestId('mail-test-smtp')).not.toBeInTheDocument()
  })
})

describe('계정 목록', () => {
  test('전역 개인 비서 토글을 켜면 PATCH /ai-enabled 를 보내고 토스트를 띄운다', async () => {
    const { user, calls } = await openMail({ accounts: [account({ aiEnabled: false })] })
    const toggle = await screen.findByTestId('mail-ai-global')
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await user.click(toggle)
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: '/api/v1/mail/accounts/ai-enabled', body: { aiEnabled: true } }]))
    expect(await screen.findByText('개인 비서를 켰습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('mail-ai-global')).toHaveAttribute('aria-checked', 'true'))
  })

  test('aiEnabled 인 계정이 하나라도 있으면 전역 토글이 켜져 있다', async () => {
    await openMail({ accounts: [account({ aiEnabled: true })] })
    expect(await screen.findByTestId('mail-ai-global')).toHaveAttribute('aria-checked', 'true')
  })

  test('수정 다이얼로그에는 계정별 AI 토글이 없고, 비밀번호 없이 연결 테스트하면 id 기반 엔드포인트로 빈 비밀번호를 보낸다 (#448)', async () => {
    const { user, calls } = await openMail({ accounts: [account()] })
    await user.click(within(await screen.findByTestId('mail-account-row-1')).getByRole('button', { name: '수정' }))
    await screen.findByTestId('mail-account-dialog')
    expect(screen.queryByTestId('mail-ai-enabled')).not.toBeInTheDocument()
    // 비밀번호는 프리필되지 않는다 — 서버가 저장값으로 폴백한다.
    expect(byId('mail-pw')).toHaveValue('')
    await user.click(screen.getByTestId('mail-test-button'))
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(screen.getByTestId('mail-test-smtp')).toHaveTextContent('SMTP 연결됨')
    expect(testCalls(calls).map((c) => c.path)).toEqual(['/api/v1/mail/accounts/1/test'])
    expect((testCalls(calls)[0].body as { password: string }).password).toBe('')
  })

  // WP-1770 — 수정 모드(id 기반 엔드포인트)도 연타해도 요청은 한 번이다.
  test('수정 다이얼로그에서 연결 테스트를 연타해도 요청은 한 번만 나간다 (WP-1770)', async () => {
    const { user, calls } = await openMail({ accounts: [account()] })
    await user.click(within(await screen.findByTestId('mail-account-row-1')).getByRole('button', { name: '수정' }))
    await screen.findByTestId('mail-account-dialog')
    const button = screen.getByTestId('mail-test-button')
    fireEvent.click(button)
    fireEvent.click(button)
    expect(await screen.findByTestId('mail-test-imap')).toHaveTextContent('IMAP 연결됨')
    expect(testCalls(calls).map((c) => c.path)).toEqual(['/api/v1/mail/accounts/1/test'])
  })

  // WP-3372 — 창을 열 때의 AI 설정을 함께 보내면 그사이 다른 탭에서 바꾼 값이 되돌아간다. 요청에서 빼면 서버가 기존 값을 둔다.
  test('수정 창에서 표시 이름만 고쳐 저장하면 AI 설정은 요청에 실리지 않는다 (WP-3372)', async () => {
    const { user, calls, queryClient } = await openMail({ accounts: [account({ aiEnabled: true })] })
    await openEdit(user)
    await act(async () => {
      queryClient.setQueryData(['mail-accounts'], [account({ aiEnabled: false })])
      await delay(50)
    })
    await user.clear(byId('mail-display'))
    await user.type(byId('mail-display'), '새 이름')
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    expect(putCalls(calls)[0].body).toMatchObject({ displayName: '새 이름' })
    expect(putCalls(calls)[0].body).not.toHaveProperty('aiEnabled')
  })

  // WP-3270 — 저장 중 단추를 disabled 로 두면 초점이 body 로 떨어진다. aria-disabled 로만 알리고 중복 제출은 코드로 막는다.
  test('저장 중에 다시 누르거나 칸에서 Enter 를 쳐도 요청은 한 번만 나간다 (WP-3270)', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ accounts: [account()], updateGates: [hold.promise] })
    await openEdit(user)
    const save = screen.getByTestId('mail-save-button')
    // 첫 누름부터 같은 틱에 두 번 — 다시 그려지기 전이라 화면 상태(saving)만으로는 막지 못한다
    act(() => {
      save.click()
      save.click()
    })
    await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'))
    expect(save).not.toBeDisabled()
    expect(save).toHaveTextContent('저장 중…')
    await user.click(save)
    await user.click(byId('mail-display'))
    await user.keyboard('{Enter}')
    // 두 번째 제출이 요청까지 갔다면 기록될 틈을 준 뒤 센다
    await settleAbsence(50)
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
    expect(putCalls(calls)).toHaveLength(1)
  })

  test('저장 중 닫았다 다시 연 대화상자는 앞 저장이 끝나도 닫히지 않는다 (WP-3270)', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ accounts: [account()], updateGates: [hold.promise] })
    await openEdit(user)
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
    await openEdit(user)
    // 앞 저장이 끝나기 전에는 새로 연 화면에서도 저장이 나가지 않는다
    await user.click(screen.getByTestId('mail-save-button'))
    await settleAbsence(50)
    expect(putCalls(calls)).toHaveLength(1)
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(screen.getByTestId('mail-save-button')).toHaveTextContent(/^저장$/))
    expect(screen.getByTestId('mail-account-dialog')).toBeInTheDocument()
    // 앞 저장이 끝났으니 새 화면에서 다시 저장할 수 있다
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(2))
  })

  test('저장 중 전역 개인 비서 값이 바뀌어도 성공하면 닫힌다 (WP-3270)', async () => {
    const hold = gate()
    const { user, calls } = await openMail({ accounts: [account()], updateGates: [hold.promise] })
    await openEdit(user)
    await user.click(screen.getByTestId('mail-save-button'))
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    // 다른 탭·앞선 토글의 늦은 목록 갱신을 흉내 낸다 — 대화상자 뒤 토글이라 user-event 대신 직접 누른다
    fireEvent.click(screen.getByTestId('mail-ai-global'))
    await waitFor(() => expect(screen.getByTestId('mail-ai-global')).toHaveAttribute('aria-checked', 'true'))
    await act(async () => {
      hold.release()
    })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  test('저장이 실패하면 대화상자가 열린 채 다시 저장할 수 있다 (WP-3270)', async () => {
    const { user, calls } = await openMail({ accounts: [account()], updateStatus: [500] })
    await openEdit(user)
    const save = screen.getByTestId('mail-save-button')
    await user.click(save)
    await waitFor(() => expect(putCalls(calls)).toHaveLength(1))
    await waitFor(() => expect(save).toHaveTextContent(/^저장$/))
    expect(save).not.toHaveAttribute('aria-disabled')
    expect(screen.getByTestId('mail-account-dialog')).toBeInTheDocument()
    await user.click(save)
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
    expect(putCalls(calls)).toHaveLength(2)
  })

  // WP-3304 — 누르고 있는 Enter 는 저장·테스트가 끝날 때마다 다시 시작시킨다. 폼에서 반복 입력만 버린다(입력 칸의 암묵적 제출 포함).
  test('Enter 자동 반복은 저장 단추와 입력 칸에서 버리고, 첫 Enter 와 다른 키 반복은 그대로 둔다 (WP-3304)', async () => {
    const { user } = await openMail({ accounts: [account()] })
    await openEdit(user)
    // fireEvent 는 preventDefault 되면 false 를 돌려준다
    for (const el of [screen.getByTestId('mail-save-button'), byId('mail-display'), screen.getByTestId('mail-test-button')]) {
      expect(fireEvent.keyDown(el, { key: 'Enter', repeat: true })).toBe(false)
      expect(fireEvent.keyDown(el, { key: 'Enter' })).toBe(true)
    }
    expect(fireEvent.keyDown(byId('mail-display'), { key: 'Backspace', repeat: true })).toBe(true)
  })

  test('계정 삭제는 확인 대화상자 뒤에만 실행되고, 취소하면 행이 남는다 (#182)', async () => {
    const { user, calls } = await openMail({ accounts: [account()] })
    await user.click(await screen.findByTestId('mail-delete-1'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('이 계정과 동기화된 메일·일정이 모두 영구 삭제됩니다.')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('mail-account-row-1')).toBeInTheDocument()
    expect(calls).toHaveLength(0)

    await user.click(screen.getByTestId('mail-delete-1'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.queryByTestId('mail-account-row-1')).not.toBeInTheDocument())
    expect(calls).toEqual([{ method: 'DELETE', path: '/api/v1/mail/accounts/1', body: null }])
  })

  test('보내기 대기가 있으면 계정 삭제 확인창이 대기 건수도 함께 지워진다고 알린다, 없으면 알리지 않는다 (WP-1786)', async () => {
    const { user } = await openMail({ accounts: [account()], queued: 2 })
    await user.click(await screen.findByTestId('mail-delete-1'))
    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByText('보내기 대기 2건도 함께 삭제됩니다')).toBeInTheDocument()
  })

  test('보내기 대기가 0건이면 대기 안내가 없다 (WP-1786)', async () => {
    const { user } = await openMail({ accounts: [account()], queued: 0 })
    await user.click(await screen.findByTestId('mail-delete-1'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('이 계정과 동기화된 메일·일정이 모두 영구 삭제됩니다.')
    // 개수 응답을 받은 뒤에도 안내가 없다
    await new Promise((r) => setTimeout(r, 50))
    expect(within(dialog).queryByTestId('delete-impact')).not.toBeInTheDocument()
  })
})

// #499·WP-879 — 공급자 선택 분기와 워크스페이스 기본 공급자.
describe('공급자', () => {
  test('Outlook 공급자를 고르면 OAuth 연결 버튼이 보이고 IMAP 호스트 칸은 사라진다 (#499)', async () => {
    const { user } = await openMail()
    await openAdd(user)
    await choose(user, '공급자', 'Outlook (Microsoft 365)')
    expect(screen.getByRole('button', { name: 'Outlook 계정 연결' })).toBeInTheDocument()
    expect(byId('mail-imap-host')).toBeNull()
  })

  test('Microsoft 로그인 워크스페이스는 추가 다이얼로그가 Outlook 을 미리 골라 두고, IMAP 으로 바꿀 수 있다 (WP-879)', async () => {
    const { user } = await openMail({ preferred: true })
    await openAdd(user)
    await waitFor(() => expect(screen.getByRole('combobox', { name: '공급자' })).toHaveTextContent('Outlook (Microsoft 365)'))
    expect(screen.getByRole('button', { name: 'Outlook 계정 연결' })).toBeInTheDocument()
    expect(byId('mail-imap-host')).toBeNull()
    await choose(user, '공급자', 'IMAP (앱 비밀번호)')
    expect(byId('mail-imap-host')).toBeInTheDocument()
  })

  test('Microsoft 로그인을 쓰지 않는 워크스페이스는 추가 다이얼로그가 IMAP 기본이다 (WP-879)', async () => {
    const { user } = await openMail()
    await openAdd(user)
    expect(screen.getByRole('combobox', { name: '공급자' })).toHaveTextContent('IMAP (앱 비밀번호)')
    expect(byId('mail-imap-host')).toBeInTheDocument()
  })

  test('기본값 조회가 늦게 와도 이미 고른 공급자와 입력값은 그대로다 (WP-879)', async () => {
    let release!: (v: boolean) => void
    const held = new Promise<boolean>((r) => (release = r))
    const { user } = await openMail({ preferred: held })
    await openAdd(user)
    await choose(user, '공급자', 'IMAP (앱 비밀번호)')
    await fill(user, 'mail-imap-host', 'imap.example.com')
    release(true)
    // 응답이 반영될 틈을 준 뒤에도 사용자가 고른 IMAP 과 입력값이 남는다.
    await act(() => delay(50))
    expect(screen.getByRole('combobox', { name: '공급자' })).toHaveTextContent('IMAP (앱 비밀번호)')
    expect(byId('mail-imap-host')).toHaveValue('imap.example.com')
  })

  test('Microsoft 로그인 워크스페이스여도 기존 IMAP 계정 수정은 IMAP 그대로다 (WP-879)', async () => {
    const { user } = await openMail({ preferred: true, accounts: [account()] })
    await user.click(within(await screen.findByTestId('mail-account-row-1')).getByRole('button', { name: '수정' }))
    await screen.findByTestId('mail-account-dialog')
    await waitFor(() => expect(byId('mail-imap-host')).toHaveValue('imap.gmail.com'))
    expect(screen.queryByRole('button', { name: 'Outlook 계정 연결' })).not.toBeInTheDocument()
  })
})

// M365 Outlook 연결 — 팝업 흐름. window.open 은 동기로 연 가짜 창, 결과는 같은 출처 message 이벤트로 흉내 낸다.
describe('Outlook 연결 팝업', () => {
  afterEach(() => vi.restoreAllMocks())

  /** 가짜 팝업 창 — location.href 로 인가 주소가 실렸는지 본다. */
  const fakePopup = () => ({ location: { href: '' }, closed: false, close: vi.fn() })

  async function openOutlook(opts: Opts = {}) {
    const view = await openMail(opts)
    await openAdd(view.user)
    await choose(view.user, '공급자', 'Outlook (Microsoft 365)')
    return view
  }
  const FAILED = 'Outlook 계정 연결에 실패했습니다. 다시 시도하세요.'
  const postResult = (data: unknown) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin }))
    })

  // WP-1901 리뷰 반려 — 진행 안내 리전은 공급자 분기 밖에 두어, IMAP→Outlook 을 바꿔도 리전이 다시 태어나지 않아야 한다.
  // 리전과 내용이 같은 렌더에 생기면 스크린리더가 안내를 건너뛴다.
  test('IMAP 에서 Outlook 으로 바꿔도 진행 안내 리전이 같은 노드로 남는다', async () => {
    const view = await openMail()
    await openAdd(view.user)
    const dialog = await screen.findByTestId('mail-account-dialog')
    // IMAP 화면에는 연결 테스트 결과 리전도 있어 testid 로 고른다(WP-3270)
    const region = () => within(dialog).getByTestId('mail-oauth-status')
    const before = region()
    expect(before).toHaveAttribute('role', 'status')
    // IMAP 에서는 빈 리전을 감싼 상자가 흐름에서 빠져(sr-only) 공급자 칸과 IMAP 칸 사이 간격을 더 만들지 않는다(WP-1934).
    expect(before.parentElement).toHaveClass('sr-only')
    await choose(view.user, '공급자', 'Outlook (Microsoft 365)')
    expect(region()).toBe(before)
    // Outlook 에서는 오류 상자·안내·단추를 예전 간격(space-y-4 py-2)으로 모은다.
    expect(before.parentElement).toHaveClass('space-y-4', 'py-2')
    expect(before.parentElement).not.toHaveClass('sr-only')
    expect(within(dialog).getByRole('button', { name: 'Outlook 계정 연결' })).toBeInTheDocument()
  })

  test('인증 중 진행 안내는 예전처럼 가운데 모아 그린다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook()
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    const region = within(screen.getByTestId('mail-account-dialog')).getByRole('status')
    expect(region).toHaveClass('flex', 'flex-col', 'items-center', 'gap-3', 'py-4', 'text-center')
  })

  test('연결 버튼 → 팝업 open + /start 의 인가 주소로 이동 + 진행 안내, 성공 메시지면 토스트와 함께 닫힌다', async () => {
    const popup = fakePopup()
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { user } = await openOutlook()
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    expect(open).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(popup.location.href).toContain('login.microsoftonline.com'))
    expect(screen.getByText(/Microsoft 창에서 인증을 진행하세요/)).toBeInTheDocument()

    await postResult({ source: 'm365-oauth', ok: true })
    expect(await screen.findByText('Outlook 메일 계정이 연결되었습니다.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  // WP-3284 — 로그인을 기다리는 중 목록이 재조회돼도 인증 상태를 되돌리지 않는다.
  test('Outlook 인증을 기다리는 중 AI 기본값이 바뀌어도 기다림이 이어져 결과를 받는다 (WP-3284)', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user, queryClient } = await openOutlook({ accounts: [account()] })
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    await act(async () => {
      queryClient.setQueryData(['mail-accounts'], [account({ aiEnabled: true })])
      await delay(50)
    })
    expect(screen.getByText(/Microsoft 창에서 인증을 진행하세요/)).toBeInTheDocument()
    await postResult({ source: 'm365-oauth', ok: true })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  // WP-3284 — 지난 연결 요청의 늦은 응답은 버린다. 같은 창 이름으로 열어 브라우저는 새 연결에도 같은 창을 돌려준다.
  const connect = (user: User, name = 'Outlook 계정 연결') => user.click(screen.getByRole('button', { name }))
  const startCalls = (calls: Call[]) => calls.filter((c) => c.path.endsWith('/m365/start'))
  /** 첫 /start 를 붙든 채 연결을 누른다. */
  async function connectHeld(opts: Opts = {}) {
    const hold = gate()
    const popup = fakePopup()
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const view = await openOutlook({ ...opts, startGates: [hold.promise] })
    await connect(view.user)
    await waitFor(() => expect(startCalls(view.calls)).toHaveLength(1))
    return { ...view, popup, hold, open }
  }
  /** 팝업을 닫아 취소하고 안내를 기다린다 — 닫힘은 600ms 주기로 살핀다. */
  async function cancelByClosing(popup: ReturnType<typeof fakePopup>) {
    popup.closed = true
    await screen.findByText('연결이 취소되었습니다.', undefined, { timeout: 3000 })
  }
  /** 첫 /start 를 붙든 채 연결을 누르고, 창을 닫았다 다시 열어 Outlook 을 고른다. */
  async function connectThenReopen(opts: Opts = {}) {
    const view = await connectHeld(opts)
    await view.user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
    await openAdd(view.user)
    await choose(view.user, '공급자', 'Outlook (Microsoft 365)')
    return view
  }
  /** 붙든 응답을 풀고 화면에 반영될 틈을 준다 — 뒤의 부정 단언이 응답 전에 통과하지 않게. */
  async function releaseStale(hold: ReturnType<typeof gate>) {
    hold.release()
    await settleAbsence()
  }
  const expectStillConnecting = () => {
    expect(screen.getByText(/Microsoft 창에서 인증을 진행하세요/)).toBeInTheDocument()
    expect(screen.queryByText(/Outlook 계정 연결에 실패했습니다/)).not.toBeInTheDocument()
  }

  test('닫았다 다시 열어 연결하면 앞 요청의 늦은 실패가 새 연결을 오류로 만들지 않는다 (WP-3284)', async () => {
    const { user, popup, hold } = await connectThenReopen({ startStatuses: [500] })
    await connect(user)
    await waitFor(() => expect(popup.location.href).toContain('login.microsoftonline.com'))
    await releaseStale(hold)
    expectStillConnecting()
    expect(popup.close).not.toHaveBeenCalled()
    await postResult({ source: 'm365-oauth', ok: true })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  test('같은 창에서 취소하고 다시 연결해도 앞 요청의 늦은 실패를 무시한다 (WP-3284)', async () => {
    const { user, popup, hold } = await connectHeld({ startStatuses: [500] })
    await cancelByClosing(popup)
    popup.closed = false
    await connect(user, '다시 시도')
    await waitFor(() => expect(popup.location.href).toContain('login.microsoftonline.com'))
    await releaseStale(hold)
    expectStillConnecting()
    expect(popup.close).not.toHaveBeenCalled()
  })

  test('앞 요청의 늦은 성공이 새 팝업 주소를 덮지 않는다 (WP-3284)', async () => {
    const { user, popup, hold } = await connectThenReopen()
    await connect(user)
    await waitFor(() => expect(popup.location.href).toContain('login.microsoftonline.com'))
    // 사용자가 로그인을 진행해 팝업이 다른 주소로 넘어간 상태
    popup.location.href = 'https://login.microsoftonline.com/signing-in'
    await releaseStale(hold)
    expect(popup.location.href).toBe('https://login.microsoftonline.com/signing-in')
    expect(popup.close).not.toHaveBeenCalled()
  })

  // 다시 연 창은 연결을 누르지 않았어도 앞 로그인을 계속 기다린다 — 결과는 토스트와 목록으로 알린다(WP-3371).
  test('다시 열고 연결하지 않았으면 앞 요청이 끝날 때 빈 팝업을 닫는다 (WP-3284)', async () => {
    const { popup, hold } = await connectThenReopen({ startStatuses: [500] })
    await releaseStale(hold)
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(within(screen.getByTestId('mail-account-dialog')).queryByRole('alert')).not.toBeInTheDocument()
    expect(await screen.findByText(FAILED)).toBeInTheDocument()
  })

  test('다시 열고 연결하지 않았어도 앞 요청의 주소가 오면 로그인 화면으로 보낸다 (WP-3371)', async () => {
    const { popup, hold } = await connectThenReopen()
    await releaseStale(hold)
    expect(popup.location.href).toContain('login.microsoftonline.com')
    expect(popup.close).not.toHaveBeenCalled()
  })

  test('취소한 연결 요청이 늦게 실패해도 취소 안내가 오류로 바뀌지 않는다 (WP-3284)', async () => {
    const { popup, hold } = await connectHeld({ startStatuses: [500] })
    await cancelByClosing(popup)
    await releaseStale(hold)
    expect(screen.getByText('연결이 취소되었습니다.')).toBeInTheDocument()
    expect(screen.queryByText(/Outlook 계정 연결에 실패했습니다/)).not.toBeInTheDocument()
  })

  test('화면을 떠난 뒤 요청이 늦게 성공하면 로그인 화면으로 보내지 않고 팝업을 닫는다 (WP-3284)', async () => {
    const { popup, hold, unmount } = await connectHeld()
    unmount()
    hold.release()
    await waitFor(() => expect(popup.close).toHaveBeenCalledTimes(1))
    expect(popup.location.href).toBe('')
  })

  // 창 이름이 같아 떠난 화면과 돌아온 화면이 같은 팝업을 쓴다 — 떠난 쪽의 늦은 응답이 새 로그인 창을 닫으면 안 된다.
  test.each([
    ['성공', 200],
    ['실패', 500],
  ])('화면을 떠났다 돌아와 다시 연결하면 앞 요청이 늦게 %s해도 새 로그인 창을 닫지 않는다 (WP-3284)', async (_name, status) => {
    const { popup, hold, unmount } = await connectHeld({ startStatuses: [status] })
    unmount()
    const { user } = await openOutlook()
    await connect(user)
    await waitFor(() => expect(popup.location.href).toContain('login.microsoftonline.com'))
    // 사용자가 로그인을 진행해 팝업이 다른 주소로 넘어간 상태
    popup.location.href = 'https://login.microsoftonline.com/signing-in'
    await releaseStale(hold)
    expect(popup.close).not.toHaveBeenCalled()
    expect(popup.location.href).toBe('https://login.microsoftonline.com/signing-in')
    expectStillConnecting()
    await postResult({ source: 'm365-oauth', ok: true })
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  test('다시 시도가 차단되면 앞 요청의 늦은 실패가 차단 안내를 바꾸지 않는다 (WP-3284)', async () => {
    const { user, popup, hold, open } = await connectHeld({ startStatuses: [500] })
    await cancelByClosing(popup)
    open.mockReturnValue(null)
    await connect(user, '다시 시도')
    await screen.findByText(/팝업이 차단되었습니다/)
    await releaseStale(hold)
    expect(screen.getByText(/팝업이 차단되었습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/Outlook 계정 연결에 실패했습니다/)).not.toBeInTheDocument()
  })

  // WP-3371 — 로그인 결과는 창이 열려 있는지, 어느 공급자를 보고 있는지와 상관없이 반영한다.
  const CONNECTED = 'Outlook 메일 계정이 연결되었습니다.'
  const NEW_ADDRESS = 'new@contoso.com'
  /** 계정 목록 조회가 로그인으로 생긴 새 계정을 돌려주게 한다. */
  const serveNewAccount = () =>
    server.use(http.get('/api/v1/mail/accounts', () => HttpResponse.json([account({ provider: 'M365_GRAPH', emailAddress: NEW_ADDRESS })])))
  async function closeDialog(user: User) {
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  }
  /** 연결을 누르고 로그인 화면으로 넘어간 상태까지 간다. */
  async function connectLoaded(opts: Opts = {}) {
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const view = await openOutlook(opts)
    await connect(view.user)
    await waitFor(() => expect(popup.location.href).toContain('login.microsoftonline.com'))
    return { ...view, popup }
  }
  const expectTypedValueKept = () => {
    expect(screen.getByTestId('mail-account-dialog')).toBeInTheDocument()
    expect(byId('mail-email')).toHaveValue('typing@example.com')
  }

  test('메일 계정 창을 닫은 뒤 로그인을 마치면 목록과 안내에 반영된다 (WP-3371)', async () => {
    const { user } = await connectLoaded()
    await closeDialog(user)
    serveNewAccount()
    await postResult({ source: 'm365-oauth', ok: true })
    expect(await screen.findByText(CONNECTED)).toBeInTheDocument()
    expect(await screen.findByText(NEW_ADDRESS)).toBeInTheDocument()
  })

  test('닫았다 다시 연 창은 앞 로그인이 끝나도 닫히지 않고 쓰던 IMAP 값이 남는다 (WP-3371)', async () => {
    const { user } = await connectLoaded()
    await closeDialog(user)
    await openAdd(user)
    await fill(user, 'mail-email', 'typing@example.com')
    await postResult({ source: 'm365-oauth', ok: true })
    expect(await screen.findByText(CONNECTED)).toBeInTheDocument()
    await settleAbsence()
    expectTypedValueKept()
  })

  test('로그인을 기다리다 IMAP 으로 바꿔 쓰는 중 로그인이 끝나도 쓰던 값이 남는다 (WP-3371)', async () => {
    const { user } = await connectLoaded()
    await choose(user, '공급자', 'IMAP (앱 비밀번호)')
    await fill(user, 'mail-email', 'typing@example.com')
    serveNewAccount()
    await postResult({ source: 'm365-oauth', ok: true })
    expect(await screen.findByText(CONNECTED)).toBeInTheDocument()
    expect(await screen.findByText(NEW_ADDRESS)).toBeInTheDocument()
    await settleAbsence()
    expectTypedValueKept()
  })

  test('연결을 누르지 않았어도 다른 탭의 연결이 성공하면 목록만 새로 받고 쓰던 값은 남는다 (WP-3371)', async () => {
    const { user } = await openMail()
    await openAdd(user)
    await fill(user, 'mail-email', 'typing@example.com')
    serveNewAccount()
    await postResult({ source: 'm365-oauth', ok: true })
    expect(await screen.findByText(NEW_ADDRESS)).toBeInTheDocument()
    await settleAbsence()
    expectTypedValueKept()
    expect(screen.queryByText(CONNECTED)).not.toBeInTheDocument()
  })

  test('IMAP 을 쓰는 중 로그인이 실패하면 토스트로 알리고 창은 남는다 (WP-3371)', async () => {
    const { user } = await connectLoaded()
    await choose(user, '공급자', 'IMAP (앱 비밀번호)')
    await fill(user, 'mail-email', 'typing@example.com')
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(await screen.findByText(FAILED)).toBeInTheDocument()
    expectTypedValueKept()
  })

  test('메일 계정 창을 닫은 뒤 주소를 못 받으면 빈 로그인 창을 닫고 토스트로 알린다 (WP-3371)', async () => {
    const { user, popup, hold } = await connectHeld({ startStatuses: [500] })
    await closeDialog(user)
    await releaseStale(hold)
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(FAILED)).toBeInTheDocument()
  })

  test('메일 계정 창과 로그인 창을 모두 닫고 다시 열면 취소 안내가 남지 않는다 (WP-3371)', async () => {
    const { user, popup } = await connectLoaded()
    await closeDialog(user)
    popup.closed = true
    // 닫힘 감시는 600ms 주기다
    await act(() => delay(700))
    await openAdd(user)
    await choose(user, '공급자', 'Outlook (Microsoft 365)')
    expect(screen.queryByText('연결이 취소되었습니다.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Outlook 계정 연결' })).toBeInTheDocument()
  })

  test('다른 탭의 결과를 받은 뒤 늦게 온 주소로는 보내지 않고 창을 닫는다 (WP-3371)', async () => {
    const { popup, hold } = await connectHeld()
    await postResult({ source: 'm365-oauth', ok: true })
    await releaseStale(hold)
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(popup.location.href).toBe('')
  })

  test('다른 연결의 성공으로는 메일 계정 창을 닫거나 연결됐다고 알리지 않는다 (WP-3420)', async () => {
    await connectLoaded({ authorizeUrl: 'https://login.microsoftonline.com/authorize?state=mine' })
    await postResult({ source: 'm365-oauth', ok: true, state: 'other' })
    await settleAbsence()
    expectStillConnecting()
    expect(screen.queryByText(CONNECTED)).not.toBeInTheDocument()
    await postResult({ source: 'm365-oauth', ok: true, state: 'mine' })
    expect(await screen.findByText(CONNECTED)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('mail-account-dialog')).not.toBeInTheDocument())
  })

  // 드라이브 연결(useM365Connect)도 같은 이름의 창을 쓴다.
  test.each([
    ['성공', 200],
    ['실패', 500],
  ])('메일에서 연결하다 드라이브에서 다시 연결하면 메일 쪽 늦은 %s 응답이 새 로그인 창을 건드리지 않는다 (WP-3371)', async (_name, status) => {
    const { popup, hold, unmount } = await connectHeld({ startStatuses: [status] })
    unmount()
    const queryClient = new QueryClient()
    const drive = renderHook(() => useM365Connect(), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    })
    act(() => drive.result.current.start())
    await waitFor(() => expect(popup.location.href).toContain('login.microsoftonline.com'))
    popup.location.href = 'https://login.microsoftonline.com/signing-in'
    await releaseStale(hold)
    expect(popup.close).not.toHaveBeenCalled()
    expect(popup.location.href).toBe('https://login.microsoftonline.com/signing-in')
  })

  test('실패 메시지를 받으면 인라인 오류를 보인다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook()
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(await screen.findByText(/Outlook 계정 연결에 실패했습니다/)).toBeInTheDocument()
  })

  test('팝업이 차단되면(window.open null) /start 없이 바로 차단 안내를 보인다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { user, calls } = await openOutlook()
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    expect(await screen.findByText(/팝업이 차단되었습니다/)).toBeInTheDocument()
    expect(calls).toHaveLength(0)
  })

  // WP-1901: 팝업 차단·연결 실패 안내는 나타나는 순간 스크린리더가 읽도록 role=alert 여야 한다.
  test('팝업 차단 안내는 alert 로 읽힌다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { user } = await openOutlook()
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    const alert = await within(screen.getByTestId('mail-account-dialog')).findByRole('alert')
    expect(alert).toHaveTextContent('팝업이 차단되었습니다')
  })

  test('연결 실패 안내는 alert 로 읽힌다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook({ startStatus: 500 })
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    const alert = await within(screen.getByTestId('mail-account-dialog')).findByRole('alert')
    expect(alert).toHaveTextContent('Outlook 계정 연결에 실패했습니다')
  })

  // WP-1901: 진행 안내만 polite status 리전이고, 오류 alert 는 그 밖에 있어야 같은 안내가 두 번 읽히지 않는다.
  test('연결 실패 alert 는 status 리전 바깥에 있다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook({ startStatus: 500 })
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    const alert = await within(screen.getByTestId('mail-account-dialog')).findByRole('alert')
    expect(alert.closest('[role="status"]')).toBeNull()
  })

  test('진행 안내는 status 리전으로 읽힌다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook()
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    const progress = await within(screen.getByTestId('mail-account-dialog')).findByRole('status')
    expect(progress).toHaveTextContent(/Microsoft 창에서 인증을 진행하세요/)
  })

  // WP-3270 — 키보드로 연결을 누른 뒤에도 초점이 대화상자 안의 뜻있는 자리에 남는다(단추는 인증 중 사라진다).
  /** 단추에 초점을 두고 Enter 로 누른다. */
  async function pressByKeyboard(user: User, name: string) {
    act(() => screen.getByRole('button', { name }).focus())
    await user.keyboard('{Enter}')
  }
  const oauthGroup = () => screen.getByTestId('mail-oauth-status').parentElement

  test('인증 중에는 초점이 안내 묶음에, 실패하면 「다시 시도」에 있다 (WP-3270)', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook()
    await pressByKeyboard(user, 'Outlook 계정 연결')
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    expect(oauthGroup()).toHaveFocus()
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus()
  })

  test('팝업을 닫아 취소해도 초점이 「다시 시도」로 간다 (WP-3270)', async () => {
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { user } = await openOutlook()
    await pressByKeyboard(user, 'Outlook 계정 연결')
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    popup.closed = true
    // 닫힘은 600ms 주기로 살핀다 — 기본 대기(1초)보다 넉넉히 둔다
    await screen.findByText('연결이 취소되었습니다.', undefined, { timeout: 3000 })
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus()
  })

  test('인증 중 다른 칸으로 옮긴 초점은 빼앗지 않는다 (WP-3270)', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook()
    await pressByKeyboard(user, 'Outlook 계정 연결')
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    const provider = screen.getByRole('combobox', { name: '공급자' })
    act(() => provider.focus())
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(provider).toHaveFocus()
  })

  // 인증 중 대화상자 빈 곳을 누르면 초점이 틀로 간다 — 뜻있는 자리가 아니므로 실패하면 단추로 돌려준다.
  test('인증 중 초점이 대화상자 틀에 있었으면 실패 뒤 「다시 시도」로 간다 (WP-3270)', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook()
    await pressByKeyboard(user, 'Outlook 계정 연결')
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    const dialog = screen.getByRole('dialog')
    act(() => dialog.focus())
    expect(dialog).toHaveFocus()
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus()
  })

  // WP-3304 — 초점만 받고 역할·이름·링이 없으면 키보드·스크린리더 사용자는 초점이 어디 있는지 모른다.
  test('인증 중 초점을 받는 안내 묶음은 이름 있는 그룹이고, IMAP 에서는 그룹이 아니다 (WP-3304)', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook()
    await pressByKeyboard(user, 'Outlook 계정 연결')
    await screen.findByText(/Microsoft 창에서 인증을 진행하세요/)
    const group = screen.getByRole('group', { name: 'Outlook 계정 연결' })
    expect(group).toHaveFocus()
    expect(group).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-ring')
    // IMAP 의 빈 상자는 읽을 것이 없으니 이름 붙은 그룹이 아니어야 한다
    await choose(user, '공급자', 'IMAP (앱 비밀번호)')
    expect(screen.queryByRole('group', { name: 'Outlook 계정 연결' })).not.toBeInTheDocument()
  })

  // 단추가 사라지지 않는 경로 — 고치기 전에도 통과하는 고정용.
  test('팝업이 차단되면 초점이 단추에 남는다 (WP-3270)', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { user } = await openOutlook()
    await pressByKeyboard(user, 'Outlook 계정 연결')
    await screen.findByText(/팝업이 차단되었습니다/)
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus()
  })

  test('/start 조회가 실패하면 팝업 차단이 아니라 일반 연결 실패 오류를 보인다', async () => {
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { user } = await openOutlook({ startStatus: 500 })
    await user.click(screen.getByRole('button', { name: 'Outlook 계정 연결' }))
    expect(await screen.findByText(/Outlook 계정 연결에 실패했습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/팝업이 차단되었습니다/)).not.toBeInTheDocument()
  })
})

// WP-2866 — 마지막 동작 열 머리는 보이지 않는 「작업」 이름을 가진다(스크린 리더가 그 열의 뜻을 읽는다).
test('마지막 동작 열 머리를 「작업」으로 읽는다 (WP-2866)', async () => {
  await openMail({ accounts: [account()] })
  expect(screen.getByRole('columnheader', { name: '작업' })).toBeInTheDocument()
})
