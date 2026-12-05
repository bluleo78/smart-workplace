// 이슈 목록의 「모든 프로젝트」 범위(scope.kind='all', WP-2316) — /me/issues 로 읽고 프로젝트로 묶는다.
// 프로젝트 묶음 머리(이름·키·서버 총계)·이름을 모르는 키는 키만·행 링크가 이슈의 프로젝트 키·일괄 선택 없음·요청 파라미터를 지킨다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { parseFilters } from '../../lib/issueFilters'
import { IssueListView } from './components/IssueListView'

const NAMES = new Map([
  ['CLA', '고객 지원'],
  ['IMS', '재고 관리'],
])

function renderAll(projectKeys: string[] = ['CLA', 'IMS']) {
  const searches: URLSearchParams[] = []
  const counts: URLSearchParams[] = []
  renderScreen(
    <IssueListView
      projectKey=""
      scope={{ kind: 'all', projectKeys, projectNames: NAMES }}
      filters={parseFilters(new URLSearchParams(''))}
      groupBy="project"
    />,
    {
      path: '/issues',
      handlers: [
        http.get('/api/v1/me/issues/group-counts', ({ request }) => {
          counts.push(new URL(request.url).searchParams)
          return HttpResponse.json({ groupBy: 'project', groups: [{ key: 'CLA', count: 5 }, { key: 'IMS', count: 1 }, { key: 'WEB', count: 2 }] })
        }),
        http.get('/api/v1/me/issues', ({ request }) => {
          searches.push(new URL(request.url).searchParams)
          return HttpResponse.json(
            createIssueSearchResponse([
              createIssue({ id: 1, projectKey: 'CLA', number: 1, title: '지원 이슈' }),
              createIssue({ id: 2, projectKey: 'IMS', number: 2, title: '재고 이슈' }),
              createIssue({ id: 3, projectKey: 'WEB', number: 3, title: '이름 모르는 프로젝트 이슈' }),
            ]),
          )
        }),
      ],
    },
  )
  return { searches, counts }
}

describe('IssueListView scope=all', () => {
  test('프로젝트 묶음 머리에 이름·키와 서버 총계가 보이고 이름을 모르는 키는 키만 보인다', async () => {
    renderAll()
    const cla = await screen.findByTestId('list-group-toggle-CLA')
    expect(cla).toHaveTextContent('고객 지원 CLA')
    expect(screen.getByTestId('list-group-count-CLA')).toHaveTextContent('5')
    expect(screen.getByTestId('list-group-toggle-IMS')).toHaveTextContent('재고 관리 IMS')
    expect(screen.getByTestId('list-group-count-IMS')).toHaveTextContent('1')
    const web = screen.getByTestId('list-group-toggle-WEB')
    expect(web.textContent?.replace(/\d+$/, '').trim()).toBe('WEB')
  })

  test('행 링크·키 글자가 이슈의 프로젝트 키를 쓰고 일괄 선택 체크박스는 없다', async () => {
    renderAll()
    const row = await screen.findByTestId('issue-row-2')
    expect(within(row).getByTestId('issue-row-2-key')).toHaveTextContent('IMS-2')
    expect(screen.queryByTestId('select-issue-2')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-select-all')).not.toBeInTheDocument()
    const link = within(row).getByRole('link', { name: /재고 이슈/ })
    expect(link).toHaveAttribute('href', '/projects/IMS/issues/2')
  })

  test('요청에 project CSV 가 실리고 총계는 groupBy=project 로 부른다', async () => {
    const { searches, counts } = renderAll(['CLA', 'IMS'])
    await screen.findByTestId('issue-row-1')
    expect(searches.at(-1)?.get('project')).toBe('CLA,IMS')
    expect(counts.at(-1)?.get('groupBy')).toBe('project')
    expect(counts.at(-1)?.get('project')).toBe('CLA,IMS')
  })
})
