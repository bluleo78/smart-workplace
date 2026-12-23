// 평문 링크(LinkedText)의 앱 링크 칩(WP-3174) — appLinkChips 를 켠 곳만 주소를 제목 칩으로 보인다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { appLinksApi } from '@/api/appLinks'
import { LinkedText } from '@/components/LinkedText'
import { CALENDAR_LINK_RULES } from '@/lib/textLinks'
import { renderWithProviders } from '@/test/renderWithProviders'

const ISSUE_URL = `${window.location.origin}/projects/DEMO/issues/1`

afterEach(() => vi.restoreAllMocks())

/** 카드 조회를 흉내 내고 그린 글의 뿌리를 돌려준다. */
function show(text: string, appLinkChips?: boolean) {
  const spy = vi.spyOn(appLinksApi, 'card').mockResolvedValue({ kind: 'ISSUE', title: '칩 제목', issueKey: 'DEMO-1' })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  renderWithProviders(
    <QueryClientProvider client={client}>
      <p data-testid="body">
        <LinkedText text={text} rules={CALENDAR_LINK_RULES} appLinkChips={appLinkChips} />
      </p>
    </QueryClientProvider>,
  )
  return { spy, body: screen.getByTestId('body') }
}

describe('LinkedText appLinkChips', () => {
  it('주소 그대로인 앱 링크는 칩이다', async () => {
    show(ISSUE_URL, true)
    const chip = await screen.findByTestId('app-link-chip')
    expect(chip).toHaveAttribute('href', ISSUE_URL)
    expect(chip).toHaveTextContent('칩 제목')
  })

  it('꺾쇠로 감싼 주소는 꺾쇠 없이 칩이다', async () => {
    const { body } = show(`회의 안건<${ISSUE_URL}>`, true)
    await screen.findByTestId('app-link-chip')
    expect(body).toHaveTextContent(/^회의 안건이슈\s*DEMO-1\s*칩 제목$/)
  })

  it('주소 뒤에 붙은 한글은 남는다', async () => {
    const { body } = show(`${ISSUE_URL}에서 확인`, true)
    const chip = await screen.findByTestId('app-link-chip')
    expect(chip).toHaveAttribute('href', ISSUE_URL)
    expect(body).toHaveTextContent(/칩 제목에서 확인$/)
  })

  it.each([
    [`「${ISSUE_URL}」에서`, ISSUE_URL, /^「.*칩 제목」에서$/],
    [`${ISSUE_URL}?q=한글`, `${ISSUE_URL}?q=한글`, /칩 제목$/],
    [`${ISSUE_URL}#회의(확인)`, `${ISSUE_URL}#회의`, /칩 제목\(확인\)$/],
  ])('%s 는 앱 링크만 칩이고 붙여 쓴 글은 남는다', async (text, href, shown) => {
    const { body } = show(text, true)
    expect(await screen.findByTestId('app-link-chip')).toHaveAttribute('href', href)
    expect(body).toHaveTextContent(shown)
  })

  it('한 줄의 두 주소는 둘 다 칩이고 글자를 잃지 않는다', async () => {
    const { body } = show(`「${ISSUE_URL}」와 ${ISSUE_URL}에서 https://example.org/a에서`, true)
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(2))
    expect(body).toHaveTextContent(/」와 .*칩 제목에서 https:\/\/example\.org\/a에서$/)
  })

  it('띄어 쓰지 않고 이어 붙인 주소도 각각 나눈다', async () => {
    const { body } = show(`https://example.org에서${ISSUE_URL}?q=한글 ${ISSUE_URL}에서「${ISSUE_URL}」에서`, true)
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(3))
    expect(screen.getAllByTestId('app-link-chip')[0]).toHaveAttribute('href', `${ISSUE_URL}?q=한글`)
    expect(body).toHaveTextContent(/^https:\/\/example\.org에서.*칩 제목에서「.*칩 제목」에서$/)
  })

  it('켜지 않으면 원래 링크이고 카드를 묻지 않는다', () => {
    const { spy, body } = show(`${ISSUE_URL}에서 확인`)
    expect(screen.getByRole('link')).toHaveTextContent(ISSUE_URL)
    expect(screen.queryByTestId('app-link-chip')).toBeNull()
    expect(body).toHaveTextContent(`${ISSUE_URL}에서 확인`)
    expect(spy).not.toHaveBeenCalled()
  })

  it('본문 하나의 칩은 서로 다른 대상 50개까지이고, 넘는 링크는 카드를 묻지 않는 원래 링크다', async () => {
    const url = (n: number) => `${window.location.origin}/projects/DEMO/issues/${n}`
    // 51개의 서로 다른 대상 뒤에 첫 대상을 한 번 더 적는다 — 이미 고른 대상은 상한 뒤에 나와도 칩이다.
    const text = [...Array.from({ length: 51 }, (_, i) => url(i + 1)), url(1)].join('\n')
    const { spy } = show(text, true)
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(51))
    expect(spy).toHaveBeenCalledTimes(50)
    expect(screen.getByRole('link', { name: url(51) })).not.toHaveAttribute('data-testid', 'app-link-chip')
  })
})
