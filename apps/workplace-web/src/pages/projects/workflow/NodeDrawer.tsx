import { useMemo, useState } from 'react'

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import type { WorkflowProblem } from '@/lib/workflows'

import { DecisionConditionsSection } from './DecisionConditionsSection'
import { applyOrRefuse, type DrawerFocus, type NodeDrawerTab, placeNodeProblems } from './drawerModel'
import { DrawerShell, YamlFixButton } from './DrawerShell'
import { FieldProblems } from './FieldProblems'
import { addOutput, type NodePatch, readNodeDetail, REFUSE_ADD_OUTPUT, removeNode, updateNode, type WorkflowGraph } from './graphYaml'
import type { InstructionEditorTarget } from './instructionLock'
import { NodeDrawerHeader, type NodeMenuItem } from './NodeDrawerHeader'
import { WORKING_TYPES } from './nodeFields'
import { NodeFlowTab } from './NodeFlowTab'
import { NodeRunsTab } from './NodeRunsTab'
import { NodeSettingsTab } from './NodeSettingsTab'
import { StartStepsSection } from './StartStepsSection'
import { StartTriggersSection } from './StartTriggersSection'

/** 탭 줄 아래 밑줄과 첫 절의 윗줄이 겹쳐 두 줄로 보이지 않게 첫 절의 윗줄을 뺀다 */
const FIRST_SECTION = '[&>section:first-child]:border-t-0'

/**
 * 고른 노드를 고치는 노드 서랍(WP-2091, WP-2179) — 머리(이름 ✎·⋯ 메뉴)와 노드 종류별 틀.
 * agent_task·human_task 만 탭 「설정」「흐름」「실행」, start 는 「시작 단계」 절, decision 은 「조건」 절(WP-2181), end 는 머리만.
 * 상태를 따로 두지 않고 yaml 에서 매번 읽는다 — YAML 편집기와 한 원본을 공유하기 위해서다. 입력이 바뀔 때마다 updateNode 로 YAML 을 고쳐 onChange 로 올린다.
 * 부모는 key={노드 키} 로 그려 노드를 바꾸면 줄의 지역 상태(입력 중인 값 키·지시 펼침·⋯ 로 정한 펼칠 줄)가 새로 시작되게 한다.
 * 탭은 부모가 든다(tab·onTabChange) — 검사 결과에서 노드의 특정 탭을 열 수 있게.
 */
export function NodeDrawer({ yaml, graph, nodeKey, tab, onTabChange, readOnly, onChange, onClose, onOpenYaml, onOpenInstructions, workflowId, narrow, shellRef, problems, focus, projectKey, savedYaml }: {
  yaml: string
  /** 부모가 이미 파싱한 그래프 — 서랍이 YAML 을 다시 파싱하지 않게 역할·공용 지시·노드 목록을 여기서 읽는다 */
  graph: WorkflowGraph
  nodeKey: string
  tab: NodeDrawerTab
  onTabChange: (tab: NodeDrawerTab) => void
  readOnly: boolean
  onChange: (yaml: string) => void
  onClose: () => void
  /** YAML 보기로 넘어간다 — 「YAML 에서 고치기」 단추가 쓴다 */
  onOpenYaml: () => void
  /** 설정 탭 「지시 편집 ⤢」 — 창은 서랍 밖(그래프 편집기)에서 띄워 서랍이 사라져도 고치던 글이 남게 한다 */
  onOpenInstructions: (target: InstructionEditorTarget) => void
  /** 「실행」 탭이 실행을 조회하는 정의 id — 탭을 열었을 때만 묻는다 */
  workflowId: number
  /** 좁은 폭이면 아래 시트로 그린다(WP-2178) */
  narrow: boolean
  /** 서랍 요소를 위로 알린다(DrawerShell shellRef) */
  shellRef?: (element: HTMLElement | null) => void
  /** 이 노드에 붙은 검사 문제 — 부모가 problemTargetNode 로 골라 준다. 칸마다 그 칸 아래에 보인다 */
  problems: WorkflowProblem[]
  /** 문제를 골라 열 때 펼칠 줄 — 설정·흐름 탭이 쓴다 */
  focus?: DrawerFocus
  /** 프로젝트 키 — 시작 노드 서랍이 유형·라벨·상태 이름 목록을 읽는다(WP-2182). 없으면 목록이 비어 현재 값만 보인다 */
  projectKey: string
  /** 서버에 저장된 초안 YAML — 노드 직접 지정 가능 여부 판정(WP-2262) */
  savedYaml: string | undefined
}) {
  // yaml·노드가 같은 재렌더(선택·호버 등)에서는 다시 파싱하지 않는다
  const detail = useMemo(() => readNodeDetail(yaml, nodeKey), [yaml, nodeKey])
  // ⋯ 「출력 추가」가 정한 펼칠 줄 — 부모가 준 focus 보다 나중 일이라 앞선다
  const [localFocus, setLocalFocus] = useState<DrawerFocus | undefined>(undefined)
  // 부모가 새로 고른 focus(검사 결과에서 다시 열기)가 오면 ⋯ 로 정한 펼칠 줄을 버린다 — 남겨 두면 부모 focus 를 계속 가린다
  const [seenParentNonce, setSeenParentNonce] = useState(focus?.nonce)
  if (seenParentNonce !== focus?.nonce) {
    setSeenParentNonce(focus?.nonce)
    if (focus?.nonce !== undefined) setLocalFocus(undefined)
  }
  // 머리 아래 첫 줄에 보일 문제(노드 단위·칸이 화면에 없는 문제)와 칸별 문제 — 한 판정으로 나눠 빠지거나 겹치지 않게
  const placement = useMemo(() => (detail ? placeNodeProblems(problems, yaml, detail) : null), [problems, yaml, detail])
  if (!detail || !placement) return null
  const headerProblems = placement.header
  const patch = (p: NodePatch) => onChange(updateNode(yaml, nodeKey, p))
  const activeFocus = localFocus ?? focus
  const tabProps = { yaml, graph, nodeKey, detail, readOnly, onChange, patch }

  const menu: NodeMenuItem[] = []
  if (detail.type === 'agent_task' && detail.outputs.length === 0) {
    menu.push({
      label: '출력 추가',
      onSelect: () => {
        const added = addOutput(yaml, nodeKey)
        // 고치지 못했으면(YAML 이 그대로) 알리기만 하고 펼칠 줄·탭은 그대로 둔다 — 아무 일 없이 지나가면 눌린 줄 모른다
        if (!applyOrRefuse(yaml, added.yaml, REFUSE_ADD_OUTPUT, onChange)) return
        // focus 번호는 0 아래로 하나씩 줄인다 — 그래프 편집기가 붙이는 양수 번호와 겹치지 않고, 앞선 ⋯ 펼칠 줄과도 달라 같은 줄도 다시 펼친다
        setLocalFocus({ field: 'outputs', outputKey: added.key, nonce: (localFocus?.nonce ?? 0) - 1 })
        onTabChange('settings')
      },
    })
  }
  if (detail.type !== 'start') {
    menu.push({ label: '노드 삭제', destructive: true, onSelect: () => { onChange(removeNode(yaml, nodeKey)); onClose() } })
  }

  return (
    <DrawerShell
      label="노드 설정"
      narrow={narrow}
      shellRef={shellRef}
      heading={
        <NodeDrawerHeader
          type={detail.type}
          name={detail.name || detail.key}
          readOnly={readOnly}
          onRename={(name) => patch({ name })}
          menu={menu}
          narrow={narrow}
        />
      }
      onClose={onClose}
    >
      {/* 머리 문제는 서랍에 고칠 칸이 없는 문제(returnTo 의 REF_NODE_UNKNOWN 등)라 YAML 로 갈 단추를 함께 둔다 —
          분기 노드의 문제는 모두 「조건」 절로 가서(placeNodeProblems) 여기에 오지 않는다 — 그 절이 고칠 수 없는 문제일 때 단추를 따로 둔다 */}
      {headerProblems.length > 0 && (
        <div className="space-y-2 px-3 pb-3">
          <FieldProblems problems={headerProblems} />
          <YamlFixButton onClick={onOpenYaml} />
        </div>
      )}
      {WORKING_TYPES.has(detail.type) && (
        <Tabs
          value={tab}
          onValueChange={(value) => {
            // ⋯ 「출력 추가」로 정한 펼칠 줄은 한 번만 쓴다 — 다른 탭에 다녀와 「설정」으로 돌아와도 그 줄이 다시 펼쳐지지 않게
            setLocalFocus(undefined)
            onTabChange(value as NodeDrawerTab)
          }}
          className="gap-0"
        >
          {/* 좁은 폭(아래 시트)은 손가락으로 누르므로 탭 단추를 넉넉히 — 목록 기본 높이(h-9)가 orientation 선택자로 걸려 있어 같은 선택자로 덮는다.
              48px = 단추 43 + 목록 상하 패딩 2·2 + border-b 1(WP-3124 — 트리거가 목록 안쪽을 h-full 로 꽉 채워 40px 터치 목표를 넘는다) */}
          {/* 넓을 때 연 서랍이 바닥 시트 모양이 된 동안에도 같은 높이(WP-3703) */}
          <TabsList className={cn('w-full border-b px-3', narrow ? 'group-data-[orientation=horizontal]/tabs:h-12' : '@max-3xl/editor:group-data-[orientation=horizontal]/tabs:h-12')}>
            <TabsTrigger value="settings">설정</TabsTrigger>
            <TabsTrigger value="flow">흐름</TabsTrigger>
            <TabsTrigger value="runs">실행</TabsTrigger>
          </TabsList>
          <TabsContent value="settings" className={FIRST_SECTION}><NodeSettingsTab {...tabProps} workflowId={workflowId} projectKey={projectKey} savedYaml={savedYaml} problems={placement.placed} focus={activeFocus} onOpenInstructions={onOpenInstructions} /></TabsContent>
          <TabsContent value="flow" className={FIRST_SECTION}><NodeFlowTab {...tabProps} problems={placement.placed} focus={activeFocus} /></TabsContent>
          <TabsContent value="runs"><NodeRunsTab workflowId={workflowId} nodeKey={nodeKey} enabled={tab === 'runs'} /></TabsContent>
        </Tabs>
      )}
      {/* 시작 노드는 탭 없이 「트리거」·「시작 단계」 두 절 — START_* 검사 문제도 이 절들 아래(줄 범위면 그 줄)에 보인다(WP-2182) */}
      {detail.type === 'start' && (
        <>
          <StartTriggersSection
            yaml={yaml} graph={graph} projectKey={projectKey} readOnly={readOnly} onChange={onChange}
            problems={placement.placed.filter((p) => p.field === 'triggers')} focus={focus}
          />
          <StartStepsSection
            yaml={yaml} graph={graph} projectKey={projectKey} readOnly={readOnly} onChange={onChange}
            problems={placement.placed.filter((p) => p.field !== 'triggers')} focus={focus}
          />
        </>
      )}
      {/* 분기 노드는 탭 없이 「조건」 절 하나(WP-2181) — 조건 줄·그 밖이면을 여기서 고치고, 분기 검사 문제도 이 절(줄 범위면 그 줄)에 보인다 */}
      {detail.type === 'decision' && (
        <DecisionConditionsSection nodeKey={nodeKey} yaml={yaml} graph={graph} readOnly={readOnly} onChange={onChange} onOpenYaml={onOpenYaml} problems={placement.placed} focus={focus} />
      )}
    </DrawerShell>
  )
}
