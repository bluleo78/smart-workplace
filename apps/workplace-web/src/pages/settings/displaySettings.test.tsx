// 설정 › 화면 「본문 글자 크기」 카드 화면 테스트(WP-2269) — 처음 값(보통), 고르면 바로 PUT, 같은 값은 저장 안 함,
// 저장 실패 시 이전 값으로 돌아옴과 오류 토스트, 사이드바 「화면」 링크를 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { displayPreferenceKeys } from '@/hooks/queries/useDisplayPreferences'
import { record } from '@/test/kits/mail/testkit-b4'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'
import type { DisplayPreferences } from '@/types/displayPreferences'

import DisplaySettingsPage from './DisplaySettingsPage'

const API = '/api/v1'

type Opts = {
  saved?: DisplayPreferences
  reply?: (body: DisplayPreferences) => Response | Promise<Response>
  /** 첫 조회 뒤 다시 받을 때 서버가 돌려줄 값 — 실패 뒤 서버 값이 이기는지 보려고(기본은 saved 그대로). */
  refetched?: DisplayPreferences
  /** 첫 조회 뒤 다시 받기가 500 으로 실패하는지 — 저장·재조회 모두 실패해도 이전 값으로 돌아오는지 보려고. */
  refetchFails?: boolean
}

/** 화면 설정 페이지를 띄운다 — PUT 요청 몸체는 puts 에 쌓인다. */
function openPage({ saved = { bodyFontSize: 'MEDIUM' }, reply, refetched, refetchFails }: Opts = {}) {
  let gets = 0
  // 서버가 저장한 값 — 성공한 PUT 만 바꾼다(저장 뒤 다시 받기가 이 값을 돌려준다).
  let stored = saved
  const put = record<DisplayPreferences>('put', `${API}/users/me/display-preferences`, async ({ body }) => {
    const res = await (reply ? reply(body) : HttpResponse.json(body))
    if (res.ok) stored = body
    return res
  })
  const view = renderScreen(<DisplaySettingsPage />, {
    path: '/settings/display',
    handlers: [
      http.get(`${API}/users/me/display-preferences`, () => {
        gets += 1
        const isRefetch = gets > 1
        // 첫 조회 뒤의 다시 받기만 실패시키거나 다른 값을 돌려준다.
        if (isRefetch && refetchFails) return HttpResponse.json({ message: 'x' }, { status: 500 })
        return HttpResponse.json(isRefetch && refetched ? refetched : stored)
      }),
      put.handler,
    ],
  })
  // gets: 지금까지 GET 횟수(다시 받기가 끝났는지 기다리는 데 쓴다)
  return { ...view, puts: put.calls, gets: () => gets }
}

const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(`^${name}`) })

describe('본문 글자 크기 카드', () => {
  test('처음에는 보통이 골라져 있고 네 단계와 설명이 보인다', async () => {
    openPage()
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    expect(radio('보통')).toBeChecked()
    for (const n of ['작게', '크게', '아주 크게']) expect(radio(n)).not.toBeChecked()
    expect(screen.getByText('메일·대화·노트·이슈 본문 글자만 바뀝니다. 메뉴와 패널은 그대로입니다.')).toBeInTheDocument()
    expect(screen.getByTestId('body-font-preview')).toBeInTheDocument()
  })

  test('크게를 고르면 PUT LARGE 한 번, 라디오가 크게로 바뀐다', async () => {
    const { user, puts } = openPage()
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0].body).toEqual({ bodyFontSize: 'LARGE' })
    expect(radio('크게')).toBeChecked()
    expect(radio('보통')).not.toBeChecked()
  })

  test('같은 값을 다시 누르면 PUT 을 보내지 않는다', async () => {
    const { user, puts } = openPage()
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('보통'))
    await delay(50)
    expect(puts).toHaveLength(0)
  })

  test('연속으로 고르다 뒤 저장이 실패하면 다시 받은 서버 값(크게)으로 남는다', async () => {
    const { user, puts, queryClient } = openPage({
      refetched: { bodyFontSize: 'LARGE' },
      reply: (body) =>
        body.bodyFontSize === 'XLARGE' ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(body),
    })
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await user.click(radio('아주 크게'))
    await waitFor(() => expect(puts).toHaveLength(2))
    await waitFor(() =>
      expect(queryClient.getQueryData(displayPreferenceKeys.me(testAuthValue.user?.id))).toEqual({ bodyFontSize: 'LARGE' }),
    )
  })

  test('연속으로 고르다 앞 저장이 실패해도 뒤 저장이 끝나기 전까지 뒤에 고른 값(아주 크게)이 남는다', async () => {
    // 리뷰 후속(WP-2269): 앞 저장의 실패 되돌림이 뒤 저장의 낙관 값을 덮어 라디오·본문이 튀지 않아야 한다.
    const { user, puts } = openPage({
      reply: async (body) => {
        if (body.bodyFontSize === 'LARGE') {
          await delay(30)
          return HttpResponse.json({ message: 'x' }, { status: 500 })
        }
        await delay(300)
        return HttpResponse.json(body)
      },
    })
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await user.click(radio('아주 크게'))
    // 앞 저장(크게)이 실패해 뒤 저장(아주 크게)이 보내진 그 순간에도 뒤에 고른 값이 그대로여야 한다.
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(radio('아주 크게')).toBeChecked()
    expect(radio('보통')).not.toBeChecked()
    // 뒤 저장이 성공했으니 앞 실패 토스트는 띄우지 않는다(결과는 마지막 저장이 정한다).
    await waitFor(() => expect(radio('아주 크게')).toBeChecked())
    await delay(350)
    expect(screen.queryByText('글자 크기를 저장하지 못했어요')).not.toBeInTheDocument()
  })

  test('연속 저장이 모두 실패하고 다시 받기도 실패하면 저장된 적 있는 값(보통)으로 돌아온다', async () => {
    // 리뷰 후속(WP-2269): 뒤 저장의 고르기 전 값은 앞 저장의 낙관 값(크게)이라 그것으로 되돌리면 저장 안 된 값이 남는다.
    const { user, puts, gets, queryClient } = openPage({
      refetchFails: true,
      reply: async () => {
        await delay(30)
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      },
    })
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await user.click(radio('아주 크게'))
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(await screen.findByText('글자 크기를 저장하지 못했어요')).toBeInTheDocument()
    await waitFor(() => expect(gets()).toBe(2))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(radio('보통')).toBeChecked()
    expect(radio('크게')).not.toBeChecked()
    expect(radio('아주 크게')).not.toBeChecked()
  })

  test('저장에 실패하면 다시 받은 서버 값(보통)으로 돌아오고 오류 토스트', async () => {
    const { user, puts } = openPage({
      refetched: { bodyFontSize: 'MEDIUM' },
      reply: async () => {
        await delay(30)
        return HttpResponse.json({ status: 500 }, { status: 500 })
      },
    })
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(await screen.findByText('글자 크기를 저장하지 못했어요')).toBeInTheDocument()
    await waitFor(() => expect(radio('보통')).toBeChecked())
    expect(radio('크게')).not.toBeChecked()
  })

  test('저장과 다시 받기가 모두 실패하면 고르기 전 값(보통)으로 돌아오고 오류 토스트', async () => {
    const { user, puts, gets, queryClient } = openPage({
      refetchFails: true,
      reply: async () => {
        await delay(30)
        return HttpResponse.json({ status: 500 }, { status: 500 })
      },
    })
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(await screen.findByText('글자 크기를 저장하지 못했어요')).toBeInTheDocument()
    // onSettled 가 띄운 다시 받기(GET 2번째, 500)가 끝나 쿼리 실패가 반영될 때까지 기다린다.
    await waitFor(() => expect(gets()).toBe(2))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    // 캐시에 값이 남아 있으니 오류 화면이 아니라 고르기 전 값(보통)이 그대로 보여야 한다.
    expect(screen.queryByText('글자 크기를 불러오지 못했어요')).not.toBeInTheDocument()
    expect(radio('보통')).toBeChecked()
    expect(radio('크게')).not.toBeChecked()
  })

  test('불러오지 못하면 다시 시도가 보인다', async () => {
    renderScreen(<DisplaySettingsPage />, {
      handlers: [http.get(`${API}/users/me/display-preferences`, () => HttpResponse.json({ message: 'x' }, { status: 500 }))],
    })
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
  })
})

describe('설정 사이드바', () => {
  test('「화면」 링크로 화면 설정에 간다', async () => {
    const { user, location } = renderPage('/settings/profile', {
      handlers: [http.get('/api/v1/users/me/display-preferences', () => HttpResponse.json({ bodyFontSize: 'MEDIUM' }))],
    })
    const nav = await screen.findByTestId('settings-sidebar', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(within(nav).getByRole('link', { name: '화면' }))
    expect(await screen.findByTestId('display-settings-page', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe('/settings/display')
  })
})
