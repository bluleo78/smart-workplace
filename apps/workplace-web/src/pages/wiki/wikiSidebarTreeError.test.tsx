// 노트 사이드바 페이지 트리 조회 실패 안내(WP-3079) — 트리 첫 조회가 실패하면 빈 트리 대신 실패 안내 + 다시 시도를 보인다.
// 데이터가 남은 재조회 실패는 failedWithoutData 단위 테스트가 지킨다 — 여기서 다시 쓰지 않는다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'

import { wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiSidebarRoutes } from './testkit-b3'

const SPACE = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })

const spacesOk = () => http.get('/api/v1/wiki/spaces', () => HttpResponse.json([SPACE]))
const serverError = () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })

test('트리 조회가 500 이면 실패 안내와 다시 시도를 보이고, 다시 시도가 성공하면 트리를 그린다', async () => {
  const { user } = renderScreen(<WikiSidebarRoutes />, {
    path: '/wiki/spaces/1',
    handlers: [spacesOk(), http.get('/api/v1/wiki/spaces/:id/pages', serverError)],
  })
  const error = await screen.findByTestId('wiki-sidebar-tree-error')
  expect(error).toHaveTextContent('페이지 목록을 불러오지 못했습니다')
  const retry = screen.getByRole('button', { name: '다시 시도' })
  // 성공 응답으로 바꾼 뒤 다시 시도 — 안내가 사라지고 트리가 그려진다.
  server.use(http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([wikiPageSummary({ id: 7, title: '첫 노트', position: 0 })])))
  await user.click(retry)
  expect(await screen.findByText('첫 노트')).toBeInTheDocument()
  expect(screen.queryByTestId('wiki-sidebar-tree-error')).not.toBeInTheDocument()
  // 다시 시도로 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 새로 그린 사이드바 안에 남는다(body 면 사이드바가 품지 않아 실패).
  await waitFor(() =>
    expect(screen.getByRole('complementary', { name: '노트 사이드바' })).toContainElement(document.activeElement as HTMLElement),
  )
})

// 실패 안내를 그리지 않아야 하는 응답들 — 진짜 0개(200 빈 배열), 목록에 없는 공간의 404(공간 없음 처리가 먼저),
// 목록에 있어도 403(공간 목록이 다시 불리는 중·낡아 공간 없음 판정이 아직 거짓일 때 — 4xx 는 「다시 시도」 대상이 아니다).
test.each([
  { name: '트리가 빈 배열', path: '/wiki/spaces/1', reply: () => HttpResponse.json([]) },
  { name: '없는 공간 주소의 트리 404', path: '/wiki/spaces/99', reply: () => HttpResponse.json({ message: '없음' }, { status: 404 }) },
  { name: '목록에 있는 공간의 트리 403', path: '/wiki/spaces/1', reply: () => HttpResponse.json({ message: '권한 없음' }, { status: 403 }) },
])('$name 이면 트리 실패 안내를 그리지 않는다', async ({ path, reply }) => {
  let treeRequested = false
  renderScreen(<WikiSidebarRoutes />, {
    path,
    handlers: [
      spacesOk(),
      http.get('/api/v1/wiki/spaces/:id/pages', () => {
        treeRequested = true
        return reply()
      }),
    ],
  })
  await waitFor(() => expect(treeRequested).toBe(true))
  // 응답이 쿼리 상태에 반영된 뒤(act 로 감싼 대기) 안내가 없음을 본다.
  await settleAbsence()
  expect(screen.queryByTestId('wiki-sidebar-tree-error')).not.toBeInTheDocument()
})

test('공간 목록과 트리가 함께 실패하면 두 안내를 각자 자리에 보인다', async () => {
  renderScreen(<WikiSidebarRoutes />, {
    path: '/wiki/spaces/1',
    handlers: [http.get('/api/v1/wiki/spaces', serverError), http.get('/api/v1/wiki/spaces/:id/pages', serverError)],
  })
  expect(await screen.findByTestId('wiki-sidebar-spaces-error')).toBeInTheDocument()
  expect(await screen.findByTestId('wiki-sidebar-tree-error')).toBeInTheDocument()
})
