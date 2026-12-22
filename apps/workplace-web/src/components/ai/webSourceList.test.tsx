// 홈 AI 비서 답 아래 「웹 출처」 목록(WP-3188) — 복원된 대화 기록(toolCalls.webSources)으로 렌더를 판정한다.
// 웹 도구가 없는 답엔 머리가 없고, 같은 URL 은 한 번만, http(s) 아닌 주소는 그리지 않는다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import ProjectListPage from '@/pages/projects/ProjectListPage'
import { renderAiShell } from '@/test/kits/ai/aiShell'
import type { HomeMessage, ToolStep } from '@/types/home'

const search = (seq: number, query: string, webSources: ToolStep['webSources']): ToolStep => ({
  kind: 'tool', seq, toolName: 'WebSearch', args: { query }, status: 'done', webSources,
})

/** 어시스턴트 답 하나를 가진 대화를 복원해 패널을 연다. */
let seqNo = 0
async function openRestored(toolCalls: ToolStep[] | null) {
  // 대화별 스트림 저장소가 테스트 사이에 남으므로 세션 id 를 매번 달리한다.
  const sid = `s-w${++seqNo}`
  const messages: HomeMessage[] = [
    { id: 1, role: 'USER', content: '질문', widgets: null, toolCalls: null, createdAt: '2026-12-22T00:00:00Z' },
    { id: 2, role: 'ASSISTANT', content: '답입니다.', widgets: null, toolCalls, createdAt: '2026-12-22T00:00:01Z' },
  ]
  const { user } = renderAiShell({
    path: '/projects',
    page: <ProjectListPage />,
    handlers: [
      http.get('/api/v1/home/sessions', () =>
        HttpResponse.json({ items: [{ id: sid, title: '웹 대화', lastMessageAt: '2026-12-22T00:00:00Z', widgetCount: 0 }], nextCursor: null })),
      http.get(`/api/v1/home/sessions/${sid}/messages`, () => HttpResponse.json(messages)),
    ],
  })
  const launcher = await screen.findByTestId('chat-launcher')
  await user.click(launcher)
  await user.click(launcher)
  await screen.findByTestId('ai-fullscreen')
  await user.click((await within(screen.getByTestId('ai-fs-sessions')).findAllByTestId('chat-session-select'))[0])
  return within(screen.getByTestId('chat-panel'))
}

test('웹 검색 단계와 웹 출처 링크가 보이고 링크는 새 탭으로 열린다', async () => {
  const panel = await openRestored([
    search(1, 'Claude 새 소식', [{ title: '새 소식', url: 'https://example.com/a' }, { url: 'https://news.example.org/b' }]),
  ])
  const step = await panel.findByTestId('tool-step-tool')
  expect(step).toHaveTextContent('웹 검색')
  expect(step).toHaveTextContent('Claude 새 소식')
  const list = panel.getByTestId('web-source-list')
  expect(list).toHaveTextContent('웹 출처')
  const links = within(list).getAllByRole('link')
  expect(links).toHaveLength(2)
  expect(links[0]).toHaveAttribute('href', 'https://example.com/a')
  expect(links[0]).toHaveTextContent('새 소식')
  expect(links[1]).toHaveTextContent('news.example.org') // 제목이 없으면 호스트
  for (const a of links) {
    expect(a).toHaveAttribute('target', '_blank')
    expect(a).toHaveAttribute('rel', 'noopener noreferrer')
  }
})

test('웹 도구가 없는 답에는 웹 출처가 없다', async () => {
  const panel = await openRestored([{ kind: 'tool', seq: 1, toolName: 'update_issue', args: { issueKey: 'EX-5' }, status: 'done' }])
  await panel.findByTestId('tool-step-tool')
  expect(panel.queryByTestId('web-source-list')).not.toBeInTheDocument()
  expect(panel.queryByText('웹 출처')).not.toBeInTheDocument()
})

test('같은 URL 이 여러 검색에 나와도 한 번, http(s) 아닌 주소는 그리지 않는다', async () => {
  const panel = await openRestored([
    search(1, '첫 검색', [{ title: 'A', url: 'https://example.com/a' }, { title: '나쁨', url: 'javascript:alert(1)' }]),
    search(2, '둘째 검색', [{ title: 'A 다시', url: 'https://example.com/a' }, { title: '데이터', url: 'data:text/html,x' }]),
  ])
  const list = await panel.findByTestId('web-source-list')
  const links = within(list).getAllByRole('link')
  expect(links).toHaveLength(1)
  expect(links[0]).toHaveAttribute('href', 'https://example.com/a')
})
