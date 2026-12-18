// 설정 › 메일 계정 「목록 보기」 카드(WP-2982) 화면 테스트 — 기본(한 통씩), 고르면 바로 PUT(부분 본문), 같은 값이면 저장 안 함,
// 작성 방식 카드 값 유지(부분 저장이 서로의 값을 지우지 않음), 저장 실패 토스트를 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { record } from '@/test/kits/mail/testkit-b4'
import { renderScreen } from '@/test/renderScreen'
import type { MailUserSettings } from '@/types/mailSettings'

import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'
import { MailComposeModeCard } from './MailComposeModeCard'
import { MailListViewCard } from './MailListViewCard'

const API = '/api/v1'

type Opts = {
  saved?: MailUserSettings
  /** PUT 응답 — 기본은 받은 부분 값을 저장된 설정에 합쳐 돌려준다(서버 부분 갱신과 같다). */
  fail?: boolean
}

/** 두 카드를 함께 띄운다 — PUT 요청 몸체는 puts 에 쌓인다. */
function openCards({ saved = createMailSettings(), fail = false }: Opts = {}) {
  let current = saved
  const put = record<Partial<MailUserSettings>>('put', `${API}/mail/settings`, ({ body }) => {
    if (fail) return HttpResponse.json({ status: 500 }, { status: 500 })
    current = { ...current, ...body }
    return HttpResponse.json(current)
  })
  const view = renderScreen(
    <>
      <MailComposeModeCard />
      <MailListViewCard />
    </>,
    {
      path: '/settings/mail',
      handlers: [http.get(`${API}/mail/settings`, () => HttpResponse.json(current)), put.handler],
    },
  )
  return { ...view, puts: put.calls }
}

describe('목록 보기 카드', () => {
  test('기본은 「한 통씩」이 골라져 있다', async () => {
    openCards({ saved: { composeMode: 'DOCK', listView: 'MESSAGE' } })
    expect(await screen.findByRole('heading', { name: '목록 보기' })).toBeInTheDocument()
    await screen.findByRole('radiogroup', { name: '목록 보기' })
    expect(screen.getByTestId('mail-list-view-message')).toBeChecked()
    expect(screen.getByTestId('mail-list-view-conversation')).not.toBeChecked()
  })

  test('「대화로 묶기」를 고르면 바로 PUT {listView:CONVERSATION} 을 보낸다', async () => {
    const { user, puts } = openCards()
    await screen.findByRole('radiogroup', { name: '목록 보기' })
    await user.click(screen.getByTestId('mail-list-view-conversation'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual({ listView: 'CONVERSATION' })
    expect(screen.getByTestId('mail-list-view-conversation')).toBeChecked()
  })

  test('이미 고른 값을 다시 고르면 저장하지 않는다', async () => {
    const { user, puts } = openCards()
    await screen.findByRole('radiogroup', { name: '목록 보기' })
    await user.click(screen.getByTestId('mail-list-view-message'))
    expect(puts).toHaveLength(0)
  })

  test('목록 보기를 저장해도 작성 방식 값이 남는다', async () => {
    const { user, puts } = openCards()
    await screen.findByRole('radiogroup', { name: '목록 보기' })
    await screen.findByRole('radiogroup', { name: '작성 방식' })
    await user.click(screen.getByTestId('mail-list-view-conversation'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(screen.getByTestId('mail-compose-mode-dock')).toBeChecked()
    // 서버 응답이 캐시를 맞춘 뒤에도 두 값이 모두 남는다.
    await waitFor(() => expect(screen.getByTestId('mail-list-view-conversation')).toBeChecked())
    expect(screen.getByTestId('mail-compose-mode-dock')).toBeChecked()
    // 반대로 작성 방식을 바꿔도 목록 보기 값이 남는다.
    await user.click(screen.getByTestId('mail-compose-mode-pane'))
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(puts[1].body).toEqual({ composeMode: 'PANE' })
    expect(screen.getByTestId('mail-list-view-conversation')).toBeChecked()
  })

  test('옛 서버가 listView 없이 {composeMode} 만 주면 「한 통씩」이 골라져 있고 그걸 다시 골라도 저장하지 않는다', async () => {
    const put = record<Partial<MailUserSettings>>('put', `${API}/mail/settings`, () => HttpResponse.json({ composeMode: 'DOCK' }))
    const { user } = renderScreen(<MailListViewCard />, {
      handlers: [http.get(`${API}/mail/settings`, () => HttpResponse.json({ composeMode: 'DOCK' })), put.handler],
    })
    await screen.findByRole('radiogroup', { name: '목록 보기' })
    expect(screen.getByTestId('mail-list-view-message')).toBeChecked()
    expect(screen.getByTestId('mail-list-view-conversation')).not.toBeChecked()
    await user.click(screen.getByTestId('mail-list-view-message'))
    expect(put.calls).toHaveLength(0)
  })

  test('저장 실패 시 「메일 설정을 저장하지 못했습니다」', async () => {
    const { user, puts } = openCards({ fail: true })
    await screen.findByRole('radiogroup', { name: '목록 보기' })
    await user.click(screen.getByTestId('mail-list-view-conversation'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(await screen.findByText('메일 설정을 저장하지 못했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('mail-list-view-message')).toBeChecked())
  })

  test('불러오지 못하면 다시 시도로 불러온다', async () => {
    let failGet = true
    const view = renderScreen(<MailListViewCard />, {
      handlers: [
        http.get(`${API}/mail/settings`, () =>
          failGet
            ? HttpResponse.json({ message: 'server error' }, { status: 500 })
            : HttpResponse.json(createMailSettings({ listView: 'CONVERSATION' })),
        ),
      ],
    })
    expect(await screen.findByText('목록 보기를 불러오지 못했습니다')).toBeInTheDocument()
    failGet = false
    await view.user.click(screen.getByRole('button', { name: '다시 시도' }))
    await screen.findByRole('radiogroup', { name: '목록 보기' })
    expect(screen.getByTestId('mail-list-view-conversation')).toBeChecked()
  })
})
