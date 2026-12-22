// 하위 태스크 행 AI 배지(WP-374) — 모바일 폭(375~390px) 화면 테스트(WP-980, WP-1002).
// 줄 앞은 상태 아이콘이고 AI 가 일하는 하위만 AI 배지가 붙는 판정이 모바일 행에서도 같은지 본다 — e2e/pages/projects/subtasks.spec.ts 의
// 모바일 375px 변형에서 옮겼다. 뷰포트는 파일 하나에 하나라 데스크톱(subtasks.test.tsx)과 나눈다.
// 배지는 하위 목록 섹션(IssueChildrenSection)이 그리므로 그 섹션만 renderScreen 으로 띄운다 — 이슈 상세 화면·앱 셸은 건너뛴다.
// 추가 칸 게이트(WP-3200)의 모바일 갈래도 이 섹션에서 판단되므로 같은 파일에 둔다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { IssueChildrenSection } from '@/pages/projects/components/IssueChildrenSection'
import { childrenResolver } from '@/test/kits/projects/children'
import { expectSubtaskBadges, subtaskBadgeChildren } from '@/test/kits/projects/subtasks'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { systemTypes } from '../../../e2e/factories/issueType.factory'

mockViewport()

test('하위 태스크 행 — 상태 아이콘, AI 가 일하는 하위만 AI 배지 (모바일)', async () => {
  // 부모 TASK(1번, 하위 5개 중 1개 완료) 상세의 하위 섹션 — 하위 목록 API(/children, WP-1684)가 열린 넷·끝난 하나로 나눠 준다.
  renderScreen(
    <IssueChildrenSection projectKey="WP" parentNumber={1} parentTypeName="TASK" parentStatus="TODO" childCount={5} childDoneCount={1} canAddChild />,
    {
      path: '/projects/WP/issues/1',
      handlers: [
        http.get('/api/v1/projects/WP/types', () => HttpResponse.json(systemTypes())),
        http.get('/api/v1/projects/WP/issues/1/children', childrenResolver(subtaskBadgeChildren)),
      ],
    },
  )
  await screen.findByTestId('issue-children-section')
  await expectSubtaskBadges()
})

// WP-3200: 추가 칸 게이트 — canAddChild 가 섹션과 같은 렌더에 들어오므로 섹션이 보인 뒤의 부재 단언은 실제 판정이다.
async function renderAddGate(parentTypeName: 'TASK' | 'EPIC', canAddChild: boolean) {
  renderScreen(
    <IssueChildrenSection
      projectKey="WP"
      parentNumber={1}
      parentTypeName={parentTypeName}
      parentStatus="TODO"
      childCount={0}
      childDoneCount={0}
      canAddChild={canAddChild}
    />,
    {
      path: '/projects/WP/issues/1',
      handlers: [
        http.get('/api/v1/projects/WP/types', () => HttpResponse.json(systemTypes())),
        http.get('/api/v1/projects/WP/issues/1/children', childrenResolver(() => [])),
      ],
    },
  )
  await screen.findByTestId('issue-children-section')
}

// 대조군 — 같은 하네스에서 추가할 수 있으면 토글이 뜬다(부재 단언이 하네스 탓이 아님을 보인다).
test('추가할 수 있으면 — 「＋ 하위 태스크 추가」 토글이 있다 (대조)', async () => {
  await renderAddGate('TASK', true)
  expect(screen.getByTestId('child-add-open')).toBeInTheDocument()
})

// EPIC 부모의 「하위 이슈 추가」(유형 선택 포함)도 같은 게이트 아래라 보기 전용 멤버에게는 폼·토글이 없어야 한다.
test('보기 전용 멤버 — EPIC 부모의 하위 이슈 추가 칸·토글이 없다', async () => {
  await renderAddGate('EPIC', false)
  expect(screen.queryByTestId('child-add-open')).not.toBeInTheDocument()
  expect(screen.queryByTestId('child-add-form')).not.toBeInTheDocument()
  expect(screen.queryByTestId('epic-child-type-select')).not.toBeInTheDocument()
})

// 보기 전용(VIEWER) 멤버에게는 데스크톱 추가 폼뿐 아니라 모바일 「＋ 하위 태스크 추가」 토글도 뜨지 않는다.
test('보기 전용 멤버 — 「＋ 하위 태스크 추가」 토글이 없다', async () => {
  await renderAddGate('TASK', false)
  expect(screen.queryByTestId('child-add-open')).not.toBeInTheDocument()
  expect(screen.queryByTestId('child-add-form')).not.toBeInTheDocument()
})
