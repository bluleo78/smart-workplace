// 통합 검색 결과 한 줄(WP-1358) — 메시지 줄(보낸 사람 · 본문 | # 채널 · 시각)과 기존 줄(meta·시각)이 각자 모양을 지키는지 본다.
import { render, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import type { SearchHit } from './searchProviders'
import { SearchResultRow } from './SearchResultRow'

function row(hit: SearchHit) {
  render(<SearchResultRow hit={hit} q="보고" active={false} id="r" onPick={vi.fn()} onHover={vi.fn()} />)
  return screen.getByTestId(`global-search-hit-${hit.key}`)
}

test('메시지 줄 — 보낸 사람, 강조된 본문, 「# 채널 · 시각」', () => {
  const el = row({
    key: 'chat:message:8',
    app: 'chat',
    title: '주간 보고 완료',
    href: '/chat/channels/1?message=8',
    meta: '# 주간-보고',
    time: '어제',
    sender: '김보고',
    group: '메시지',
  })
  expect(within(el).getByTestId('global-search-hit-sender')).toHaveTextContent('김보고')
  expect(within(el).getByText('보고', { selector: 'mark' })).toBeInTheDocument()
  expect(el).toHaveTextContent('김보고주간 보고 완료# 주간-보고·어제')
})

test('보낸 사람이 없는 줄(AI 대화)은 meta·시각 사이 점 없이 그대로', () => {
  const el = row({ key: 'ai:x', app: 'ai', title: '보고서 정리', href: '/?aiChat=x', meta: '메타', time: '어제' })
  expect(within(el).queryByTestId('global-search-hit-sender')).toBeNull()
  expect(el).toHaveTextContent('보고서 정리메타어제')
  expect(el).not.toHaveTextContent('·')
})

test('둘째 줄 — 라벨이 있으면 「라벨: 글」, 긴 라벨은 라벨만 줄인다(WP-3451)', () => {
  const el = row({
    key: 'board:1',
    app: 'board',
    title: '내규',
    href: '/board/posts/1',
    snippet: '…주간 보고 양식…',
    snippetLabel: '첨부 아주_긴_이름.pdf',
  })
  expect(el).toHaveTextContent('첨부 아주_긴_이름.pdf: …주간 보고 양식…')
  expect(within(el).getByText('첨부 아주_긴_이름.pdf')).toHaveClass('truncate', 'max-w-[40%]')
})

test('둘째 줄 — 잘린 글(이름만 맞은 첨부의 긴 파일 이름)은 title 로 볼 수 있다(WP-3451)', () => {
  const el = row({
    key: 'board:2',
    app: 'board',
    title: '내규',
    href: '/board/posts/2',
    snippet: '아주_긴_이름_주간_보고.pdf',
    snippetLabel: '첨부',
  })
  expect(within(el).getByTitle('아주_긴_이름_주간_보고.pdf')).toHaveTextContent('아주_긴_이름_주간_보고.pdf')
})
