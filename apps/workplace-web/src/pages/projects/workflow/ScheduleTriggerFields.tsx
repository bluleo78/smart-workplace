import { useId } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { TOGGLE_ON_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { type SchedulePatch, type TriggerSchedule, WEEKDAY_LABEL, WEEKDAYS } from './graphYaml'
import { LabeledSelect } from './LabeledSelect'
import { canonicalName, type NameOption } from './triggerOptions'

/** 반복 고르기 항목 — 문구는 접힌 줄 요약(「일정 · 매일 01:00」)과 같다 */
const FREQUENCY_OPTIONS = [
  { value: 'daily', label: '매일' },
  { value: 'weekly', label: '매주' },
]

/** 이전 실행이 남아 있을 때 고르기 항목(WP-3364) — 첫 항목 「함께 시작」이 기본(키 없음) */
const OVERLAP_OPTIONS = [
  { value: 'allow', label: '함께 시작' },
  { value: 'skip', label: '이번 회차 건너뜀' },
  { value: 'replace', label: '이전 실행 취소하고 시작' },
]

/** HH:mm(00:00~23:59) — 서버 스키마와 같은 꼴만 YAML 에 쓴다(입력 도중 빈 값 등은 쓰지 않는다) */
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/

/**
 * 일정 트리거 줄의 칸들(WP-2185) — 트리거 줄을 펼친 안에서 「트리거」 고르기 옆·아래에 놓인다.
 * 반복(매일·매주)·시각(KST)·요일(매주일 때)·이전 실행이 남아 있을 때의 동작(WP-3364)과 소제목 「만들 이슈」 아래 제목 틀·유형·부모·담당을 고친다(용어는 시안 그대로).
 * 시각이 한국 시간이라는 것은 화면에 부연 글자를 더하지 않고 시각 입력의 접근 이름(「시각 (한국 시간)」)과 매뉴얼로 알린다 —
 * 보이는 라벨은 시안대로 「시각」이고, 접힌 요약 「일정 · 매일 01:00」도 같은 한국 시간이다.
 * 모든 칸은 바로 YAML(schedule.*)에 쓴다 — 출력 「이름」 칸처럼 입력이 곧 초안이다. 값 검사(요일 하나 이상·없는 유형·담당자 등)는
 * 서버 검사가 하고 그 문제는 이 줄 안에 보인다(StartTriggersSection).
 */
export function ScheduleTriggerFields({ schedule, projectKey, types, members, readOnly, onChange }: {
  schedule: TriggerSchedule
  /** 현재 프로젝트 키 — 부모 칸 자리 표시 예시(「PLAN-10」)에 쓴다 */
  projectKey: string
  /** 프로젝트 이슈 유형(화면 이름) */
  types: NameOption[]
  /** 담당 후보 — 프로젝트 구성원(value = username) */
  members: NameOption[]
  readOnly: boolean
  onChange: (patch: SchedulePatch) => void
}) {
  const id = useId()
  const tpl = schedule.issueTemplate
  const weekly = schedule.frequency === 'weekly'
  const days = new Set(schedule.daysOfWeek)
  const typeValue = canonicalName(types, tpl.type)
  const assignee = tpl.assigneeUsername
  // 구성원 목록에 없는 담당(나간 사람·사람이 쓴 이름)도 지금 값으로 보이게 — LabeledSelect 가 한 항목을 더한다
  const assigneeLabel = assignee ? (members.find((m) => m.value === assignee)?.label ?? assignee) : '없음'
  return (
    <>
      <LabeledSelect
        id={id + '-frequency'}
        label="반복"
        value={schedule.frequency ?? ''}
        options={FREQUENCY_OPTIONS}
        fallbackLabel={schedule.frequency || '선택'}
        disabled={readOnly}
        onChange={(v) => onChange({ frequency: v as SchedulePatch['frequency'] })}
      />
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id + '-time'} className="text-xs">시각</Label>
        {/* 보이는 라벨은 「시각」, 화면 읽기에는 한국 시간임을 함께 알린다(부연 글자를 더하지 않으려고 접근 이름에 담는다) */}
        <Input
          id={id + '-time'}
          aria-label="시각 (한국 시간)"
          type="time"
          step={60}
          className="h-8 pointer-coarse:h-10"
          value={schedule.time ?? ''}
          disabled={readOnly}
          onChange={(event) => {
            const v = event.target.value
            if (TIME_PATTERN.test(v)) onChange({ time: v })
          }}
        />
      </div>
      {weekly && (
        <div className="col-span-2 space-y-1">
          <span id={id + '-days'} className="text-xs font-medium">요일</span>
          {/* 요일 단추(켜고 끄기) — 켜진 요일은 TOGGLE_ON_CLASS·aria-pressed 로 색과 상태를 함께 알린다 */}
          <div role="group" aria-labelledby={id + '-days'} className="flex flex-wrap gap-1">
            {WEEKDAYS.map((d) => {
              const on = days.has(d)
              return (
                <Button
                  key={d}
                  type="button"
                  variant="outline"
                  size="sm"
                  className={cn('w-9 px-0 pointer-coarse:h-10 pointer-coarse:w-10', on && TOGGLE_ON_CLASS)}
                  aria-pressed={on}
                  disabled={readOnly}
                  onClick={() => onChange({ daysOfWeek: on ? schedule.daysOfWeek.filter((x) => x !== d) : [...schedule.daysOfWeek, d] })}
                >
                  {WEEKDAY_LABEL[d]}
                </Button>
              )
            })}
          </div>
        </div>
      )}
      {/* 겹침 설정(WP-3364) — 모르는 값은 그 글자를 지금 값으로 보인다(검사는 서버가 한다) */}
      <div className="col-span-2">
        <LabeledSelect
          id={id + '-overlap'}
          label="이전 실행이 남아 있으면"
          value={schedule.overlap ?? 'allow'}
          options={OVERLAP_OPTIONS}
          fallbackLabel={schedule.overlap || '선택'}
          disabled={readOnly}
          onChange={(v) => onChange({ overlap: v as SchedulePatch['overlap'] })}
        />
      </div>
      {/* 소제목 「만들 이슈」 — 아래 제목·유형·부모·담당이 회차마다 만들 이슈의 칸임을 묶는다(출력 「선택 항목」 소제목과 같은 글자). 위 칸들과는 칸 사이 간격(gap)에 mt-2 를 더해 구역이 갈리게 둔다 */}
      <h5 id={id + '-issue'} className="col-span-2 mt-2 text-xs font-medium">만들 이슈</h5>
      <div className="col-span-2 space-y-1">
        <Label htmlFor={id + '-title'} className="text-xs">제목</Label>
        <Input
          id={id + '-title'}
          maxLength={200}
          className="h-8 pointer-coarse:h-10"
          placeholder="결함 탐색 #번호 (날짜)"
          value={tpl.title ?? ''}
          disabled={readOnly}
          onChange={(event) => onChange({ title: event.target.value })}
        />
      </div>
      <LabeledSelect
        id={id + '-type'}
        label="유형"
        value={typeValue ?? ''}
        options={types.map((o) => ({ value: o.value, label: o.label }))}
        fallbackLabel={typeValue || '선택'}
        disabled={readOnly}
        onChange={(v) => onChange({ type: v })}
      />
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id + '-parent'} className="text-xs">부모</Label>
        <Input
          id={id + '-parent'}
          placeholder={`${projectKey}-10`}
          className="h-8 pointer-coarse:h-10"
          value={tpl.parentIssueKey ?? ''}
          disabled={readOnly}
          onChange={(event) => onChange({ parentIssueKey: event.target.value })}
        />
      </div>
      <LabeledSelect
        id={id + '-assignee'}
        label="담당"
        value={assignee ?? ''}
        options={[{ value: '', label: '없음' }, ...members.map((m) => ({ value: m.value, label: m.label, group: m.group, groupKey: m.groupKey }))]}
        fallbackLabel={assigneeLabel}
        disabled={readOnly}
        onChange={(v) => onChange({ assigneeUsername: v === '' ? null : v })}
      />
    </>
  )
}
