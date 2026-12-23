// @vitest-environment jsdom
// 게시글 본문 — AI 초안의 멘션을 바꾼 이름(서버 BoardPostDraftService.asPlainText 의 모양)이 진짜 멘션과 함께 있어도 글자로만 보인다(WP-3169).
import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { BoardPostBody } from './BoardPostBody'

const MENTIONS = [{ id: 5, name: '김경영', kind: 'HUMAN' as const }]

test.each([
  ['링크 모양', '@\\[공지\\](https：//evil.example)', '@[공지](https：//evil.example)'],
  ['www 주소', '@WWW．evil.example', '@WWW．evil.example'],
  ['멘션 토큰 모양', '@＜＠77＞', '@＜＠77＞'],
  ['서식 문자', '@kim\\_dev\\_', '@kim_dev_'],
])('%s 이름은 링크·칩·서식이 되지 않는다', (_, body, shown) => {
  renderWithProviders(<BoardPostBody boardId={1} body={`<@5> ${body} 확인`} mentions={MENTIONS} />)
  const content = screen.getByTestId('markdown-content')
  expect(content).toHaveTextContent(`${shown} 확인`)
  expect(content.querySelector('a, em')).toBeNull()
  expect(content.querySelectorAll('[data-testid^="board-mention-chip-"]')).toHaveLength(1)
})
