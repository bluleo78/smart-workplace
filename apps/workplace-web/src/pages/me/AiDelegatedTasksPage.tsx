// AI 위임 작업(WP-377) — AI 가 맡았거나 AI 도구로 진행 중인 이슈를 "내가 답하거나 검토할 것" 먼저 보여 주는 분류 화면.
// 보기는 둘(WP-1201) — 이슈별(기본, aiTasks/AiIssuesView)과 AI별(aiAgents/AiAgentsView). 툴바는 페이지가 한 번만 그리고(WP-2785 — 보기를 갈아 끼울 때 툴바가 리마운트되면 키보드 포커스가 BODY 로 떨어진다),
// 각 보기는 칩·목록·AI 화면 컨텍스트를 맡는다.
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { Page } from '@/components/layout/Page'
import { pageTitleClass } from '@/components/layout/sidebar-link'
import { useRegisterMobilePageHeading } from '@/components/mobile/MobilePageHeadingContext'
import { cn } from '@/lib/utils'

import { AiAgentsView } from './aiAgents/AiAgentsView'
import { AiIssuesView } from './aiTasks/AiIssuesView'
import { aiTaskScope } from './aiTasks/aiTaskParams'
import { AiTasksResultStatus } from './aiTasks/AiTasksResultStatus'
import { AiTasksToolbar } from './aiTasks/AiTasksToolbar'
import { MeTaskFilterBar } from './MeTaskFilterBar'

export default function AiDelegatedTasksPage() {
  // WP-3011: 모듈 바 「작업」을 h1 에서 내린다(본문 제목이 h1).
  useRegisterMobilePageHeading(true)
  const [params] = useSearchParams()
  const agents = params.get('view') === 'agents'
  const scope = aiTaskScope(params)
  // 본문 스크롤 요소 — 무한 로드 sentinel 의 root(DS 05 §A-3). state ref 라 마운트 뒤 observer 가 다시 붙는다.
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)

  return (
    <Page>
      {/* 모바일은 모듈 레이아웃의 뒤로가기 바(‹ 작업 ✦)가 헤더 — 헤더 바는 데스크톱에서만(내 작업과 동일). */}
      <Page.Header title="AI 위임 작업" mobile="hidden" />
      <Page.Body className="space-y-4" scrollRef={setScrollEl}>
        <h1 className={cn(pageTitleClass, 'lg:hidden')}>AI 위임 작업</h1>
        {/* WP-2877: 결과 안내 영역(sr-only) — 보기가 바뀌어도 언마운트되지 않게 페이지에 하나만 둔다. */}
        <AiTasksResultStatus agents={agents} scope={scope} />
        {/* 툴바는 보기 위에 고정 — 보기 전환으로 언마운트되지 않아 누른 전환 버튼이 포커스를 유지한다. */}
        <AiTasksToolbar
          view={agents ? 'agents' : 'issues'}
          scope={scope}
          filters={agents ? undefined : <MeTaskFilterBar />}
        />
        {agents ? <AiAgentsView scope={scope} /> : <AiIssuesView scrollEl={scrollEl} />}
      </Page.Body>
    </Page>
  )
}
