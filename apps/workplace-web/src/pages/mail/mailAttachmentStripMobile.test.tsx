// 메일 첨부 줄(WP-3154) 휴대폰 화면 — 오른쪽 끝 흐림. jsdom 은 폭을 재지 못해 첨부 줄의 scrollWidth·clientWidth·scrollLeft 를 대신한다.
// 흐림이 실제 화면 끝에 놓이는지는 E2E(e2e/pages/mobile/mail-detail-mobile.spec.ts)가 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { mailMessageKeys } from '@/hooks/queries/mailMessageKeys'
import { renderMail } from '@/test/kits/mail/testkit-b4'
import { nextFrames } from '@/test/nextFrames'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import { mockViewport } from '@/test/viewport'
import type { EmailAttachmentMeta } from '@/types/mailMessage'

import { detail, summary } from '../../../e2e/factories/mail.factory'

mockViewport()

const attachment = (id: number): EmailAttachmentMeta => ({ id, filename: `파일${id}.pdf`, contentType: 'application/pdf', sizeBytes: 1024, contentId: null })

// ── 폭 대체 — 첨부 줄만 칩 하나를 100px 로 보고, 보이는 폭은 300px. scrollLeft 는 요소별로 기억한다. ──
const CHIP_WIDTH = 100
const VIEW_WIDTH = 300
let scrollLefts = new WeakMap<Element, number>()
const isList = (el: Element) => (el as HTMLElement).dataset.testid === 'mail-attachments'

beforeEach(() => {
  scrollLefts = new WeakMap()
  Object.defineProperties(HTMLElement.prototype, {
    scrollWidth: {
      configurable: true,
      get(this: HTMLElement) {
        return isList(this) ? this.children.length * CHIP_WIDTH : 0
      },
    },
    clientWidth: {
      configurable: true,
      get(this: HTMLElement) {
        return isList(this) ? VIEW_WIDTH : 0
      },
    },
    scrollLeft: {
      configurable: true,
      get(this: HTMLElement) {
        return scrollLefts.get(this) ?? 0
      },
      set(this: HTMLElement, value: number) {
        scrollLefts.set(this, value)
      },
    },
  })
})

afterEach(() => {
  // 원래는 Element.prototype 에 있다 — 덧씌운 것을 지우면 되돌아간다.
  for (const key of ['scrollWidth', 'clientWidth', 'scrollLeft']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

const BELL = http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 }))
const list = () => screen.getByTestId('mail-attachments')
const fade = () => screen.queryByTestId('mail-attachments-fade')

/** 메일별 첨부 수를 주고 메일 화면을 연다. */
function openMail(messageId: number, counts: Record<number, number>) {
  const ids = Object.keys(counts).map(Number)
  return renderMail(`/mail/1?messageId=${messageId}`, {
    handlers: [
      BELL,
      http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json(ids.map((id) => summary({ id, subject: `메일${id}`, seen: true })))),
      ...ids.map((id) =>
        http.get(`/api/v1/mail/messages/${id}`, () =>
          HttpResponse.json(
            detail({ id, subject: `메일${id}`, seen: true, attachments: Array.from({ length: counts[id] }, (_, i) => attachment(id * 100 + i)) }),
          ),
        ),
      ),
    ],
  })
}

/** 첨부 줄이 뜨고 폭을 한 번 잰 뒤까지 기다린다 — 흐림은 그린 다음 프레임(rAF 두 겹)에 재므로 몇 프레임을 흘린다. */
async function listReady() {
  await screen.findByTestId('mail-attachments', undefined, { timeout: PAGE_LOAD_TIMEOUT })
  await nextFrames()
}

describe('휴대폰 첨부 줄 흐림', () => {
  test('첨부가 폭을 넘치면 오른쪽 끝 흐림이 있다', async () => {
    openMail(7, { 7: 5 })
    await listReady()
    expect(fade()).toHaveAttribute('aria-hidden', 'true')
    expect(fade()).toHaveClass('pointer-events-none')
  })

  test('모두 들어가면 흐림이 없다', async () => {
    openMail(7, { 7: 3 })
    await listReady()
    expect(fade()).not.toBeInTheDocument()
  })

  test('끝까지 밀면 사라지고, 되밀면 다시 나온다', async () => {
    openMail(7, { 7: 5 })
    await listReady()
    expect(fade()).toBeInTheDocument()
    // 500 - 300 = 200 이 끝. 1px 오차까지 끝으로 본다.
    list().scrollLeft = 199
    fireEvent.scroll(list())
    expect(fade()).not.toBeInTheDocument()
    list().scrollLeft = 100
    fireEvent.scroll(list())
    expect(fade()).toBeInTheDocument()
  })

  test('접힘 단추(「+n개」)는 없고 모든 칩이 줄에 있다', async () => {
    openMail(7, { 7: 5 })
    await listReady()
    expect(screen.queryByTestId('mail-attachments-toggle')).not.toBeInTheDocument()
    expect(within(list()).getAllByTestId(/^mail-attachment-open-/)).toHaveLength(5)
    expect(list()).toHaveAccessibleName('첨부 파일 5개')
  })

  test('넘치는 메일에서 모두 들어가는 메일로 가면 흐림이 없다', async () => {
    const { user } = openMail(7, { 7: 5, 8: 3 })
    await listReady()
    expect(fade()).toBeInTheDocument()
    await user.click(within(screen.getByTestId('mail-back')).getByTestId('mobile-back'))
    await user.click(await screen.findByTestId('mail-row-8'))
    await screen.findByTestId('mail-attachment-open-800')
    await nextFrames()
    expect(fade()).not.toBeInTheDocument()
  })

  test('같은 메일에서 첨부 구성이 바뀌면 흐림을 다시 판정한다', async () => {
    // 늦게 실린 첨부·목록에서 빠진 본문 이미지처럼, 열어 둔 채로 첨부 수가 달라지는 경우.
    let count = 5
    const { queryClient } = renderMail('/mail/1?messageId=7', {
      handlers: [
        BELL,
        http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 7, seen: true })])),
        http.get('/api/v1/mail/messages/7', () =>
          HttpResponse.json(detail({ id: 7, seen: true, attachments: Array.from({ length: count }, (_, i) => attachment(700 + i)) })),
        ),
      ],
    })
    await listReady()
    expect(fade()).toBeInTheDocument()
    const listBefore = list()
    const refetchWith = async (next: number) => {
      count = next
      await act(() => queryClient.refetchQueries({ queryKey: mailMessageKeys.detail(7) }))
      await waitFor(() => expect(within(list()).getAllByTestId(/^mail-attachment-open-/)).toHaveLength(next))
    }
    await refetchWith(3)
    await waitFor(() => expect(fade()).not.toBeInTheDocument())
    await refetchWith(5)
    await waitFor(() => expect(fade()).toBeInTheDocument())
    // 줄이 새로 그려진 것이 아니라 같은 요소에서 다시 잰 것이다.
    expect(list()).toBe(listBefore)
  })
})
