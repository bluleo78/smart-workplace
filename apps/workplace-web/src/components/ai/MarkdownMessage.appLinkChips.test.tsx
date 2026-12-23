// 마크다운 본문의 앱 링크 칩 상한(WP-3174) — 링크가 아주 많은 본문이 카드 요청을 쏟아내지 않는다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { appLinksApi } from '@/api/appLinks'
import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { renderWithProviders } from '@/test/renderWithProviders'

const url = (n: number) => `${window.location.origin}/projects/DEMO/issues/${n}`
/** from 번부터 to 번까지의 주소를 한 줄씩 다른 문단으로. */
const urls = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => url(from + i)).join('\n\n')
const renderImage = ({ src, alt }: { src?: string; alt?: string }) => <img src={src} alt={alt} />

afterEach(() => vi.restoreAllMocks())

/** 카드 조회를 흉내 내고 본문을 그린다. rerender 는 같은 자리에 새 본문을 넣는다. */
function show(body: string) {
  const spy = vi.spyOn(appLinksApi, 'card').mockResolvedValue({ kind: 'ISSUE', title: '칩 제목', issueKey: 'DEMO-1' })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (text: string) => (
    <QueryClientProvider client={client}>
      <MarkdownMessage appLinkChips renderImage={renderImage}>
        {text}
      </MarkdownMessage>
    </QueryClientProvider>
  )
  const view = renderWithProviders(ui(body))
  return { spy, rerender: (text: string) => view.rerender(ui(text)) }
}

describe('MarkdownMessage appLinkChips 상한', () => {
  it('서로 다른 대상 50개까지만 칩이고, 넘는 링크는 카드를 묻지 않는 원래 링크다', async () => {
    // 라벨 링크·코드 속 주소는 자리를 차지하지 않는다. 이미 고른 대상은 상한 뒤에 다시 나와도 칩이다.
    const { spy } = show([`[라벨](${url(100)})`, `\`${url(101)}\``, urls(1, 51), url(1)].join('\n\n'))
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(51))
    expect(spy).toHaveBeenCalledTimes(50)
    expect(screen.getByRole('link', { name: url(51) })).not.toHaveAttribute('data-testid', 'app-link-chip')
    expect(spy.mock.calls.map(([link]) => link.to)).not.toContain('/projects/DEMO/issues/51')
  })

  it('본문이 상한을 넘게 바뀌어도 본문 이미지는 다시 마운트되지 않는다', async () => {
    const image = '![그림](https://example.org/a.png)'
    const { rerender } = show(`${image}\n\n${urls(1, 2)}`)
    const before = screen.getByRole('img', { name: '그림' })
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(2))
    rerender(`${image}\n\n${urls(1, 51)}`)
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(50))
    expect(screen.getByRole('img', { name: '그림' })).toBe(before)
  })
})

// 맨 URL 바로 뒤에 붙여 쓴 조사는 자동 링크가 삼킨다 — 주소만 칩이고 조사는 글자로 남아야 한다.
describe('MarkdownMessage appLinkChips 주소 뒤 조사', () => {
  const content = () => screen.getByTestId('markdown-content')

  it.each(['#comment-5', ''])('주소(조각 「%s」) 뒤 조사는 칩 뒤 글자로 남는다', async (fragment) => {
    show(`${url(1)}${fragment}에서 확인`)
    const chip = await screen.findByTestId('app-link-chip')
    expect(chip).toHaveAttribute('href', `${url(1)}${fragment}`)
    expect(chip.nextSibling?.textContent).toBe('에서')
    expect(chip.parentElement?.textContent).toMatch(/칩 제목에서 확인$/)
  })

  it('카드를 받지 못한 원래 링크도 조사를 뺀 주소이고, 조사가 붙은 주소는 같은 대상으로 센다', async () => {
    const { spy } = show(`${url(1)}에서 확인\n\n${url(1)}`)
    spy.mockRejectedValue(new Error('x'))
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    const links = screen.getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual([url(1), url(1)])
    expect(links[0]).toHaveTextContent(url(1))
    expect(links[0].textContent).toBe(url(1))
    expect(content()).toHaveTextContent(`${url(1)}에서 확인`)
  })

  it('상한을 넘은 주소도 조사를 뺀 원래 링크이고 글자를 잃지 않는다', async () => {
    const { spy } = show(`${urls(1, 50)}\n\n${url(51)}에서 확인`)
    await waitFor(() => expect(screen.getAllByTestId('app-link-chip')).toHaveLength(50))
    expect(spy).toHaveBeenCalledTimes(50)
    const over = screen.getByRole('link', { name: url(51) })
    expect(over).toHaveAttribute('href', url(51))
    expect(over.parentElement?.textContent).toBe(`${url(51)}에서 확인`)
  })

  it('외부 주소의 한글 경로는 나누지 않는다', () => {
    show('https://external.example.org/wiki/한글')
    expect(screen.getByRole('link')).toHaveTextContent('https://external.example.org/wiki/한글')
  })
})
