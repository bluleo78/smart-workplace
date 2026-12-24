// #520 이슈 초안 필드 표현(공유). 메일 모달(editable)·채팅 카드(editable=false)가 함께 쓴다.
// 라이프사이클·버튼·확인 동작은 소비처 소유 — 이 컴포넌트는 필드 렌더+onChange 만.
// XSS 방어: editable=false 에서 메일 본문(공격자 콘텐츠)을 절대 HTML 로 렌더하지 않는다.
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/overlay/select'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { lockedFieldProps } from '@/lib/busyControl'
import { ISSUE_TITLE_MAX_LENGTH } from '@/lib/validations/issue'

import { assigneeCandidates } from '../../lib/assigneeCandidates'
import { ASSIGNEE_SECTION_HEADING_CLASS, assigneeSectionTestId, splitAssigneeSections } from '../../lib/assigneeSections'
import { ISSUE_PRIORITY_LABEL, ISSUE_PRIORITY_OPTIONS } from '../../lib/issueGrouping'
import type { AgentGroup } from '../../types/agent'
import type { IssuePriority } from '../../types/issue'

export interface IssueDraftValue {
  title: string
  body: string
  priority: IssuePriority
  projectKey: string
  assigneeIds: number[]
}

export interface IssueDraftFieldsProps {
  value: IssueDraftValue
  onChange: (patch: Partial<IssueDraftValue>) => void
  /** 프로젝트 후보 목록 */
  candidateProjects: { key: string; name: string }[]
  /** 선택 프로젝트 멤버 (HUMAN | AGENT) */
  members: { userId: number; name: string; kind: 'HUMAN' | 'AGENT'; active?: boolean; assignable?: boolean; agentGroup?: AgentGroup | null }[]
  editable: boolean
  /**
   * 읽기 전용(editable=false) 시 프로젝트 행 표시 여부 (기본 true).
   * 소비처가 별도로 프로젝트 드롭다운을 렌더할 때 false 를 넘겨 중복 표시를 방지한다.
   * editable=true 브랜치에는 영향을 주지 않는다.
   */
  showProject?: boolean
  /**
   * 담당(assignee) 피커 표시 여부 (기본 true).
   * 위키 이슈 다이얼로그처럼 담당자 없이 생성하는 소비처는 false 를 넘겨 빈 드롭다운을 숨긴다.
   * editable=false 브랜치에도 동일하게 적용된다.
   */
  showAssignee?: boolean
  /**
   * 제목 칸에서 Enter 를 눌렀을 때(WP-3427) — 소비처의 주 단추와 같은 제출 함수를 넘긴다.
   * 주지 않으면 Enter 를 가로채지 않는다. editable=true 브랜치에만 쓴다.
   */
  onTitleEnter?: () => void
  /** 저장하는 동안 모든 칸을 잠근다(WP-3427) — 그동안 고친 값은 보내지지 않는다. editable=true 브랜치에만 쓴다. */
  locked?: boolean
}

export function IssueDraftFields(props: IssueDraftFieldsProps) {
  const { value, onChange, candidateProjects, members, editable, showProject = true, showAssignee = true, onTitleEnter, locked = false } = props
  // 제목 칸 Enter 제출 — 한글 조합·자동 반복 Enter 를 거른다(WP-3427). early return 전에 부른다.
  const enterKey = useSingleLineEnter()
  // 담당 단일 선택(현재 스코프: 0 또는 1명). '' = 미지정.
  const assignee = value.assigneeIds[0]
  const projectName =
    candidateProjects.find((p) => p.key === value.projectKey)?.name ?? value.projectKey

  if (!editable) {
    // 읽기 전용 — body 는 텍스트로만 표시(dangerouslySetInnerHTML 금지).
    // showProject=false 일 때 프로젝트 행을 숨겨 소비처 드롭다운과 중복을 방지.
    return (
      <div className="space-y-1 text-sm">
        <div className="font-medium text-foreground">{value.title}</div>
        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          {showProject && <span>프로젝트: {projectName}</span>}
          <span>우선순위: {ISSUE_PRIORITY_LABEL[value.priority]}</span>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="space-y-1">
        <label className="text-sm font-medium" htmlFor="issue-draft-title">
          제목
        </label>
        <Input
          id="issue-draft-title"
          data-testid="issue-draft-title"
          value={value.title}
          {...lockedFieldProps(locked)}
          // 처음 채우는 제목은 자르지 않는다 — 소비처가 clampUtf16 으로 맞춰 넘긴다(WP-3438).
          maxLength={ISSUE_TITLE_MAX_LENGTH}
          onChange={(e) => onChange({ title: e.target.value })}
          onCompositionEnd={enterKey.onCompositionEnd}
          onKeyDown={onTitleEnter ? (e) => enterKey.handleEnter(e, onTitleEnter) : undefined}
        />
      </div>
      <div className="space-y-1">
        <label className="text-sm font-medium" htmlFor="issue-draft-body">
          본문
        </label>
        <Textarea
          id="issue-draft-body"
          data-testid="issue-draft-body"
          rows={6}
          value={value.body}
          {...lockedFieldProps(locked)}
          onChange={(e) => onChange({ body: e.target.value })}
        />
      </div>
      <div className={`grid gap-3 ${showAssignee ? 'grid-cols-3' : 'grid-cols-2'}`}>
        <div className="space-y-1">
          <label className="text-sm font-medium">프로젝트</label>
          <Select
            locked={locked}
            value={value.projectKey}
            onValueChange={(v) => onChange({ projectKey: v, assigneeIds: [] })}
          >
            <SelectTrigger data-testid="issue-draft-project">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {candidateProjects.map((p) => (
                <SelectItem key={p.key} value={p.key}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <label className="text-sm font-medium">우선순위</label>
          <Select
            locked={locked}
            value={value.priority}
            onValueChange={(v) =>
              onChange({ priority: v as IssueDraftValue['priority'] })
            }
          >
            <SelectTrigger data-testid="issue-draft-priority">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {/* 공용 5단계 선택지(매우 높음→매우 낮음, WP-886) — 라벨도 같은 맵에서. */}
              {ISSUE_PRIORITY_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {showAssignee && (
          <div className="space-y-1">
            <label className="text-sm font-medium">담당</label>
            <Select
              locked={locked}
              value={assignee !== undefined ? String(assignee) : ''}
              onValueChange={(v) => onChange({ assigneeIds: v ? [Number(v)] : [] })}
            >
              <SelectTrigger data-testid="issue-draft-assignee">
                <SelectValue placeholder="미지정" />
              </SelectTrigger>
              <SelectContent>
                {/* 비활성 구성원은 담당자 후보에서 뺀다(WP-487). 그 뒤 사람 → AI · 그룹 → AI · 그룹 없음 구역으로 나눈다(WP-2918, SelectGroup/SelectLabel). */}
                {splitAssigneeSections(assigneeCandidates(members)).map((section) => (
                  <SelectGroup key={section.key}>
                    <SelectLabel
                      data-testid={assigneeSectionTestId(section.key)}
                      className={ASSIGNEE_SECTION_HEADING_CLASS}
                    >
                      {section.heading}
                    </SelectLabel>
                    {section.members.map((m) => (
                      <SelectItem key={m.userId} value={String(m.userId)}>
                        {/* 이름은 min-w-0 truncate span 으로 감싼다 — 선택 칸 값으로 옮겨질 때 flex 안의 맨 글자는 …로 잘리지 않는다(WP-2579). */}
                        <span className="inline-flex items-center gap-1">
                          <span className="min-w-0 truncate">{m.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
    </div>
  )
}
