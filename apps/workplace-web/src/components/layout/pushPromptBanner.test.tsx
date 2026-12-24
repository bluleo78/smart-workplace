// 인박스 「알림 켜기」 배너(WP-1933) — 권한 거부 시 닫지 않고 차단 안내로 바꾸는지, 닫음 저장 조건을 본다.
// 켜기 성공·X 로 배너가 사라진 뒤 초점이 인박스 탭으로 가는지(WP-3279)도 본다.
// 푸시 지원 상태·구독 함수는 브라우저 API 라 vi.mock 으로 제어하고, 서버 config 만 MSW 로 준다.
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { PushPromptBanner } from '@/components/layout/PushPromptBanner'
import { enablePush, requestPushPermission } from '@/lib/push/subscription'
import { getPushSupport, PUSH_DENIED_GUIDE } from '@/lib/push/support'
import { InboxHarness, inboxSupportHandlers } from '@/test/kits/notifications/inboxTestKit'
import { renderScreen } from '@/test/renderScreen'

vi.mock('@/lib/push/support', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/push/support')>()),
  getPushSupport: vi.fn(),
}))
vi.mock('@/lib/push/subscription', () => ({
  currentSubscription: vi.fn(async () => null),
  requestPushPermission: vi.fn(async () => 'default'),
  enablePush: vi.fn(),
  disablePush: vi.fn(),
  PUSH_ABORTED: 'PUSH_ABORTED',
}))

const handlers = [http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: true, vapidPublicKey: 'BKEY' }))]

/** 「알림 켜기」를 누르면 권한이 거부로 끝나게 한다 — 지원 상태도 함께 denied 로 바뀐다. */
function denyOnEnable() {
  vi.mocked(enablePush).mockImplementation(async () => {
    vi.mocked(getPushSupport).mockReturnValue('denied')
    throw new Error('PERMISSION_DENIED')
  })
}

/** 켜기가 구독 단계에서 실패해 권한만 허용(granted)된 상태가 되게 한다. */
function failOnEnable() {
  vi.mocked(getPushSupport).mockReturnValue('default')
  vi.mocked(enablePush).mockImplementation(async () => {
    vi.mocked(getPushSupport).mockReturnValue('granted')
    throw new Error('boom')
  })
}

/** enablePush 를 프라미스로 붙들고, 원하는 때 거절하는 손잡이를 돌려준다(요청 중 상태를 만든다). */
function holdEnablePush() {
  let reject: (error: Error) => void = () => {}
  vi.mocked(enablePush).mockImplementation(
    () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail
      }),
  )
  return (error: Error) => reject(error)
}

/** enablePush 를 붙들고, 원하는 때 성공시키는 손잡이를 돌려준다. */
function holdEnablePushSuccess() {
  let resolve: () => void = () => {}
  vi.mocked(enablePush).mockImplementation(
    () =>
      new Promise<void>((done) => {
        resolve = done
      }),
  )
  return () => resolve()
}

/** 탭과 배너가 함께 있는 실제 InboxList 를 띄운다. 배너가 보이도록 이 파일의 push 설정 핸들러를 앞에 둔다(먼저 맞는 것이 이긴다). */
function renderInboxWithBanner() {
  return renderScreen(<InboxHarness />, {
    handlers: [
      ...handlers,
      http.get('/api/v1/notifications', () => HttpResponse.json([])),
      http.get('/api/v1/notifications/archived', () => HttpResponse.json([])),
      ...inboxSupportHandlers(),
    ],
  })
}

/** 알림 창을 닫았다 여는 것처럼 배너만 언마운트·다시 마운트한다(QueryClient 는 남는다). */
function ReopenableBanner() {
  const [open, setOpen] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)}>
        알림 창
      </button>
      {open && <PushPromptBanner />}
    </>
  )
}

/** 배너를 띄운다. onNavigate 스파이를 함께 돌려준다. */
function renderBanner() {
  const onNavigate = vi.fn()
  const view = renderScreen(<PushPromptBanner onNavigate={onNavigate} />, { handlers })
  return { ...view, onNavigate }
}

describe('PushPromptBanner', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.mocked(getPushSupport).mockReset()
    vi.mocked(enablePush).mockReset()
    vi.mocked(requestPushPermission).mockClear()
  })

  test('권한 거부면 배너가 거부 안내로 바뀌고 닫음을 저장하지 않는다', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    denyOnEnable()
    const { user } = renderBanner()
    await user.click(await screen.findByTestId('push-prompt-enable'))
    expect(await screen.findByTestId('push-prompt-denied')).toHaveTextContent(
      '알림 권한이 차단되어 있습니다. 브라우저 주소창의 사이트 설정(또는 OS 설정 > 알림)에서 이 사이트의 알림을 허용해 주세요.',
    )
    expect(screen.getByTestId('push-prompt-settings-link')).toBeInTheDocument()
    expect(screen.queryByTestId('push-prompt-enable')).not.toBeInTheDocument()
    expect(localStorage.getItem('pushPromptDismissed')).not.toBe('1')
  })

  test('새로 그려도 거부 안내가 남는다', async () => {
    vi.mocked(getPushSupport).mockReturnValue('denied')
    renderBanner()
    expect(await screen.findByTestId('push-prompt-denied')).toBeInTheDocument()
    // 열기만 해서는 초점을 옮기지 않는다(WP-3266)
    expect(document.body).toHaveFocus()
  })

  // WP-3266 — 상태 영역이 새로 생기면 보조 기술이 읽지 않을 수 있다. 같은 노드의 글자만 바뀌어야 공지된다.
  test('거부 안내는 같은 상태 영역의 글자만 바뀌어 공지된다 (WP-3266)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    denyOnEnable()
    const { user } = renderBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('앱을 닫아도 알림을 받아 보세요')

    await user.click(button)

    expect(await screen.findByTestId('push-prompt-denied')).toBe(status)
    expect(status).toHaveTextContent(PUSH_DENIED_GUIDE)
    expect(screen.getByTestId('push-prompt-settings-link')).toHaveAccessibleDescription(PUSH_DENIED_GUIDE)
  })

  test('키보드로 눌러 거부되면 초점이 알림 설정 링크로 간다 (WP-3266)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    denyOnEnable()
    const { user } = renderBanner()
    ;(await screen.findByTestId('push-prompt-enable')).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByTestId('push-prompt-settings-link')).toHaveFocus())
  })

  test('요청 중에는 aria-disabled 로 잠그고 다시 눌러도 요청하지 않으며, 창만 닫으면 단추에 초점이 남는다 (WP-3266)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const reject = holdEnablePush()
    const { user, queryClient } = renderBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    // 네이티브 disabled 는 브라우저에서 초점을 body 로 떨어뜨린다
    expect(button).not.toHaveAttribute('disabled')

    await user.keyboard('{Enter}')
    expect(requestPushPermission).toHaveBeenCalledTimes(1)
    expect(enablePush).toHaveBeenCalledTimes(1)

    reject(new Error('PERMISSION_DISMISSED'))
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(button).toHaveFocus()

    // 창만 닫은 뒤에는 표지를 거둔다 — 나중에 다른 경로로 거부 상태가 돼도 초점을 가져가지 않는다.
    button.blur()
    vi.mocked(getPushSupport).mockReturnValue('denied')
    act(() => {
      queryClient.setQueryData(['push', 'config'], { enabled: true, vapidPublicKey: 'BKEY2' })
    })
    expect(await screen.findByTestId('push-prompt-settings-link')).toBeInTheDocument()
    expect(document.body).toHaveFocus()
  })

  test('요청 중 다른 곳으로 옮긴 초점은 빼앗지 않는다 (WP-3266)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const reject = holdEnablePush()
    const { user } = renderBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))

    const close = screen.getByTestId('push-prompt-dismiss')
    close.focus()
    vi.mocked(getPushSupport).mockReturnValue('denied')
    reject(new Error('PERMISSION_DENIED'))

    expect(await screen.findByTestId('push-prompt-settings-link')).toBeInTheDocument()
    expect(close).toHaveFocus()
  })

  test('키보드로 누른 뒤 요청 중에 마우스로 다시 눌러도 거부되면 초점이 링크로 간다 (WP-3266)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const reject = holdEnablePush()
    const { user } = renderBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))

    await user.click(button)
    expect(enablePush).toHaveBeenCalledTimes(1)
    vi.mocked(getPushSupport).mockReturnValue('denied')
    reject(new Error('PERMISSION_DENIED'))

    await waitFor(() => expect(screen.getByTestId('push-prompt-settings-link')).toHaveFocus())
  })

  test('안내형에서 X 를 누르면 닫음을 저장하고 사라진다', async () => {
    vi.mocked(getPushSupport).mockReturnValue('denied')
    const { user } = renderBanner()
    await user.click(await screen.findByTestId('push-prompt-dismiss'))
    expect(localStorage.getItem('pushPromptDismissed')).toBe('1')
    expect(screen.queryByTestId('push-prompt-banner')).not.toBeInTheDocument()
  })

  // WP-3279 — 권한은 허용됐는데 구독이 실패하면 지원 상태가 granted 로 바뀐다. 다시 시도할 길이 남아야 한다.
  test('구독 실패면 배너가 남고 다시 누를 수 있다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const reject = holdEnablePush()
    const { user } = renderBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    await user.click(button)
    // 요청 중 상태를 확인한 뒤 실패시켜, 아래 단언이 실패 뒤의 화면을 읽게 한다
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(enablePush).toHaveBeenCalledTimes(1)
    vi.mocked(getPushSupport).mockReturnValue('granted')
    reject(new Error('boom'))
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    expect(screen.getByTestId('push-prompt-banner')).toBeInTheDocument()
    expect(screen.getByTestId('push-prompt-enable')).toBe(button)
    expect(localStorage.getItem('pushPromptDismissed')).toBeNull()

    // 재시도 요청 중에도 단추는 남고 잠긴다
    holdEnablePush()
    await user.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    expect(enablePush).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('push-prompt-enable')).toBe(button)
  })

  // WP-3279 — 권한 창에서 허용한 직후(구독 요청 중) 다시 그려져도 단추가 사라지면 안 된다.
  test('첫 요청 중 지원 상태가 granted 가 된 채 다시 그려져도 단추와 초점이 남는다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    holdEnablePush()
    const { user, queryClient } = renderBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))

    vi.mocked(getPushSupport).mockReturnValue('granted')
    vi.mocked(getPushSupport).mockClear()
    act(() => {
      queryClient.setQueryData(['push', 'config'], { enabled: true, vapidPublicKey: 'BKEY2' })
    })
    // 실제로 다시 그려졌는지 확인한 뒤 단추를 본다
    await waitFor(() => expect(getPushSupport).toHaveBeenCalled())
    expect(screen.getByTestId('push-prompt-enable')).toBe(button)
    expect(button).toHaveFocus()
  })

  test('구독 성공이면 닫음을 저장한다', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    vi.mocked(enablePush).mockResolvedValue(undefined)
    const { user } = renderBanner()
    await user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(localStorage.getItem('pushPromptDismissed')).toBe('1'))
  })

  // e2e inbox 배너 테스트에서 옮김 — 닫음은 기기별로 저장돼 새로 열어도 다시 보이지 않는다(저장을 지우면 다시 보이는 것이 양성 대조).
  test('미구독이면 배너가 보이고 닫으면 저장돼 다시 열어도 보이지 않는다', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const first = renderBanner()
    expect(await screen.findByTestId('push-prompt-banner')).toBeInTheDocument()
    await first.user.click(screen.getByTestId('push-prompt-dismiss'))
    expect(screen.queryByTestId('push-prompt-banner')).not.toBeInTheDocument()
    expect(localStorage.getItem('pushPromptDismissed')).toBe('1')
    first.unmount()

    const second = renderBanner()
    // 서버 설정 조회가 끝난 뒤에도 없어야 한다 — 조회 중이라 없는 것과 구분한다.
    await waitFor(() => expect(second.queryClient.getQueryState(['push', 'config'])?.status).toBe('success'))
    expect(screen.queryByTestId('push-prompt-banner')).not.toBeInTheDocument()
    second.unmount()

    localStorage.removeItem('pushPromptDismissed')
    renderBanner()
    expect(await screen.findByTestId('push-prompt-banner')).toBeInTheDocument()
  })

  // WP-922 — 보이는 크기는 작게 두고 ::after 로 터치 영역을 44px 이상으로 넓힌다. 계산 스타일은 jsdom 이 못 재므로 클래스로 지킨다
  // (실제 44px 이상인지는 e2e notification-settings 의 @layout 테스트가 잰다).
  test('「알림 켜기」·「배너 닫기」는 ::after 로 터치 영역을 넓히는 클래스를 가진다', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    renderBanner()
    expect((await screen.findByTestId('push-prompt-enable')).className).toContain('after:-inset-y-3.5')
    expect(screen.getByTestId('push-prompt-dismiss').className).toContain('after:-inset-2')
  })

  test('알림 설정 링크는 onNavigate 뒤 설정 화면으로 간다', async () => {
    vi.mocked(getPushSupport).mockReturnValue('denied')
    const { user, onNavigate, location } = renderBanner()
    await user.click(await screen.findByTestId('push-prompt-settings-link'))
    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(location()).toBe('/settings/notifications')
  })

  test.each(['unsupported', 'ios-needs-install', 'granted'] as const)('지원 상태 %s 면 배너가 없다', async (support) => {
    vi.mocked(getPushSupport).mockReturnValue(support)
    renderBanner()
    // 지원 상태는 config 조회가 끝난 뒤에야 읽힌다 — 읽힌 것을 확인한 뒤 배너가 없어야 한다(조회 전에 통과하지 않게)
    await waitFor(() => expect(getPushSupport).toHaveBeenCalled())
    expect(screen.queryByTestId('push-prompt-banner')).not.toBeInTheDocument()
  })

  // WP-3279 — 켜기 성공·X 로 배너가 사라지면 초점이 body 로 떨어지지 않고 선택된 인박스 탭에 남는다.
  const gone = () => waitFor(() => expect(screen.queryByTestId('push-prompt-banner')).not.toBeInTheDocument())

  test('켜기에 실패한 뒤 보관함에 다녀와도 배너가 남아 다시 누를 수 있다 (WP-3279)', async () => {
    failOnEnable()
    const { user } = renderInboxWithBanner()
    await user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(enablePush).toHaveBeenCalledTimes(1))
    await user.click(screen.getByTestId('inbox-tab-archive'))
    // 배너는 받은 알림 보기에서만 보인다
    expect(screen.queryByTestId('push-prompt-banner')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('inbox-tab-inbox'))
    await user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(enablePush).toHaveBeenCalledTimes(2))
  })

  test('키보드로 켜기에 성공하면 초점이 인박스 탭으로 간다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    vi.mocked(enablePush).mockResolvedValue(undefined)
    const { user } = renderInboxWithBanner()
    ;(await screen.findByTestId('push-prompt-enable')).focus()
    await user.keyboard('{Enter}')
    await gone()
    await waitFor(() => expect(screen.getByTestId('inbox-tab-inbox')).toHaveFocus())
  })

  test.each(['default', 'denied'] as const)('%s 상태에서 키보드로 닫으면 초점이 인박스 탭으로 간다 (WP-3279)', async (support) => {
    vi.mocked(getPushSupport).mockReturnValue(support)
    const { user } = renderInboxWithBanner()
    ;(await screen.findByTestId('push-prompt-dismiss')).focus()
    await user.keyboard('{Enter}')
    await gone()
    await waitFor(() => expect(screen.getByTestId('inbox-tab-inbox')).toHaveFocus())
  })

  test('마우스로 닫으면 초점을 옮기지 않는다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const { user } = renderInboxWithBanner()
    await user.click(await screen.findByTestId('push-prompt-dismiss'))
    await gone()
    expect(document.body).toHaveFocus()
  })

  test('키보드로 켠 뒤 요청 중에 마우스로 닫으면 초점을 옮기지 않는다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const resolve = holdEnablePushSuccess()
    const { user } = renderInboxWithBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    await user.click(screen.getByTestId('push-prompt-dismiss'))
    await gone()
    expect(document.body).toHaveFocus()
    await act(async () => resolve())
    expect(document.body).toHaveFocus()
  })

  test('키보드로 켠 뒤 요청 중에 키보드로 닫아도 초점이 인박스 탭으로 간다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const resolve = holdEnablePushSuccess()
    const { user } = renderInboxWithBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    screen.getByTestId('push-prompt-dismiss').focus()
    await user.keyboard('{Enter}')
    await gone()
    await waitFor(() => expect(screen.getByTestId('inbox-tab-inbox')).toHaveFocus())
    await act(async () => resolve())
    expect(screen.getByTestId('inbox-tab-inbox')).toHaveFocus()
  })

  test('요청 중 다른 곳으로 옮긴 초점은 성공 뒤에도 그대로다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const resolve = holdEnablePushSuccess()
    const { user } = renderInboxWithBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    const other = screen.getByTestId('inbox-tab-archive')
    other.focus()
    await act(async () => resolve())
    await gone()
    expect(other).toHaveFocus()
  })

  test('켜기에 실패한 뒤 배너를 새로 열어도 남고, 성공하면 실패 표시를 지운다 (WP-3279)', async () => {
    failOnEnable()
    const first = renderBanner()
    await first.user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(enablePush).toHaveBeenCalledTimes(1))
    first.unmount()

    vi.mocked(enablePush).mockResolvedValue(undefined)
    const second = renderBanner()
    await second.user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(localStorage.getItem('pushPromptDismissed')).toBe('1'))
    expect(localStorage.getItem('pushPromptEnableAttempted')).not.toBe('1')
  })

  test('켜기에 실패한 뒤 배너를 닫으면 실패 표시를 지운다 (WP-3279)', async () => {
    failOnEnable()
    const { user } = renderBanner()
    await user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(localStorage.getItem('pushPromptEnableAttempted')).toBe('1'))
    await user.click(screen.getByTestId('push-prompt-dismiss'))
    expect(localStorage.getItem('pushPromptEnableAttempted')).toBe('0')
  })

  test('요청 중 배너가 닫혔다가(알림 창 닫기) 실패해도 다시 열면 남는다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const reject = holdEnablePush()
    const first = renderBanner()
    await first.user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(enablePush).toHaveBeenCalledTimes(1))
    first.unmount()
    vi.mocked(getPushSupport).mockReturnValue('granted')
    await act(async () => reject(new Error('boom')))

    renderBanner()
    expect(await screen.findByTestId('push-prompt-enable')).toBeInTheDocument()
  })

  test('요청 중에 다시 연 배너는 단추를 잠그고, 열지 않은 사이 성공해도 시도 표시를 지운다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const resolve = holdEnablePushSuccess()
    const { user } = renderScreen(<ReopenableBanner />, { handlers })
    await user.click(await screen.findByTestId('push-prompt-enable'))
    await waitFor(() => expect(enablePush).toHaveBeenCalledTimes(1))
    await user.click(screen.getByText('알림 창'))
    await user.click(screen.getByText('알림 창'))

    const button = await screen.findByTestId('push-prompt-enable')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    await user.click(button)
    expect(enablePush).toHaveBeenCalledTimes(1)
    await user.click(screen.getByText('알림 창'))

    await act(async () => resolve())
    await waitFor(() => expect(localStorage.getItem('pushPromptEnableAttempted')).toBeNull())
  })

  test('키보드로 켠 뒤 보관함으로 옮기면 성공해도 초점을 보관함 탭으로 가져가지 않는다 (WP-3279)', async () => {
    vi.mocked(getPushSupport).mockReturnValue('default')
    const resolve = holdEnablePushSuccess()
    const { user } = renderInboxWithBanner()
    const button = await screen.findByTestId('push-prompt-enable')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    await user.click(screen.getByTestId('inbox-tab-archive'))
    screen.getByTestId('inbox-tab-archive').blur()
    await act(async () => resolve())
    await waitFor(() => expect(localStorage.getItem('pushPromptDismissed')).toBe('1'))
    expect(document.body).toHaveFocus()
  })
})
