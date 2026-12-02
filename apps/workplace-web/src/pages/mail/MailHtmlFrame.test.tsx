// WP-2269 메일 HTML iframe — 표시 설정 조회가 끝난 뒤 한 번만 만들어, 늦은 조회로 iframe 이 다시 만들어지지 않는지 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { MailHtmlFrame } from './MailHtmlFrame'

const URL = '/api/v1/users/me/display-preferences'

test('설정 조회 중에는 iframe 을 만들지 않고, LARGE 를 받으면 18.29px 기본 크기로 한 번 만든다', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const { container } = renderScreen(<MailHtmlFrame html="<p>본문</p>" title="메일 본문" />, {
    handlers: [
      http.get(URL, async () => {
        await gate
        return HttpResponse.json({ bodyFontSize: 'LARGE' })
      }),
    ],
  })
  expect(screen.getByTestId('mail-html-frame-pending')).toBeInTheDocument()
  expect(container.querySelector('iframe')).toBeNull()
  release()
  await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1))
  expect(container.querySelector('iframe')!.getAttribute('srcdoc')).toContain('font-size:18.29px')
  expect(screen.queryByTestId('mail-html-frame-pending')).toBeNull()
})

test('설정 조회가 실패해도 기본 크기로 그린다', async () => {
  const { container } = renderScreen(<MailHtmlFrame html="<p>본문</p>" title="메일 본문" />, {
    handlers: [http.get(URL, () => new HttpResponse(null, { status: 500 }))],
  })
  await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1))
  expect(container.querySelector('iframe')!.getAttribute('srcdoc')).not.toContain('data-body-font-size')
})
