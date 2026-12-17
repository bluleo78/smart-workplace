// 설정 › 화면 「본문 글자 크기」 카드 화면 테스트(WP-2269) — 처음 값(보통), 고르면 바로 PUT, 같은 값은 저장 안 함,
// 저장 실패 시 이전 값으로 돌아옴과 오류 토스트, 사이드바 「화면」 링크를 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { describe, expect, onTestFinished, test } from 'vitest'

import { displayPreferenceKeys } from '@/hooks/queries/useDisplayPreferences'
import { record } from '@/test/kits/mail/testkit-b4'
import { gate } from '@/test/loadErrorRetry'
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

/**
 * 저장 응답을 문(gate)으로 쥐는 도우미(WP-2530) — 크게(LARGE)·아주 크게(XLARGE) 저장의 응답 문을 만들고,
 * 중간 단언이 실패해도 쥔 응답이 남지 않게 시험이 끝날 때 두 문을 모두 연다(다시 열어도 해가 없다).
 * 시험 안에서 불러야 한다(onTestFinished). 응답은 body 의 값으로 어느 문을 기다릴지 고른다.
 */
function holdSaves() {
  const largeGate = gate()
  const xlargeGate = gate()
  onTestFinished(() => {
    largeGate.release()
    xlargeGate.release()
  })
  return { largeGate, xlargeGate, gateOf: (body: DisplayPreferences) => (body.bodyFontSize === 'LARGE' ? largeGate : xlargeGate) }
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
    // WP-2530: 「두 번째 클릭이 첫 PUT 실패(30ms) 전에 온다」는 실시간 데드라인에 기대면 부하 속에서 흔들린다
    // (늦으면 isMutating 이 1 이라 토스트가 뜬다). 서버 응답을 문(gate)으로 쥐어 순서를 결정적으로 만든다.
    const { largeGate, xlargeGate, gateOf } = holdSaves()
    const { user, puts, queryClient } = openPage({
      reply: async (body) => {
        await gateOf(body).promise
        return body.bodyFontSize === 'LARGE' ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(body)
      },
    })
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await user.click(radio('아주 크게'))
    // 뒤 저장(아주 크게)이 같은 scope 에 줄 서 있는 상태에서 앞 저장(크게)만 실패시킨다.
    await waitFor(() => expect(puts).toHaveLength(1))
    largeGate.release()
    // scope 가 저장을 차례로 보내므로, 두 번째 PUT 이 왔다면 앞 저장의 실패 처리(onError)는 이미 끝났다.
    await waitFor(() => expect(puts).toHaveLength(2))
    // 앞 저장이 실패한 뒤에도 뒤에 고른 값이 그대로여야 하고, 뒤 저장이 남아 있으니 토스트도 없다.
    expect(radio('아주 크게')).toBeChecked()
    expect(radio('보통')).not.toBeChecked()
    expect(screen.queryByText('글자 크기를 저장하지 못했어요')).not.toBeInTheDocument()
    // 뒤 저장이 성공하면 끝난다 — 결과는 마지막 저장이 정한다.
    xlargeGate.release()
    await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(radio('아주 크게')).toBeChecked()
    expect(screen.queryByText('글자 크기를 저장하지 못했어요')).not.toBeInTheDocument()
  })

  test('연속 저장이 모두 실패하고 다시 받기도 실패하면 저장된 적 있는 값(보통)으로 돌아온다', async () => {
    // 리뷰 후속(WP-2269): 뒤 저장의 고르기 전 값은 앞 저장의 낙관 값(크게)이라 그것으로 되돌리면 저장 안 된 값이 남는다.
    // WP-2530: 위 시험과 같은 이유 — 「두 번째 클릭이 첫 PUT 실패(30ms) 전에 온다」에 기대면 부하 속에서 첫 실패가
    // 마지막 저장으로 처리돼 다시 받기(GET)가 3번 일어난다. 응답을 문(gate)으로 쥐어 두 실패의 순서를 시험이 정한다.
    const { largeGate, xlargeGate, gateOf } = holdSaves()
    const { user, puts, gets, queryClient } = openPage({
      refetchFails: true,
      reply: async (body) => {
        await gateOf(body).promise
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      },
    })
    await screen.findByRole('radiogroup', { name: '본문 글자 크기' })
    await user.click(radio('크게'))
    await user.click(radio('아주 크게'))
    // 뒤 저장이 줄 서 있는 상태에서 앞 저장만 실패시킨다 — 마지막 저장이 아니니 토스트·다시 받기가 없다.
    await waitFor(() => expect(puts).toHaveLength(1))
    largeGate.release()
    // scope 가 저장을 차례로 보내므로 두 번째 PUT 이 왔다면 앞 저장의 실패 처리는 이미 끝났다.
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(screen.queryByText('글자 크기를 저장하지 못했어요')).not.toBeInTheDocument()
    expect(gets()).toBe(1)
    // 뒤(마지막) 저장이 실패해야 토스트가 뜨고 다시 받기가 한 번 일어난다.
    xlargeGate.release()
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
    expect(screen.queryByText('글자 크기를 불러오지 못했습니다')).not.toBeInTheDocument()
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
