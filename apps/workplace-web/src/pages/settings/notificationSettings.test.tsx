// 설정 › 알림(NotificationSettingsPage) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 앱별 「사람이 / AI가」 매트릭스(WP-913)의 기본값·칸 하나만 저장하는 payload·앱 전체 끄기(칸 잠금·되살림)·채팅 카드 안내·
// 서버 푸시 비활성 안내와 그래도 저장되는 매트릭스·화면 참고(WP-1508)는 브라우저 없이 판정되므로
// e2e/pages/settings/notification-settings.spec.ts 에서 옮겼다.
// 기기 푸시 구독(SW·PushManager·권한, @platform)·저장 중 키보드 초점(@input)·새로고침 뒤 유지 배선(@wiring)은 E2E 에 남는다.
// 서버 푸시는 끈 상태(enabled=false)로 띄운다 — 기기 구독 경로(서비스워커)를 타지 않고 매트릭스만 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { PUSH_ENABLE_ATTEMPT_KEY, pushKeys } from '@/hooks/queries/usePush'
import { PUSH_DENIED_GUIDE } from '@/lib/push/support'
import { currentScreenContext, withScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { expectHelpTarget } from '@/test/kits/help/expectHelpTarget'
import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { PUSH_ENDPOINT_NEW, PUSH_SERVER_KEY, stubPushBrowser } from '@/test/kits/push/pushBrowser'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import type { MailAccountResponse } from '@/types/mailAccount'
import type { UpdateNotificationSettingsRequest } from '@/types/notificationSettings'

import { mailAccount } from '../../../e2e/factories/mail.factory'
import { applyNotificationSettings, defaultNotificationSettings } from '../../../e2e/factories/notificationSettings.factory'
import NotificationSettingsPage from './NotificationSettingsPage'
import { withAssistant } from './testkit-b7'

/** 알림 화면을 띄운다 — 설정 PUT 본문은 puts 에 쌓이고 상태에 반영돼 응답으로 돌아간다. */
async function openNotifications() {
  let state = defaultNotificationSettings()
  const puts: UpdateNotificationSettingsRequest[] = []
  const view = renderScreen(withAssistant(<NotificationSettingsPage />), {
    path: '/settings/notifications',
    handlers: [
      http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: false, vapidPublicKey: null })),
      http.get('/api/v1/notification-settings', () => HttpResponse.json(state)),
      http.put('/api/v1/notification-settings', async ({ request }) => {
        const body = (await request.json()) as UpdateNotificationSettingsRequest
        puts.push(body)
        state = applyNotificationSettings(state, body)
        return HttpResponse.json(state)
      }),
    ],
  })
  await screen.findByTestId('notif-settings-matrix')
  return { ...view, puts }
}

const cell = (id: string) => screen.getByTestId(`notif-cell-${id}`)

// WP-913 — 기본값(AI 가 나를 할당·사람이 바꾼 상태 변경은 꺼짐), AI 작업 알림엔 「사람이」 칸이 없고, 칸 하나를 바꾸면 그 칸만 PUT 한다.
test('칸 기본값을 그리고, 칸을 바꾸면 그 칸만 저장한다 (WP-913)', async () => {
  const { user, puts } = await openNotifications()
  expect(cell('ISSUE_ASSIGNED-AGENT')).toHaveAttribute('aria-checked', 'false')
  expect(cell('ISSUE_STATUS_CHANGED-HUMAN')).toHaveAttribute('aria-checked', 'false')
  expect(screen.queryByTestId('notif-cell-ISSUE_AI_NEEDS_INPUT-HUMAN')).not.toBeInTheDocument()

  await user.click(cell('ISSUE_COMMENTED-AGENT'))
  await waitFor(() => expect(puts).toEqual([{ cells: [{ item: 'ISSUE_COMMENTED', actor: 'AGENT', enabled: true }] }]))
  await waitFor(() => expect(cell('ISSUE_COMMENTED-AGENT')).toHaveAttribute('aria-checked', 'true'))
})

// 채팅은 알림 목록에 쌓이지 않고 푸시로만 알려 화면 위 공통 안내와 달라, 채팅 카드에만 안내를 둔다.
test('채팅 카드에만 푸시로만 알린다는 안내가 있다', async () => {
  await openNotifications()
  expect(within(screen.getByTestId('notif-app-CHAT')).getByTestId('notif-app-note-CHAT')).toHaveTextContent(
    '채팅은 알림 목록에 쌓이지 않고 푸시로만 알립니다. 꺼도 메시지와 안 읽음 표시는 채팅에 그대로 있습니다.',
  )
  expect(within(screen.getByTestId('notif-app-ISSUE')).queryByTestId(/^notif-app-note-/)).not.toBeInTheDocument()
})

test('앱 전체를 끄면 그 앱 칸이 꺼진 채 잠기고 다시 켜면 돌아온다 (WP-913)', async () => {
  const { user, puts } = await openNotifications()
  const assigned = cell('ISSUE_ASSIGNED-HUMAN')
  expect(assigned).toHaveAttribute('aria-checked', 'true')

  await user.click(screen.getByTestId('notif-app-toggle-ISSUE'))
  await waitFor(() => expect(puts).toEqual([{ apps: { ISSUE: false } }]))
  await waitFor(() => expect(cell('ISSUE_ASSIGNED-HUMAN')).toHaveAttribute('aria-checked', 'false'))
  expect(cell('ISSUE_ASSIGNED-HUMAN')).toBeDisabled()
  // 다른 앱 칸은 그대로다.
  expect(cell('CHAT_DM-HUMAN')).toHaveAttribute('aria-checked', 'true')

  await waitFor(() => expect(screen.getByTestId('notif-app-toggle-ISSUE')).not.toHaveAttribute('aria-disabled', 'true'))
  await user.click(screen.getByTestId('notif-app-toggle-ISSUE'))
  await waitFor(() => expect(puts).toHaveLength(2))
  expect(puts[1]).toEqual({ apps: { ISSUE: true } })
  // 칸 값은 서버에 보존돼 있어 앱을 다시 켜면 원래 값으로 돌아온다.
  await waitFor(() => expect(cell('ISSUE_ASSIGNED-HUMAN')).toHaveAttribute('aria-checked', 'true'))
  expect(cell('ISSUE_ASSIGNED-HUMAN')).toBeEnabled()
})

// WP-913: 알림 종류 설정은 푸시가 아니라 알림 자체를 끄고 켜므로, 서버 푸시가 꺼져 있어도 보이고 저장된다.
test('서버가 푸시 비활성이어도 안내와 함께 알림 매트릭스가 보이고 저장된다 (WP-913)', async () => {
  const { user, puts } = await openNotifications()
  expect(await screen.findByTestId('push-disabled-notice')).toBeInTheDocument()
  expect(screen.queryByTestId('push-device-toggle')).not.toBeInTheDocument()

  await user.click(cell('CHAT_DM-AGENT'))
  await waitFor(() => expect(cell('CHAT_DM-AGENT')).toHaveAttribute('aria-checked', 'false'))
  expect(puts).toEqual([{ cells: [{ item: 'CHAT_DM', actor: 'AGENT', enabled: false }] }])
})

// WP-1508 — 칸을 만지면 도움말 패널이 여는 절은 가장 가까운 [data-help] 조상의 값이다. 푸시가 꺼진 서버의 안내 섹션도 이 기기 절이다.
test('칸이 맞는 도움말 절로 이어진다 — 푸시가 꺼진 서버면 안내 섹션이 이 기기 절로 (WP-1508)', async () => {
  // 푸시가 켜진 서버 — 이 기기 섹션과 스위치가 이 기기 절이다.
  const on = renderScreen(<NotificationSettingsPage />, {
    path: '/settings/notifications',
    handlers: [
      http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: true, vapidPublicKey: 'key' })),
      http.get('/api/v1/mail/accounts', () => HttpResponse.json([])),
      http.get('/api/v1/notification-settings', () => HttpResponse.json(defaultNotificationSettings())),
    ],
  })
  expectHelpTarget(await screen.findByRole('heading', { level: 2, name: '이 기기' }), 'notifications.device')
  expectHelpTarget(await screen.findByTestId('push-device-toggle'), 'notifications.device')
  expectHelpTarget(screen.getByRole('heading', { level: 2, name: '알림 종류' }), 'notifications.types')
  on.unmount()
  // 푸시가 꺼진 서버 — 「이 기기」 섹션 대신 안내 섹션이 같은 절로 이어진다.
  await openNotifications()
  expectHelpTarget(await screen.findByRole('heading', { level: 2, name: '푸시 알림을 사용할 수 없습니다' }), 'notifications.device')
  expect(screen.queryByRole('heading', { name: '이 기기' })).not.toBeInTheDocument()
})

// 설정 가이드 대신 매뉴얼 대표 절 요약이 AI 화면 참고에 실린다.
test('가이드 없이 화면 참고에 「설정 · 알림」과 매뉴얼 설명이 실린다 (WP-1508)', async () => {
  renderScreen(withScreenContextProbe(<NotificationSettingsPage />), {
    path: '/settings/notifications',
    handlers: [
      ...helpBundleHandlers(),
      http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: true, vapidPublicKey: 'key' })),
      http.get('/api/v1/mail/accounts', () => HttpResponse.json([])),
      http.get('/api/v1/notification-settings', () => HttpResponse.json(defaultNotificationSettings())),
      ...shellHandlers,
    ],
  })
  await screen.findByTestId('notif-settings-matrix')
  await waitFor(() => expect(currentScreenContext()?.scope?.facts).toContainEqual({ label: '소개', value: '알림 본문.' }))
  expect(currentScreenContext()!.view).toBe('설정 · 알림')
  const facts = currentScreenContext()!.scope!.facts!
  expect(facts).toContainEqual({ label: '이 기기', value: '이 기기 본문.' })
  expect(facts).toContainEqual({ label: '푸시 알림(서버)', value: '사용 가능' })
})

// WP-1740 — 「메일」 절: 계정마다 새 메일 알림 범위(모든 새 메일/업무 메일만/끔)를 고른다.
// 이 기기 구독은 브라우저 API(SW)라 그 모듈만 목으로 갈아 subscribed 를 테스트마다 정한다.
// real 이 켜지면 구독 조회를 실제 모듈에 맡긴다 — 브라우저 전역(serviceWorker·PushManager·Notification)을 스텁한 구독 흐름 테스트용.
const push = vi.hoisted(() => ({ subscribed: true, gate: null as Promise<void> | null, real: false }))
vi.mock('@/lib/push/subscription', async (orig) => {
  const actual = await orig<typeof import('@/lib/push/subscription')>()
  return { ...actual, currentSubscription: async () => {
      if (push.real) return actual.currentSubscription()
      // gate 가 있으면 풀릴 때까지 조회가 끝나지 않는다(조회 중 상태 재현).
      if (push.gate) await push.gate
      return push.subscribed ? ({ endpoint: 'e' } as PushSubscription) : null
    },
  }
})

beforeEach(() => {
  push.subscribed = true
  push.gate = null
  push.real = false
})

afterEach(() => {
  // 전역 스텁은 테스트마다 되돌린다 — 다음 테스트(특히 메일 절)가 푸시 환경 없는 jsdom 으로 시작하게.
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
  Reflect.deleteProperty(navigator, 'userAgent')
})

/** 공용 mailAccount 팩토리에 이 화면 테스트의 기본(a@x.com·AI 분류 켜짐)만 얹는다 — 안내 문구가 AI 켜짐을 전제로 판정된다. */
function account(over: Partial<MailAccountResponse>): MailAccountResponse {
  return mailAccount({ emailAddress: 'a@x.com', aiEnabled: true, ...over })
}

/** 푸시 서버 켜짐 + 메일 계정 목록으로 알림 화면을 띄운다. PATCH 는 patches 에 쌓인다(patch 로 응답을 바꾼다). */
function openMail(opts: { accounts: MailAccountResponse[]; pushEnabled?: boolean; patch?: (id: string) => Promise<Response> | Response; holdList?: (nth: number) => Promise<void> | undefined }) {
  const patches: { url: string; body: unknown }[] = []
  // 서버처럼 PATCH 가 성공하면 목록 상태에 반영한다 — 저장 뒤 다시 불러온 목록이 새 값을 돌려준다.
  let current = opts.accounts
  let listGets = 0
  const view = renderScreen(withScreenContextProbe(<NotificationSettingsPage />), {
    path: '/settings/notifications',
    handlers: [
      ...helpBundleHandlers(),
      http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: opts.pushEnabled ?? true, vapidPublicKey: 'k' })),
      http.get('/api/v1/notification-settings', () => HttpResponse.json(defaultNotificationSettings())),
      http.get('/api/v1/mail/accounts', async () => {
        listGets += 1
        // 요청 시점의 목록을 떠 둔다 — holdList 로 응답을 붙들면 저장이 끝난 뒤 옛 목록이 늦게 도착하는 상황이 된다.
        const snapshot = current
        await opts.holdList?.(listGets)
        return HttpResponse.json(snapshot)
      }),
      http.patch('/api/v1/mail/accounts/:id/notify-mode', async ({ request, params }) => {
        const body = (await request.json()) as { notifyMode: MailAccountResponse['notifyMode'] }
        patches.push({ url: new URL(request.url).pathname, body })
        const res = opts.patch ? await opts.patch(String(params.id)) : new HttpResponse(null, { status: 204 })
        if (res.ok) current = current.map((a) => (String(a.id) === params.id ? { ...a, notifyMode: body.notifyMode } : a))
        return res
      }),
      ...shellHandlers,
    ],
  })
  return { ...view, patches, listGets: () => listGets }
}

const radio = (id: number, mode: string) => screen.getByTestId(`mail-notify-${id}-${mode}`)

test('메일 계정마다 알림 범위를 보여 주고 고르면 그 계정만 저장한다 (WP-1740)', async () => {
  const { user, patches } = openMail({ accounts: [account({ id: 1, notifyMode: 'WORK' }), account({ id: 2, emailAddress: 'b@x.com', notifyMode: 'OFF' })] })
  await screen.findByTestId('mail-notify-section')
  expect(radio(1, 'WORK')).toHaveAttribute('aria-checked', 'true')
  expect(radio(2, 'OFF')).toHaveAttribute('aria-checked', 'true')
  await user.click(radio(1, 'ALL'))
  await waitFor(() => expect(patches).toEqual([{ url: '/api/v1/mail/accounts/1/notify-mode', body: { notifyMode: 'ALL' } }]))
  await waitFor(() => expect(radio(1, 'ALL')).toHaveAttribute('aria-checked', 'true'))
})

test('저장이 실패하면 이전 값으로 돌아간다 (WP-1740)', async () => {
  const { user } = openMail({ accounts: [account({ id: 1, notifyMode: 'WORK' })], patch: () => new HttpResponse(null, { status: 500 }) })
  await screen.findByTestId('mail-notify-section')
  await user.click(radio(1, 'ALL'))
  expect(await screen.findByText('메일 알림 범위를 바꾸지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(radio(1, 'WORK')).toHaveAttribute('aria-checked', 'true'))
})

test('저장 중에는 그 계정 라디오를 잠근다 (WP-1740)', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const { user } = openMail({
    accounts: [account({ id: 1 }), account({ id: 2, emailAddress: 'b@x.com' })],
    patch: async () => {
      await gate
      return new HttpResponse(null, { status: 204 })
    },
  })
  await screen.findByTestId('mail-notify-section')
  await user.click(radio(1, 'ALL'))
  await waitFor(() => expect(radio(1, 'OFF')).toBeDisabled())
  expect(radio(2, 'ALL')).toBeEnabled()
  release()
  await waitFor(() => expect(radio(1, 'OFF')).toBeEnabled())
})

test('한 계정을 저장하는 중에 다른 계정을 골라도 앞 계정은 계속 잠겨 있다 (WP-1740)', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const { user } = openMail({
    accounts: [account({ id: 1 }), account({ id: 2, emailAddress: 'b@x.com' })],
    patch: async () => {
      await gate
      return new HttpResponse(null, { status: 204 })
    },
  })
  await screen.findByTestId('mail-notify-section')
  await user.click(radio(1, 'ALL'))
  await waitFor(() => expect(radio(1, 'OFF')).toBeDisabled())
  await user.click(radio(2, 'ALL'))
  await waitFor(() => expect(radio(2, 'OFF')).toBeDisabled())
  expect(radio(1, 'OFF')).toBeDisabled()
  release()
  await waitFor(() => expect(radio(1, 'OFF')).toBeEnabled())
  await waitFor(() => expect(radio(2, 'OFF')).toBeEnabled())
})

// 다른 경로(이벤트 무효화 등)의 다시 받기가 저장 중에 서버의 옛 값을 캐시에 넣어도 라디오는 고른 값을 지킨다(WP-1789).
test('저장 중에 계정 목록을 다시 받아 옛 값이 와도 고른 값이 유지된다 (WP-1789)', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const { user, listGets, queryClient } = openMail({
    accounts: [account({ id: 1, notifyMode: 'WORK' })],
    patch: async () => {
      await gate
      return new HttpResponse(null, { status: 204 })
    },
  })
  await screen.findByTestId('mail-notify-section')
  await waitFor(() => expect(listGets()).toBe(1))
  await user.click(radio(1, 'ALL'))
  await waitFor(() => expect(radio(1, 'OFF')).toBeDisabled())
  await queryClient.invalidateQueries({ queryKey: ['mail-accounts'] })
  await waitFor(() => expect(listGets()).toBe(2))
  // 서버는 아직 옛 값(WORK)을 돌려줬지만 저장 중이라 고른 값(ALL)이 체크돼 있어야 한다.
  expect(radio(1, 'ALL')).toHaveAttribute('aria-checked', 'true')
  expect(radio(1, 'WORK')).toHaveAttribute('aria-checked', 'false')
  release()
  await waitFor(() => expect(radio(1, 'OFF')).toBeEnabled())
  expect(radio(1, 'ALL')).toHaveAttribute('aria-checked', 'true')
})

test('겹친 저장 중 목록을 다시 받아 옛 값이 왔어도 먼저 끝난 계정은 고른 값으로 남는다 (WP-1789)', async () => {
  const releases: Record<string, () => void> = {}
  const gates: Record<string, Promise<void>> = {
    '1': new Promise<void>((r) => (releases['1'] = r)),
    '2': new Promise<void>((r) => (releases['2'] = r)),
  }
  const { user, listGets, queryClient } = openMail({
    accounts: [account({ id: 1, notifyMode: 'WORK' }), account({ id: 2, emailAddress: 'b@x.com', notifyMode: 'WORK' })],
    patch: async (id) => {
      await gates[id]
      return new HttpResponse(null, { status: 204 })
    },
  })
  await screen.findByTestId('mail-notify-section')
  await waitFor(() => expect(listGets()).toBe(1))
  await user.click(radio(1, 'ALL'))
  await user.click(radio(2, 'OFF'))
  await waitFor(() => expect(radio(2, 'ALL')).toBeDisabled())
  await queryClient.invalidateQueries({ queryKey: ['mail-accounts'] })
  await waitFor(() => expect(listGets()).toBe(2))
  // 계정 1 만 먼저 끝난다 — 캐시엔 옛 값(WORK)이 들어왔지만 성공 시 캐시를 고른 값으로 다시 적어 ALL 로 남는다.
  releases['1']()
  await waitFor(() => expect(radio(1, 'OFF')).toBeEnabled())
  expect(radio(1, 'ALL')).toHaveAttribute('aria-checked', 'true')
  expect(radio(2, 'OFF')).toHaveAttribute('aria-checked', 'true')
  releases['2']()
  await waitFor(() => expect(radio(2, 'ALL')).toBeEnabled())
  expect(radio(2, 'OFF')).toHaveAttribute('aria-checked', 'true')
})

// 저장 성공 시점에 이미 나가 있던 목록 요청이 늦게 도착해 옛 값으로 덮지 못해야 한다(WP-1789) —
// 겹친 저장이라 onSettled 의 다시 받기가 건너뛰어져도 라디오가 옛 값으로 튀지 않는다.
test('저장이 끝나기 전에 나간 목록 요청이 뒤늦게 옛 값을 가져와도 먼저 끝난 계정은 고른 값으로 남는다 (WP-1789)', async () => {
  const releases: Record<string, () => void> = {}
  const gates: Record<string, Promise<void>> = {
    '1': new Promise<void>((r) => (releases['1'] = r)),
    '2': new Promise<void>((r) => (releases['2'] = r)),
  }
  let releaseList!: () => void
  const listGate = new Promise<void>((r) => (releaseList = r))
  const { user, listGets, queryClient } = openMail({
    accounts: [account({ id: 1, notifyMode: 'WORK' }), account({ id: 2, emailAddress: 'b@x.com', notifyMode: 'WORK' })],
    patch: async (id) => {
      await gates[id]
      return new HttpResponse(null, { status: 204 })
    },
    // 두 번째 목록 요청(저장 중 무효화)만 붙든다.
    holdList: (nth) => (nth === 2 ? listGate : undefined),
  })
  await screen.findByTestId('mail-notify-section')
  await waitFor(() => expect(listGets()).toBe(1))
  await user.click(radio(1, 'ALL'))
  await user.click(radio(2, 'OFF'))
  await waitFor(() => expect(radio(2, 'ALL')).toBeDisabled())
  // 계정 1 의 PATCH 가 끝나기 전에 목록 요청이 나가 응답을 붙든 채 서버의 옛 값(WORK)을 들고 있다.
  void queryClient.invalidateQueries({ queryKey: ['mail-accounts'] })
  await waitFor(() => expect(listGets()).toBe(2))
  releases['1']()
  await waitFor(() => expect(radio(1, 'OFF')).toBeEnabled())
  // 계정 2 는 아직 저장 중 — 이제 붙들었던 옛 목록 응답이 도착한다.
  releaseList()
  await new Promise((r) => setTimeout(r, 100))
  expect(radio(1, 'ALL')).toHaveAttribute('aria-checked', 'true')
  expect(radio(1, 'WORK')).toHaveAttribute('aria-checked', 'false')
  releases['2']()
  await waitFor(() => expect(radio(2, 'ALL')).toBeEnabled())
})

// 겹친 저장 — A 가 먼저 끝나도 B 가 저장 중이면 목록을 다시 받지 않아 B 의 낙관적 값이 유지되고, 마지막이 끝나면 다시 받는다.
test('두 계정 저장이 겹쳐 앞 계정이 먼저 끝나도 뒤 계정 선택은 유지되고 마지막에 목록을 다시 받는다 (WP-1740)', async () => {
  const releases: Record<string, () => void> = {}
  const gates: Record<string, Promise<void>> = {
    '1': new Promise<void>((r) => (releases['1'] = r)),
    '2': new Promise<void>((r) => (releases['2'] = r)),
  }
  const { user, listGets } = openMail({
    accounts: [account({ id: 1 }), account({ id: 2, emailAddress: 'b@x.com' })],
    patch: async (id) => {
      await gates[id]
      return new HttpResponse(null, { status: 204 })
    },
  })
  await screen.findByTestId('mail-notify-section')
  await waitFor(() => expect(listGets()).toBe(1))
  await user.click(radio(1, 'ALL'))
  await user.click(radio(2, 'ALL'))
  await waitFor(() => expect(radio(2, 'OFF')).toBeDisabled())
  // A 만 먼저 끝난다 — A 잠금이 풀린 뒤에도 B 는 저장 중이고 B 의 새 값(ALL)이 그대로 보여야 한다.
  releases['1']()
  await waitFor(() => expect(radio(1, 'OFF')).toBeEnabled())
  expect(radio(2, 'OFF')).toBeDisabled()
  expect(radio(2, 'ALL')).toHaveAttribute('aria-checked', 'true')
  expect(listGets()).toBe(1)
  // B 까지 끝나면 그제야 목록을 한 번 다시 받고 두 계정 모두 새 값이다.
  releases['2']()
  await waitFor(() => expect(listGets()).toBe(2))
  await waitFor(() => expect(radio(2, 'OFF')).toBeEnabled())
  expect(radio(1, 'ALL')).toHaveAttribute('aria-checked', 'true')
  expect(radio(2, 'ALL')).toHaveAttribute('aria-checked', 'true')
})

test('AI 분류가 꺼진 계정의 업무 메일만에 안내가 보인다 (WP-1740)', async () => {
  openMail({
    accounts: [
      account({ id: 1, aiEnabled: false, notifyMode: 'WORK' }),
      account({ id: 2, emailAddress: 'b@x.com', aiEnabled: false, notifyMode: 'ALL' }),
    ],
  })
  await screen.findByTestId('mail-notify-section')
  expect(screen.getByTestId('mail-notify-ai-off-1')).toHaveTextContent('AI 분류가 꺼져 있어 모든 새 메일로 알립니다.')
  expect(screen.queryByTestId('mail-notify-ai-off-2')).not.toBeInTheDocument()
})

test('이 기기 푸시가 꺼져 있으면 켜기 안내가 보인다 (WP-1740)', async () => {
  push.subscribed = false
  const off = openMail({ accounts: [account({ id: 1 })] })
  expect(await screen.findByTestId('mail-notify-push-off')).toBeInTheDocument()
  expect(screen.getByTestId('mail-notify-enable-push')).toBeInTheDocument()
  off.unmount()
  push.subscribed = true
  openMail({ accounts: [account({ id: 1 })] })
  await screen.findByTestId('mail-notify-section')
  // 기기 구독 조회가 끝나(스위치가 켜짐으로 바뀌어) 상태가 확정된 뒤에도 안내가 없어야 한다 — 조회 중 거짓 통과 방지.
  await waitFor(() => expect(screen.getByTestId('push-device-toggle')).toHaveAttribute('aria-checked', 'true'))
  expect(screen.queryByTestId('mail-notify-push-off')).not.toBeInTheDocument()
})

test('이 기기 구독 조회 중에는 켜기 안내를 보이지 않는다 (WP-1740)', async () => {
  let release!: () => void
  push.gate = new Promise<void>((r) => (release = r))
  openMail({ accounts: [account({ id: 1 })] })
  await screen.findByTestId('mail-notify-section')
  expect(screen.queryByTestId('mail-notify-push-off')).not.toBeInTheDocument()
  release()
  await waitFor(() => expect(screen.getByTestId('push-device-toggle')).toHaveAttribute('aria-checked', 'true'))
  expect(screen.queryByTestId('mail-notify-push-off')).not.toBeInTheDocument()
})

test('계정이 없거나 서버 푸시가 꺼져 있으면 메일 절이 없다 (WP-1740)', async () => {
  const none = openMail({ accounts: [] })
  await screen.findByRole('heading', { level: 2, name: '이 기기' })
  await waitFor(() => expect(screen.queryByTestId('mail-notify-section')).not.toBeInTheDocument())
  none.unmount()
  openMail({ accounts: [account({ id: 1 })], pushEnabled: false })
  await screen.findByTestId('push-disabled-notice')
  expect(screen.queryByTestId('mail-notify-section')).not.toBeInTheDocument()
})

test('메일 절이 도움말 notifications.mail 을 가리킨다 (WP-1740)', async () => {
  openMail({ accounts: [account({ id: 1 })] })
  expectHelpTarget(await screen.findByRole('heading', { level: 2, name: '메일' }), 'notifications.mail')
  expectHelpTarget(screen.getByTestId('mail-notify-1-ALL'), 'notifications.mail')
})

// ---- 이 기기 푸시 구독 (E2E notification-settings.spec 에서 옮김) ----
// 실제 브라우저의 서비스워커·푸시 서비스 연결(@platform)이 아니라, 토글 → 권한 → 구독 → 서버 등록·삭제 배선과 안내 분기를 본다.
// serviceWorker·PushManager·Notification 은 jsdom 에 없으므로 공용 키트(stubPushBrowser)로 스텁한다.
/** 공용 푸시 브라우저 가짜를 깔고, 구독 조회를 실제 모듈에 맡긴다(push.real). */
function stubPush(opts: { permission: NotificationPermission; requested: NotificationPermission; key?: ArrayBuffer | null }) {
  stubPushBrowser(opts)
  push.real = true
}

/** 서버 푸시가 켜진 알림 화면 — 구독 등록(POST)·삭제(DELETE) 본문을 모은다. postStatus 로 등록 응답을 실패시킨다. */
async function openPushDevice({ postStatus = 204 }: { postStatus?: number } = {}) {
  const posts: unknown[] = []
  const deletes: unknown[] = []
  const view = renderScreen(withAssistant(<NotificationSettingsPage />), {
    path: '/settings/notifications',
    handlers: [
      http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: true, vapidPublicKey: PUSH_SERVER_KEY })),
      http.get('/api/v1/mail/accounts', () => HttpResponse.json([])),
      http.get('/api/v1/notification-settings', () => HttpResponse.json(defaultNotificationSettings())),
      http.post('/api/v1/push/subscriptions', async ({ request }) => {
        posts.push(await request.json())
        return new HttpResponse(null, { status: postStatus })
      }),
      http.delete('/api/v1/push/subscriptions', async ({ request }) => {
        deletes.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
      ...shellHandlers,
    ],
  })
  const toggle = await screen.findByTestId('push-device-toggle')
  return { ...view, toggle, posts, deletes }
}

test('기기 푸시를 켜면 구독이 등록되고 끄면 같은 endpoint 의 서버 구독이 삭제된다', async () => {
  stubPush({ permission: 'default', requested: 'granted' })
  const { user, toggle, posts, deletes } = await openPushDevice()
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  // 켜기 — 권한 허용 → 구독 → 서버 등록
  await user.click(toggle)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  expect(posts).toEqual([{ endpoint: PUSH_ENDPOINT_NEW, keys: { p256dh: 'p256dh-fake', auth: 'auth-fake' } }])
  expect(deletes).toEqual([])
  // 끄기 — 서버 삭제 요청에 구독 endpoint 가 실린다
  await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled', 'true'))
  await user.click(toggle)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  expect(deletes).toEqual([{ endpoint: PUSH_ENDPOINT_NEW }])
  // 성공 경로에서는 실패 공지 영역이 늘 비어 있다.
  expect(screen.getByTestId('push-denied-live')).toBeEmptyDOMElement()
})

// 브라우저 구독만 남으면 다시 열었을 때 켜짐으로 보이는데 알림은 오지 않는다.
test('서버 등록이 실패하면 화면을 다시 열어도 토글이 꺼져 있다 (WP-3309)', async () => {
  stubPush({ permission: 'default', requested: 'granted' })
  const first = await openPushDevice({ postStatus: 500 })
  await waitFor(() => expect(first.toggle).toHaveAttribute('aria-checked', 'false'))
  await first.user.click(first.toggle)
  await waitFor(() => expect(first.posts).toHaveLength(1))
  await waitFor(() => expect(first.toggle).not.toHaveAttribute('aria-disabled', 'true'))
  expect(first.toggle).toHaveAttribute('aria-checked', 'false')
  first.unmount()
  // 같은 브라우저, 새 QueryClient — 초기값도 false 라 기기 구독 조회가 끝난 것을 확인한 뒤 본다.
  const second = await openPushDevice()
  await waitFor(() => expect(second.queryClient.getQueryData(pushKeys.device)).toEqual({ subscribed: false }))
  expect(second.toggle).toHaveAttribute('aria-checked', 'false')
})

/** 이미 구독한 브라우저에 인박스 배너의 켜기 시도 표시가 남은 채로 알림 화면을 띄운다 — 토글은 켜져 있다. */
async function openSubscribedWithAttempt() {
  // key 를 주면 미리 만든 구독이 있는 브라우저가 된다(끄기는 키를 보지 않아 null).
  stubPush({ permission: 'granted', requested: 'granted', key: null })
  localStorage.setItem(PUSH_ENABLE_ATTEMPT_KEY, '1')
  const view = await openPushDevice()
  await waitFor(() => expect(view.toggle).toHaveAttribute('aria-checked', 'true'))
  return view
}

// 권한은 granted 로 남아, 표시가 있으면 스스로 끈 사용자에게 인박스 배너가 다시 뜬다.
test('알림을 끄면 인박스 배너의 켜기 시도 표시를 지운다 (WP-3309)', async () => {
  const { user, toggle } = await openSubscribedWithAttempt()
  await user.click(toggle)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  expect(localStorage.getItem(PUSH_ENABLE_ATTEMPT_KEY)).toBeNull()
})

test('끄기에 실패하면 켜기 시도 표시를 그대로 둔다 (WP-3309)', async () => {
  const { user, toggle } = await openSubscribedWithAttempt()
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg!.pushManager.getSubscription()
  const unsubscribe = vi.spyOn(sub!, 'unsubscribe').mockRejectedValue(new Error('해지 실패'))
  await user.click(toggle)
  // 실패 처리까지 끝난 것을 토스트로 확인한 뒤 본다 — 누른 직후에는 무엇이든 아직 그대로다.
  expect(await screen.findByText('알림을 끄지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled', 'true'))
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(localStorage.getItem(PUSH_ENABLE_ATTEMPT_KEY)).toBe('1')
})

test('권한 요청이 거부되면 차단 안내가 보이고 토글은 꺼진 채다', async () => {
  stubPush({ permission: 'default', requested: 'denied' })
  const { user, toggle, posts } = await openPushDevice()
  // 양성 대조 — 클릭 전에는 안내가 없다(처음부터 거부 상태로 시작한 게 아니다).
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  expect(screen.queryByTestId('push-denied-guide')).not.toBeInTheDocument()
  // 보이는 안내가 없으면 설명 연결도 없다(빈 문자열 금지).
  expect(toggle).not.toHaveAttribute('aria-describedby')
  // 실패 공지 영역은 클릭 전에는 비어 있고 role=alert 다.
  // 이 기기 절의 첫 자식이어야 space-y 마지막 자식 여백이 보이는 요소에 붙지 않는다.
  const live = screen.getByTestId('push-denied-live')
  expect(live.parentElement?.firstElementChild).toBe(live)
  expect(live).toBeEmptyDOMElement()
  expect(live).toHaveAttribute('role', 'alert')
  await user.click(toggle)
  expect(await screen.findByTestId('push-denied-guide')).toBeInTheDocument()
  await waitFor(() => expect(live).toHaveTextContent(PUSH_DENIED_GUIDE))
  // 보이는 거부 안내를 스위치 설명으로 읽게 연결한다(WP-2608) — aria-describedby 가 가리키는 id 의 요소가 그 안내다.
  expect(toggle).toHaveAttribute('aria-describedby', 'push-denied-guide')
  expect(document.getElementById('push-denied-guide')).toBe(screen.getByTestId('push-denied-guide'))
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(posts).toEqual([])
})

test('푸시를 지원하지 않는 브라우저는 안내를 스위치 설명으로 읽게 한다 (WP-2608)', async () => {
  // Notification 만 있고 serviceWorker·PushManager 가 없는 브라우저 — 지원 판정이 unsupported 가 된다.
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'default' })
  push.subscribed = false
  const { user, toggle, posts } = await openPushDevice()
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  expect(await screen.findByTestId('push-unsupported')).toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-describedby', 'push-unsupported')
  // 설명이 실제로 읽히려면 Tab 초점을 받아야 한다 — 네이티브 disabled 가 아니라 aria-disabled 로 막는다(리뷰 후속).
  expect(toggle).not.toBeDisabled()
  expect(toggle).toHaveAttribute('aria-disabled', 'true')
  toggle.focus()
  expect(toggle).toHaveFocus()
  // 눌러도 켜지지 않고 구독 요청도 없다.
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(posts).toEqual([])
})

test('권한 창을 닫기만 하면(default) 차단 안내도 오류 토스트도 없이 토글은 꺼진 채다 (WP-2614)', async () => {
  stubPush({ permission: 'default', requested: 'default' })
  // 권한 요청을 문으로 붙잡아 「요청 중(스위치 바쁨) → 닫힘 → 처리 끝」 순서를 확실히 거치게 한다 —
  // 클릭 직후 바로 단언하면 오류 처리 전에 부재 단언이 통과해 구현을 되돌려도 못 잡는다(리뷰 후속).
  let release: (v: NotificationPermission) => void = () => {}
  const gate = new Promise<NotificationPermission>((resolve) => {
    release = resolve
  })
  const requestPermission = vi.fn(() => gate)
  vi.stubGlobal('Notification', { permission: 'default', requestPermission })
  const { user, toggle, posts } = await openPushDevice()
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  await user.click(toggle)
  expect(requestPermission).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-disabled', 'true'))
  release('default') // 사용자가 허용·차단을 고르지 않고 창을 닫았다
  await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled', 'true'))
  expect(screen.queryByTestId('push-denied-guide')).not.toBeInTheDocument()
  expect(screen.queryByText('알림을 켜지 못했습니다')).not.toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(posts).toEqual([])
})

test('iOS 는 홈 화면에 설치하기 전이면 설치 안내를 보이고 토글을 막는다', async () => {
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  })
  push.subscribed = false
  const { user, toggle, posts } = await openPushDevice()
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  expect(await screen.findByTestId('push-ios-install-guide')).toBeInTheDocument()
  // 막되 초점은 받는다 — 초점 때 설치 안내(aria-describedby)가 함께 읽히게(WP-2608 리뷰 후속).
  expect(toggle).not.toBeDisabled()
  expect(toggle).toHaveAttribute('aria-disabled', 'true')
  expect(toggle).toHaveAttribute('aria-describedby', 'push-ios-install-guide')
  toggle.focus()
  expect(toggle).toHaveFocus()
  // 키보드로 눌러도 켜지지 않고 구독 요청도 없다.
  await user.keyboard(' ')
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(posts).toEqual([])
})

test('이미 거부된 상태에서 다시 켜도 실패마다 차단 사유를 공지한다 (WP-2608)', async () => {
  stubPush({ permission: 'denied', requested: 'denied' })
  const { user, toggle } = await openPushDevice()
  // 진입만 했을 때: 보이는 안내는 있으나 공지 영역은 비어 있다(진입마다 경고하지 않는다).
  expect(await screen.findByTestId('push-denied-guide')).toBeInTheDocument()
  const live = screen.getByTestId('push-denied-live')
  expect(live).toBeEmptyDOMElement()
  expect(toggle).toHaveAttribute('aria-describedby', 'push-denied-guide')
  await user.click(toggle)
  await waitFor(() => expect(live).toHaveTextContent(PUSH_DENIED_GUIDE))
  await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled', 'true'))
  // 즉시 거부되는 실제 경우 — 진행 중→실패가 한 번에 그려져 글자가 안 바뀌어도, 실패마다 새 노드가 들어가야 스크린리더가 다시 읽는다.
  const first = within(live).getByText(PUSH_DENIED_GUIDE)
  await user.click(toggle)
  await waitFor(() => {
    const second = within(live).getByText(PUSH_DENIED_GUIDE)
    expect(second).not.toBe(first)
  })
  // 진행 중에 느린 권한 요청이어도 비었다가 다시 채워진다(문으로 붙잡아 관찰).
  await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled', 'true'))
  let release: (v: NotificationPermission) => void = () => {}
  const gate = new Promise<NotificationPermission>((resolve) => {
    release = resolve
  })
  vi.stubGlobal('Notification', { permission: 'denied', requestPermission: () => gate })
  await user.click(toggle)
  await waitFor(() => expect(live).toBeEmptyDOMElement())
  release('denied')
  await waitFor(() => expect(live).toHaveTextContent(PUSH_DENIED_GUIDE))
})
