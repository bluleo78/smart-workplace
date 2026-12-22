// 설정 › AI 비서 › 웹 검색 카드(WebSearchPreferenceCard) — 화면 컴포넌트 테스트(WP-3175).
// 개인 스위치는 기본 꺼짐이고 켜면 webSearchEnabled 만 보낸다(부분 저장). 관리자가 허용하지 않으면 켜 둔 값이 있어도 꺼진 채 잠기고 사유가 보인다.
import { screen, waitFor } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { aiPreferencesApi } from './memoryTestkit-b7'
import { SuggestionPreferenceCard } from './SuggestionPreferenceCard'
import { WebSearchPreferenceCard } from './WebSearchPreferenceCard'

function open(prefs: ReturnType<typeof aiPreferencesApi>, withSuggestions = false) {
  return renderScreen(
    <>
      <WebSearchPreferenceCard />
      {withSuggestions && <SuggestionPreferenceCard />}
    </>,
    { path: '/settings/assistant', handlers: prefs.handlers },
  )
}

describe('웹 검색 카드 (WP-3175)', () => {
  test('웹 검색 사용 스위치는 기본 꺼짐이고 켜면 webSearchEnabled:true 만 보낸다', async () => {
    const prefs = aiPreferencesApi(true)
    const { user } = open(prefs)
    const card = screen.getByTestId('ai-web-search-card')
    expect(card).toHaveTextContent('웹 검색')
    expect(card).toHaveTextContent('켜면 AI 비서가 업무 자료로 답할 수 없는 바깥 정보를 웹에서 찾습니다. 검색어는 바깥 검색 서비스로 보내집니다.')
    const toggle = screen.getByRole('switch', { name: '웹 검색 사용' })
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await user.click(toggle)
    await waitFor(() => expect(prefs.puts).toEqual([{ webSearchEnabled: true }]))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  })

  test('관리자가 허용하지 않으면 스위치가 꺼진 채 눌리지 않고 「관리자가 허용하지 않음」이 보인다', async () => {
    // 구성원이 켜 둔 값(true)이 응답에 있어도 허용이 막혀 있으면 꺼짐으로 보인다.
    const prefs = aiPreferencesApi(true, { webSearchEnabled: true, webSearchAllowed: false })
    const { user } = open(prefs)
    expect(await screen.findByText('관리자가 허용하지 않음')).toBeInTheDocument()
    const toggle = screen.getByRole('switch', { name: '웹 검색 사용' })
    await waitFor(() => expect(toggle).toHaveAttribute('aria-disabled', 'true'))
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await user.click(toggle)
    expect(prefs.puts).toEqual([])
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  test('허용된 상태에서는 「관리자가 허용하지 않음」이 보이지 않는다', async () => {
    const prefs = aiPreferencesApi(true)
    open(prefs)
    await waitFor(() => expect(screen.getByRole('switch', { name: '웹 검색 사용' })).toBeEnabled())
    expect(screen.queryByText('관리자가 허용하지 않음')).not.toBeInTheDocument()
  })

  test('추천 질문을 바꿔도 웹 검색 값을 보내지 않고, 웹 검색을 바꿔도 추천 값을 보내지 않는다(부분 저장)', async () => {
    const prefs = aiPreferencesApi(true, { webSearchEnabled: true })
    const { user } = open(prefs, true)
    const web = screen.getByRole('switch', { name: '웹 검색 사용' })
    await waitFor(() => expect(web).toHaveAttribute('aria-checked', 'true'))
    await user.click(screen.getByTestId('ai-suggestions-toggle'))
    await waitFor(() => expect(prefs.puts).toEqual([{ suggestionsEnabled: false }]))
    expect(web).toHaveAttribute('aria-checked', 'true')
    await user.click(web)
    await waitFor(() => expect(prefs.puts).toEqual([{ suggestionsEnabled: false }, { webSearchEnabled: false }]))
  })

  test('저장이 거절되면 서버 사유를 토스트로 보이고 스위치는 그대로다', async () => {
    const prefs = aiPreferencesApi(true, { failPut: { status: 409, message: '관리자가 허용하지 않음' } })
    const { user } = open(prefs)
    const toggle = screen.getByRole('switch', { name: '웹 검색 사용' })
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    expect(await screen.findByText('관리자가 허용하지 않음')).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })
})
