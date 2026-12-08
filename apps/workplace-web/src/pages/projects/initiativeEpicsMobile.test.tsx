// 이니셔티브 담긴 에픽 행 — 모바일은 기간이 「MM-DD ~ MM-DD」 짧은 형식(WP-2511). 뷰포트는 파일 하나에 하나라 데스크톱과 나눴다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect,test } from 'vitest'

import { InitiativeEpicsSection } from '@/pages/projects/components/InitiativeEpicsSection'
import { epicRow } from '@/test/kits/projects/initiative'
import { openIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { makeEpicType } from '../../../e2e/factories/issueType.factory'


mockViewport()

test('행 기간이 짧은 형식으로 보인다 (모바일)', async () => {
  renderScreen(<InitiativeEpicsSection projectKey="PLN" issueNumber={1} disabled={false} />, {
    path: '/projects/PLN/issues/1',
    handlers: [
      http.get('/api/v1/projects/PLN/issues/1/initiative-summary', () =>
        HttpResponse.json({
          epicCount: 1, hiddenEpicCount: 0, childTotal: 5, childDone: 2, openCount: 0, startDate: '2026-11-03', dueDate: '2027-01-29',
          epics: [epicRow({ key: 'CLA-2805', number: 2805, childTotal: 5, childDone: 2, openCount: 3, startDate: '2026-11-03', dueDate: '2027-01-29' })],
        }),
      ),
    ],
  })
  expect(await screen.findByTestId('initiative-epic-period-CLA-2805')).toHaveTextContent('11-03 ~ 01-29')
  expect(screen.getByTestId('initiative-epic-open-CLA-2805')).toHaveTextContent('미완료 3')
})

// 모바일 에픽 상세는 칩 줄에 에픽 칩이 없어(에픽은 에픽 아래에 놓이지 않는다) 「상위 이니셔티브」를 「＋ 속성」 시트에서 고른다.
test('에픽 상세의 「＋ 속성」 시트에 「상위 이니셔티브」 칸이 있다 (모바일)', async () => {
  const { user } = await openIssueDetailScreen({
    key: 'SYN',
    detail: createIssueDetail({ summary: createIssue({ projectKey: 'SYN', number: 3, type: makeEpicType() }) }),
  })
  await user.click(await screen.findByTestId('mobile-prop-more', {}, { timeout: SCREEN_LOAD_TIMEOUT }))
  const sheet = await screen.findByTestId('issue-more-props-sheet')
  expect(within(sheet).getByTestId('issue-parent-slot')).toHaveTextContent('상위 이니셔티브')
})
