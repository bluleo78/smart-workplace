import { RadioGroup as RadioGroupPrimitive } from 'radix-ui'
import { useId } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import type { WorkflowProblem } from '@/lib/workflows'

import { type AssignMode, assignModeOf } from './assignmentModel'
import { type DrawerFocus, instructionPreview, type NodeTabProps, type PlacedProblem } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { FieldProblems } from './FieldProblems'
import { type InstructionEditorTarget, targetOf } from './instructionLock'
import { NodeDirectAssignee, NodeRoleSummary } from './NodeAssigneeField'
import { NODE_FIELDS, type PanelField } from './nodeFields'
import { NodeOutputsSection } from './NodeOutputsSection'
import { workflowSelectClass } from './WorkflowVersions'

/** AI 가 쓰는 로컬 저장소 능력 — 「저장소 사용」 체크박스가 requires 에 넣고 뺀다(화면에는 키를 보이지 않는다) */
const LOCAL_REPO = 'local-repo'

/** 담당 방식 세 가지 — 라디오 단추. 고른 칸은 primary 로 채운다(관계 유형 방향 고르기와 같은 모양 — secondary 회색은 고른 칸이 잘 안 보였다, 검수 1) */
const MODES: { value: AssignMode; label: string }[] = [
  { value: 'none', label: '지정 없음' },
  { value: 'role', label: '역할' },
  { value: 'direct', label: '직접 지정' },
]


/** 목록에서 item 을 on 이면 더하고 아니면 뺀 새 목록 — 다른 값은 그대로 둔다. */
function toggle(list: string[], item: string, on: boolean): string[] {
  return on ? (list.includes(item) ? list : [...list, item]) : list.filter((x) => x !== item)
}

/**
 * 지시(AI)·안내(사람) 절(WP-2091, WP-2179) — 앞 몇 줄 미리 보기와 「편집」(읽기 전용이면 「보기」).
 * 긴 글이 서랍을 다 차지하지 않게 접어 두고, 단추를 누르면 넓은 편집 창(WP-2092)을 연다 — 창은 서랍 밖(NodeInstructionEditor)에서 뜬다.
 */
function InstructionSummary({ title, text, readOnly, problems, onOpen }: {
  title: '지시' | '안내'
  text: string
  readOnly: boolean
  problems: WorkflowProblem[]
  onOpen: () => void
}) {
  const preview = instructionPreview(text)
  const verb = readOnly ? '보기' : '편집'
  return (
    <DrawerSection
      title={title}
      action={
        // 보이는 글은 「편집」, 접근 이름은 어느 절의 단추인지 알도록 「지시 편집」
        <Button type="button" variant="outline" size="sm" className="h-7 pointer-coarse:h-10" aria-label={`${title} ${verb}`} aria-haspopup="dialog" onClick={onOpen}>
          {verb}
        </Button>
      }
    >
      <div className="rounded-md border px-3 py-2">
        {preview
          ? <p className="line-clamp-3 whitespace-pre-line text-sm">{preview}</p>
          : <p className="text-sm text-muted-foreground">{`${title}가 없습니다`}</p>}
      </div>
      <FieldProblems problems={problems} />
    </DrawerSection>
  )
}

/**
 * 노드 서랍의 「설정」 탭(WP-2091, WP-2179) — 일하는 노드(agent_task·human_task)만 그린다. 절은 차례로
 * 「담당」(역할 + AI 만 「저장소 사용」), 「지시」(AI)/「안내」(사람), 「출력」(AI, 출력이 있을 때만).
 * 칸마다 NODE_FIELDS 의 종류별 허용 칸만 그린다(서버가 막는 칸을 쓰지 않게). 이름은 서랍 머리(✎), 조치 필요 시는 「흐름」 탭에서 고친다.
 * 공통 지시(use)는 화면에서 뺐지만 YAML 의 use·shared 는 그대로 남는다 — 패치가 그 칸을 건드리지 않는다.
 * 검사 문제는 붙는 칸(placeNodeProblems) 바로 아래에 보인다.
 */
export function NodeSettingsTab({ yaml, graph, nodeKey, detail, readOnly, onChange, patch, onOpenInstructions, problems, focus, workflowId, projectKey, savedYaml }: NodeTabProps & {
  /** 담당 지정표 조회·저장(WP-2262) */
  workflowId: number
  projectKey: string
  /** 서버에 저장된 초안 YAML — 직접 지정할 수 있는 노드 판정 */
  savedYaml: string | undefined
  /** 지시 편집 창을 연다 — 창은 서랍 밖에서 뜬다(NodeInstructionEditor) */
  onOpenInstructions: (target: InstructionEditorTarget) => void
  /** 칸이 정해진 검사 문제(placeNodeProblems 의 placed) — 그 칸 아래에 보인다. 칸이 화면에 없는 문제는 서랍 머리가 맡는다 */
  problems: PlacedProblem[]
  /** 문제를 골라 열거나 ⋯ 「출력 추가」 뒤에 펼칠 출력 줄 */
  focus?: DrawerFocus
}) {
  const repoId = useId()
  const fields = NODE_FIELDS[detail.type] ?? new Set<PanelField>()
  const inField = (field: string) => problems.filter((p) => p.field === field).map((p) => p.problem)
  const roleProblems = inField('role')
  const roleError = roleProblems.some((p) => p.severity === 'ERROR')
  const mode = assignModeOf(detail)
  // 방식을 바꾸는 한 번의 patch — role·assign 을 함께 고쳐 둘이 어긋나지 않게 한다(PUT 은 보내지 않는다)
  const changeMode = (next: AssignMode) => {
    if (next === 'none') patch({ role: null, assign: null })
    else if (next === 'role') patch({ role: detail.role ?? graph.roles[0]?.key ?? null, assign: null })
    else patch({ role: null, assign: 'direct' })
  }
  // 역할이 하나도 없으면 「역할」 방식은 고를 값이 없어 눌러도 반응이 없다 — 라디오를 끄고 안내한다
  const noRoles = graph.roles.length === 0
  const showOutputs = detail.type === 'agent_task' && fields.has('outputs') && detail.outputs.length > 0
  return (
    <>
      {fields.has('role') && (
        <DrawerSection title="담당">
          {/* Radix 라디오 그룹 — 화살표 키·고른 칸만 Tab 에 멈추기(roving tabindex)·꺼진 칸 건너뛰기를 맡긴다(리뷰 후속 — 손수 만든 role=radio 는 키보드로 못 바꿨다).
              칸 모양은 Button 그대로(asChild). 화살표로 옮기면 그 칸이 바로 골라져 onValueChange 가 온다 */}
          <RadioGroupPrimitive.Root
            aria-label="담당 방식" className="flex flex-wrap gap-1.5" value={mode} disabled={readOnly}
            onValueChange={(next) => changeMode(next as AssignMode)}
          >
            {MODES.map(({ value, label }) => (
              <RadioGroupPrimitive.Item key={value} value={value} asChild disabled={value === 'role' && noRoles && mode !== 'role'}>
                <Button
                  type="button" variant={mode === value ? 'default' : 'outline'} size="sm" className="pointer-coarse:h-10"
                  title={value === 'role' && noRoles ? '역할을 먼저 만드세요' : undefined}
                >{label}</Button>
              </RadioGroupPrimitive.Item>
            ))}
          </RadioGroupPrimitive.Root>
          {noRoles && mode !== 'role' && <p className="text-xs text-muted-foreground">역할을 먼저 만드세요 (워크플로우 서랍 「역할」)</p>}
          {mode === 'role' && (
            <>
            <select
              aria-label="담당 역할 선택"
              aria-invalid={roleProblems.length > 0 ? true : undefined}
              // 담당 칸에 문제가 있으면 테두리로도 알린다 — 오류는 destructive, 경고는 warning 토큰
              className={cn(workflowSelectClass, 'w-full pointer-coarse:h-10', roleProblems.length > 0 && (roleError ? 'border-destructive' : 'border-warning'))}
              value={detail.role ?? ''}
              disabled={readOnly}
              onChange={(event) => patch({ role: event.target.value })}
            >
              {/* 「없음」 은 두지 않는다 — 역할을 비우는 것은 「지정 없음」 방식이 맡는다(리뷰 지적). 지운 역할을 가리키면 그 키를 그대로 보인다 */}
              {detail.role && !graph.roles.some((r) => r.key === detail.role) && <option value={detail.role}>{detail.role}</option>}
              {graph.roles.map((role) => <option key={role.key} value={role.key}>{role.name ?? role.key}</option>)}
            </select>
            {detail.role && <NodeRoleSummary workflowId={workflowId} role={detail.role} />}
            </>
          )}
          {mode === 'direct' && (
            <NodeDirectAssignee workflowId={workflowId} projectKey={projectKey} nodeKey={nodeKey} savedYaml={savedYaml} readOnly={readOnly} />
          )}
          {fields.has('requires') && (
            <div className="flex items-center gap-2 pointer-coarse:min-h-10">
              <Checkbox
                id={repoId}
                checked={detail.requires.includes(LOCAL_REPO)}
                disabled={readOnly}
                onCheckedChange={(v) => patch({ requires: toggle(detail.requires, LOCAL_REPO, v === true) })}
              />
              <label htmlFor={repoId} className="text-sm">저장소 사용</label>
            </div>
          )}
          <FieldProblems problems={roleProblems} />
        </DrawerSection>
      )}
      {fields.has('instructions') && (
        <InstructionSummary
          title={detail.type === 'human_task' ? '안내' : '지시'}
          text={detail.instructions ?? ''}
          readOnly={readOnly}
          problems={inField('instructions')}
          onOpen={() => onOpenInstructions(targetOf(nodeKey, detail))}
        />
      )}
      {showOutputs && (
        <NodeOutputsSection
          yaml={yaml}
          nodeKey={nodeKey}
          outputs={detail.outputs}
          readOnly={readOnly}
          onChange={onChange}
          setOutputs={(outputs) => patch({ outputs })}
          problems={problems.filter((p) => p.field === 'outputs').map(({ problem, outputKey }) => ({ problem, outputKey }))}
          focus={focus}
        />
      )}
    </>
  )
}
