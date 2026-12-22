// 메일 첨부 한 줄 칩(WP-3154) — 접힘·펼침·폭 변화. jsdom 은 폭을 재지 못해 offsetWidth·clientWidth·ResizeObserver 를 이 파일에서 대신한다.
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { renderMail } from '@/test/kits/mail/testkit-b4'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { EmailAttachmentMeta } from '@/types/mailMessage'

import { detail, summary } from '../../../e2e/factories/mail.factory'
import { MailAttachmentStrip } from './MailAttachmentStrip'

const attachment = (id: number, filename = `파일${id}.pdf`): EmailAttachmentMeta => ({
  id,
  filename,
  contentType: 'application/pdf',
  sizeBytes: 1024,
  contentId: null,
})
const FIVE = [1, 2, 3, 4, 5].map((id) => attachment(id))

// ── 폭 대체 — 측정 줄의 칩은 100px·「+n개」 단추는 71px, 목록 칸은 listWidth ──
let listWidth = 0
let resizeCallbacks: (() => void)[] = []

beforeEach(() => {
  listWidth = 1000
  resizeCallbacks = []
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if ('measureToggle' in this.dataset) return 71
    return this.dataset.measureId ? 100 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'mail-attachments' ? listWidth : 0
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const chips = () => within(screen.getByTestId('mail-attachments')).queryAllByTestId(/^mail-attachment-open-/)
const toggle = () => screen.getByTestId('mail-attachments-toggle')
/** 칸 폭을 바꾸고 관찰자에게 알린다. */
const resize = (width: number) => {
  listWidth = width
  act(() => resizeCallbacks.forEach((callback) => callback()))
}

describe('MailAttachmentStrip', () => {
  test('칸이 넓으면 칩이 모두 보이고 「+n개」가 없다', () => {
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    expect(chips()).toHaveLength(5)
    expect(screen.queryByTestId('mail-attachments-toggle')).not.toBeInTheDocument()
  })

  test('칸이 좁으면 앞 N개만 보이고 「+n개」의 n 은 숨은 수다', () => {
    listWidth = 320 // 101×2 + 8 + 8 + 72 = 290 ≤ 320, 3개면 399
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    expect(chips().map((c) => c.getAttribute('data-testid'))).toEqual(['mail-attachment-open-1', 'mail-attachment-open-2'])
    expect(toggle()).toHaveAccessibleName('+3개 첨부 더 보기')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(toggle()).toHaveAttribute('aria-controls', screen.getByTestId('mail-attachments').id)
    // 목록 이름의 수는 보이는 개수가 아니라 전체 첨부 수다.
    expect(screen.getByTestId('mail-attachments')).toHaveAccessibleName('첨부 파일 5개')
  })

  test('펼치고 접는 동안 같은 단추가 초점을 지닌다(Enter·Space)', async () => {
    listWidth = 320
    const user = userEvent.setup()
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    const button = toggle()
    button.focus()
    await user.keyboard('{Enter}')
    expect(chips()).toHaveLength(5)
    expect(button).toHaveAccessibleName('첨부 접기')
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(document.activeElement).toBe(button)
    await user.keyboard(' ')
    expect(chips()).toHaveLength(2)
    expect(button).toHaveAccessibleName('+3개 첨부 더 보기')
    expect(document.activeElement).toBe(button)
  })

  test('칸 폭이 바뀌면 보이는 개수를 다시 센다', () => {
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    resize(320)
    expect(chips()).toHaveLength(2)
    expect(toggle()).toHaveAccessibleName('+3개 첨부 더 보기')
    resize(1000)
    expect(chips()).toHaveLength(5)
    expect(screen.queryByTestId('mail-attachments-toggle')).not.toBeInTheDocument()
  })

  test('「+n개」 자리는 잰 단추 폭만큼 남긴다 — 단추가 넓으면 칩을 덜 보인다', () => {
    listWidth = 290 // 101×2 + 8 + 8 + 72 = 290 — 딱 들어간다
    const { unmount } = renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    expect(chips()).toHaveLength(2)
    unmount()
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if ('measureToggle' in this.dataset) return 90
      return this.dataset.measureId ? 100 : 0
    })
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    expect(chips()).toHaveLength(1)
  })

  test('펼친 상태는 칸 폭이 바뀌어도 남고 「접기」도 남는다', async () => {
    listWidth = 320
    const user = userEvent.setup()
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    await user.click(toggle())
    resize(1000)
    expect(toggle()).toHaveAccessibleName('첨부 접기')
    resize(320)
    expect(chips()).toHaveLength(5)
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  })

  test('칸이 넓어진 뒤 「접기」를 눌러 단추가 사라지면 초점은 마지막 칩으로 간다', async () => {
    listWidth = 320
    const user = userEvent.setup()
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    await user.click(toggle())
    resize(1000)
    await user.click(toggle())
    expect(screen.queryByTestId('mail-attachments-toggle')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByTestId('mail-attachment-open-5'))
  })

  test('첨부 1개는 칸이 아주 좁아도 크기까지 보이고 단추가 없다', () => {
    listWidth = 10
    renderWithProviders(<MailAttachmentStrip attachments={[attachment(1)]} onPreview={() => {}} />)
    expect(chips()).toHaveLength(1)
    expect(screen.queryByTestId('mail-attachments-toggle')).not.toBeInTheDocument()
    // 접힌 것이 없으면 단추와 자리를 나누지 않으므로 크기를 숨기지 않는다.
    expect(chips()[0].lastElementChild!).not.toHaveClass('@max-[14rem]:hidden')
  })

  test('칩을 누르면 그 첨부로 onPreview', async () => {
    const onPreview = vi.fn()
    const user = userEvent.setup()
    renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={onPreview} />)
    await user.click(screen.getByTestId('mail-attachment-open-2'))
    expect(onPreview).toHaveBeenCalledWith(FIVE[1])
  })

  test('좁은 칸에서는 접힌 칩만 크기를 숨긴다 — 측정 복제와 펼친 칩은 그대로', async () => {
    listWidth = 320
    const user = userEvent.setup()
    const { container } = renderWithProviders(<MailAttachmentStrip attachments={FIVE} onPreview={() => {}} />)
    // jsdom 은 컨테이너 쿼리를 풀지 못해 클래스로 본다. 실제 겹침은 브라우저 E2E 몫이다.
    const sizeOf = (chip: Element) => chip.lastElementChild!
    expect(sizeOf(chips()[0])).toHaveClass('@max-[14rem]:hidden')
    expect(sizeOf(container.querySelector('[data-measure-id] > span')!)).not.toHaveClass('@max-[14rem]:hidden')
    await user.click(toggle())
    expect(sizeOf(chips()[0])).not.toHaveClass('@max-[14rem]:hidden')
  })

  test('긴 이름은 확장자 꼬리를 따로 그려 잘리지 않게 한다', () => {
    renderWithProviders(<MailAttachmentStrip attachments={[attachment(9, '2026년 하반기 워크숍 일정과 참석자 명단 최종본.xlsx')]} onPreview={() => {}} />)
    const tail = screen.getByTestId('mail-attachment-name-9').lastElementChild!
    expect(tail.textContent).toMatch(/\.xlsx$/)
    expect(tail).toHaveClass('shrink-0')
  })
})

test('메일 화면 — 펼침은 그 메일 안에서만: 다른 메일에 갔다 돌아오면 접혀 있다', async () => {
  listWidth = 320
  const { user } = renderMail('/mail/1?messageId=7', {
    handlers: [
      http.get('/api/v1/mail/accounts/1/messages', () =>
        HttpResponse.json([summary({ id: 7, subject: 'A', seen: true }), summary({ id: 8, subject: 'B', seen: true })]),
      ),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: 'A', seen: true, attachments: FIVE }))),
      http.get('/api/v1/mail/messages/8', () =>
        HttpResponse.json(detail({ id: 8, subject: 'B', seen: true, attachments: [11, 12, 13, 14].map((id) => attachment(id)) })),
      ),
    ],
  })
  await user.click(await screen.findByTestId('mail-attachments-toggle'))
  expect(chips()).toHaveLength(5)
  await user.click(screen.getByTestId('mail-row-8'))
  await screen.findByTestId('mail-attachment-open-11')
  expect(toggle()).toHaveAccessibleName('+2개 첨부 더 보기')
  await user.click(screen.getByTestId('mail-row-7'))
  await screen.findByTestId('mail-attachment-open-1')
  await waitFor(() => expect(toggle()).toHaveAttribute('aria-expanded', 'false'))
  expect(chips()).toHaveLength(2)
})
