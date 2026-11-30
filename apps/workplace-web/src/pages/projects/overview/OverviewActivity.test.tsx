// 프로젝트 개요 「최근 활동」 — 행위자 없는 시스템 이력(워크플로우 일정, WP-2185)을 「시스템」 주체로 그리는지 본다.
// 서버가 시스템 주체를 id null·kind SYSTEM 으로 싣는다 — 화면이 깨지지 않고 이름을 그대로 보이며 AI 색을 입히지 않는다.
import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { ProjectActivityGroup } from '@/types/projectOverview'

import { OverviewActivity } from './OverviewActivity'

test('시스템 주체 묶음은 「시스템 · 이슈 키 …」로 보이고 이슈 링크로 간다', () => {
  const activity: ProjectActivityGroup[] = [
    {
      actor: { id: null, name: '시스템', kind: 'SYSTEM', active: true },
      eventType: 'CREATED',
      count: 1,
      latestAt: '2026-11-30T00:00:00Z',
      issue: { issueKey: 'WP-12', number: 12, title: '주간 점검 #1' },
    },
  ]
  renderScreen(<OverviewActivity projectKey="WP" activity={activity} />)
  const [row] = within(screen.getByTestId('activity-list')).getAllByRole('listitem')
  expect(row).toHaveTextContent('시스템 ·')
  expect(row).toHaveTextContent('주간 점검 #1')
  expect(within(row).getByRole('link').getAttribute('href')).toBe('/projects/WP/issues/12')
  expect(within(row).getByText('시스템')).not.toHaveClass('text-ai-accent')
})
