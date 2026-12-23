// 연락처 삭제 뒤 초점 복귀(WP-2875 리뷰 후속) — 휴대폰 화면 테스트.
// 휴대폰은 상세가 목록을 덮고(목록 칸 hidden), 상세 닫기가 history 뒤로 가기(popstate)라 데스크톱보다 늦게 닫힌다.
// 그 사이 초점이 확인 창 「삭제」에 남거나 숨은 목록의 행이 focus 를 못 받아도 결국 인접 행 → 검색 칸으로 가는지 본다.
// 한 파일 한 뷰포트라 데스크톱 판정(contactsPage.test.tsx)과 나눴다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { ContactModuleLayout } from '@/components/contacts/ContactModuleLayout'
import { ContactsPage } from '@/pages/contacts/ContactsPage'
import { emptyTree } from '@/test/kits/contacts/testkit-b8'
import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'

import { external, externalDetail, page as makePage } from '../../../e2e/factories/contacts.factory'

mockViewport()

afterEach(() => {
  vi.restoreAllMocks()
})

/** 연락처 행 단추. */
const rowButton = (id: number) => within(screen.getByTestId(`contact-row-EXTERNAL-${id}`)).getAllByRole('button')[0]

/** 외부 연락처 ids 를 목록에 두고 openId 를 열어 삭제 → 확인까지 누른다. 지운 연락처는 다음 목록 조회에서 빠진다. */
async function deleteExternalAndConfirm(ids: number[], openId: number, onDeleted?: () => void) {
  const deleted = new Set<number>()
  // 휴대폰 모듈 모양(레이아웃 → 화면) — 앱 셸 Provider·머리줄 부가 조회(안 읽은 알림 등)는 키트가 깐다.
  const handlers = [
    emptyTree(),
    http.get('/api/v1/contacts', () =>
      HttpResponse.json(makePage(ids.filter((i) => !deleted.has(i)).map((i) => external({ id: i, name: `연락처${i}` })))),
    ),
    http.get('/api/v1/contacts/facets', () => HttpResponse.json({ organizations: [], titles: [], organizationCounts: [] })),
    http.get('/api/v1/contacts/external/:id', ({ params }) =>
      HttpResponse.json(externalDetail({ id: Number(params.id), name: `연락처${params.id}` })),
    ),
    http.delete('/api/v1/contacts/external/:id', ({ params }) => {
      deleted.add(Number(params.id))
      onDeleted?.()
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  const view = renderMobileModule(<ContactModuleLayout />, [['/contacts', <ContactsPage />]], { path: '/contacts', handlers })
  await screen.findByTestId(`contact-row-EXTERNAL-${openId}`)
  await view.user.click(rowButton(openId))
  // 휴대폰은 상세가 목록을 덮고 뒤로 가기 막대가 뜬다.
  expect(await screen.findByTestId('contact-back')).toBeInTheDocument()
  await view.user.click(await screen.findByTestId('contact-delete'))
  const confirm = await screen.findByRole('alertdialog')
  await view.user.click(within(confirm).getByRole('button', { name: '삭제' }))
  return view
}

test('휴대폰에서 연락처를 삭제하면 상세가 닫히고 초점이 다음 행으로 간다(WP-2875)', async () => {
  await deleteExternalAndConfirm([100, 101], 100)
  await waitFor(() => expect(screen.queryByTestId('contact-back')).not.toBeInTheDocument())
  await waitFor(() => expect(rowButton(101)).toHaveFocus())
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})

test('휴대폰에서 하나뿐인 연락처를 삭제하면 검색 칸으로 간다(WP-2875)', async () => {
  await deleteExternalAndConfirm([100], 100)
  await waitFor(() => expect(screen.getByTestId('contact-search')).toHaveFocus())
})

// 리뷰 후속 1 — 닫히는 확인 창(Radix)이 늦게 초점을 트리거 쪽으로 돌리는 순간을 흉내 낸다: 삭제 응답 직후 닫히는(data-state=closed)
// 확인 창 모양 요소에 초점을 두고, 행이 처음 초점을 받으면 한 번 그쪽으로 다시 빼앗는다. 그래도 끝내 다음 행에 남아야 한다.
test('닫히는 확인 창이 초점을 늦게 돌려도 다음 행으로 다시 잡는다(WP-2875)', async () => {
  const lingering = document.createElement('div')
  lingering.setAttribute('role', 'alertdialog')
  lingering.setAttribute('data-state', 'closed')
  const stuck = document.createElement('button')
  stuck.textContent = '삭제'
  lingering.append(stuck)
  let pulledBack = false
  const onFocusIn = (e: FocusEvent) => {
    const t = e.target as HTMLElement
    if (pulledBack || !t.closest('[data-testid="contact-row-EXTERNAL-101"]')) return
    pulledBack = true
    setTimeout(() => stuck.focus(), 0)
  }
  document.addEventListener('focusin', onFocusIn)
  try {
    await deleteExternalAndConfirm([100, 101], 100, () => {
      setTimeout(() => {
        document.body.append(lingering)
        stuck.focus()
      }, 0)
    })
    await waitFor(() => expect(pulledBack).toBe(true))
    await waitFor(() => expect(rowButton(101)).toHaveFocus())
  } finally {
    document.removeEventListener('focusin', onFocusIn)
    lingering.remove()
  }
})

// 리뷰 후속 2 — 숨은 목록(display:none)의 행은 focus 를 받지 못한다. jsdom 은 CSS 를 그리지 않으니 행 단추의 focus 를 막아 흉내 낸다.
test('인접 행이 끝내 focus 를 못 받으면 마지막 회차에 검색 칸으로 넘어간다(WP-2875)', async () => {
  const realFocus = HTMLElement.prototype.focus
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, opts?: FocusOptions) {
    if (this.closest('[data-testid^="contact-row-"]')) return
    realFocus.call(this, opts)
  })
  await deleteExternalAndConfirm([100, 101], 100)
  await waitFor(() => expect(screen.getByTestId('contact-search')).toHaveFocus(), { timeout: 3000 })
  expect(document.activeElement).not.toBe(document.body)
})
