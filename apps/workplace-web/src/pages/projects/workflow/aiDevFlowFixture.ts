// AI 주도 개발 흐름의 그래프 구조만 옮긴 고정 예시(WP-2649) — 원본은 Works 서버이고 저장소 사본은 지웠다. 지시 글은 배치에 쓰지 않아 뺐다.
// graphLayout 테스트가 노드·결과·시작점 구조를 그대로 쓰도록 노드·역할·결과 이동 선을 모두 남겼다.
export const AI_DEV_FLOW_GRAPH_YAML: string = `schema: genia/workflow@1
name: AI 개발 흐름
roles:
  lead:
    name: 팀장
  planner:
    name: 기획자
  developer:
    name: 개발자
  owner:
    name: 확인자
nodes:
  start:
    type: start
    name: 시작
  triage:
    type: agent_task
    name: 분류
    role: lead
    use:
      - common
    outputs:
      difficulty:
        type: choice
        name: 난이도
        required: false
        options:
          - HIGH
          - MID
          - LOW
    outcomes:
      ready:
        name: 바로 개발
        to: assign
        assignTo: lead
      need_plan:
        name: 기획 필요
        to: plan
        assignTo: planner
      drop:
        name: 진행 안 함
        to: done
        requireComment: true
    ask:
      role: owner
  assign:
    type: agent_task
    name: 개발자 할당
    role: lead
    use:
      - common
    outcomes:
      assigned:
        name: 할당
        to: develop
        assignTo: developer
    ask:
      role: owner
  plan:
    type: agent_task
    name: 기획
    role: planner
    use:
      - common
      - repo
    requires:
      - local-repo
    outputs:
      planDoc:
        type: url
        required: true
      needsConfirm:
        type: boolean
        required: true
    outcomes:
      done:
        name: 검토 요청
        to: plan_review
        assignTo: lead
    ask:
      role: owner
  plan_review:
    type: agent_task
    name: 기획 검토
    role: lead
    maxVisits: 3
    use:
      - common
      - repo
    requires:
      - local-repo
    outcomes:
      approve:
        name: 승인
        to: plan_gate
        assignTo: planner
      revise:
        name: 수정 요청
        to: plan
        assignTo: planner
        requireComment: true
    ask:
      role: owner
  plan_gate:
    type: decision
    name: 사람 확정 필요?
    conditions:
      - when:
          context: plan.needsConfirm
          equals: true
        to: plan_ok
    default: handoff
  plan_ok:
    type: human_task
    name: 기획 확정
    role: owner
    outcomes:
      approve:
        name: 확정
        to: handoff
        assignTo: planner
      revise:
        name: 수정 요청
        to: plan
        assignTo: planner
        requireComment: true
  handoff:
    type: agent_task
    name: 개발 대기열로 넘기기
    role: planner
    use:
      - common
      - repo
    requires:
      - local-repo
    outputs:
      difficulty:
        type: choice
        name: 난이도
        required: false
        options:
          - HIGH
          - MID
          - LOW
    outcomes:
      done:
        name: 넘김
        to: assign
        assignTo: lead
    ask:
      role: owner
  develop:
    type: agent_task
    name: 개발
    role: developer
    maxVisits: 40
    use:
      - common
      - repo
      - code
      - evidence
    requires:
      - local-repo
    outputs:
      verifiedHead:
        type: string
        required: true
      prUrl:
        type: url
        required: true
      subtaskKey:
        type: string
        required: false
    outcomes:
      submitted:
        name: 리뷰 요청
        to: review
        assignTo: lead
    ask:
      role: owner
  review:
    type: agent_task
    name: PR 리뷰·머지
    role: lead
    irreversible: true
    maxVisits: 30
    use:
      - common
      - repo
      - code
    requires:
      - local-repo
    outcomes:
      merged:
        name: 머지
        to: report
        assignTo: developer
      next:
        name: 머지 · 다음 하위
        to: develop
        assignTo: developer
        requireComment: true
      changes:
        name: 수정 요청
        to: develop
        assignTo: keep
        requireComment: true
      redo_procedure:
        name: 절차 다시
        to: develop
        assignTo: keep
        requireComment: true
      rebase:
        name: 충돌 해결 요청
        to: develop
        assignTo: keep
        requireComment: true
      followup:
        name: 머지 · 후속 수정
        to: develop
        assignTo: developer
        requireComment: true
      drop:
        name: 진행 안 함
        to: done
        requireComment: true
    ask:
      role: owner
  report:
    type: agent_task
    name: 검토 대기 보고
    role: developer
    use:
      - common
      - repo
      - code
      - evidence
    requires:
      - local-repo
    outcomes:
      ask:
        to: confirm
        assignTo: owner
        requireComment: true
      accept:
        name: 완료
        to: done
        requireComment: true
      rework:
        name: 수정 요청
        to: develop
        assignTo: keep
        requireComment: true
  confirm:
    type: human_task
    name: 사람 검토
    role: owner
    returnTo: report
    outcomes:
      accept:
        name: 완료
        to: done
      rework:
        name: 수정 요청
        to: develop
        assignTo: developer
        requireComment: true
      answered:
        to: report
        assignTo: keep
        requireComment: true
  done:
    type: end
    name: 끝
start:
  - when:
      assigneeRole: lead
    to: triage
  - when:
      assigneeRole: planner
    to: plan
  - when:
      issueLabel: AI 개발팀
    to: triage
  - when:
      assigneeRole: developer
    to: develop
triggers:
  - on: manual
  - on: assigned
    role: lead
  - on: labelAdded
    label: AI 개발팀
  - on: issueCreated
    label: AI 개발팀
`
