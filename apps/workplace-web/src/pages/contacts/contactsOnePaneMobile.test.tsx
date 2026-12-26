// 휴대폰 화면에는 한 칸 배치(「목록으로」)를 쓰지 않는다(WP-3661) — 휴대폰은 상세 헤더의 ‹ 가 그 일을 한다.
// 두 칸을 감싼 폭이 600px 미만이어도 마찬가지다. 한 파일 한 뷰포트라 데스크톱 판정(contactsOnePane.test.tsx)과 나눴다.
import { screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { ContactModuleLayout } from '@/components/contacts/ContactModuleLayout'
import { ContactsPage } from '@/pages/contacts/ContactsPage'
import { stubPanesResize } from '@/test/kits/contacts/panesResize'
import { emptyTree } from '@/test/kits/contacts/testkit-b8'
import { contactHandlers } from '@/test/kits/mobile/contacts'
import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'

mockViewport()

afterEach(() => {
  vi.unstubAllGlobals()
})

test('휴대폰에서는 폭이 390 이어도 ‹ 헤더만 있고 「목록으로」가 없다', async () => {
  const resizePanes = stubPanesResize()
  renderMobileModule(<ContactModuleLayout />, [['/contacts', <ContactsPage />]], {
    path: '/contacts?contact=member:1',
    handlers: [...contactHandlers(), emptyTree()],
  })
  await screen.findByTestId('contact-detail-member')
  resizePanes(390)

  expect(screen.getByTestId('contact-back')).toBeInTheDocument()
  expect(screen.queryByTestId('contact-back-to-list')).not.toBeInTheDocument()
})
