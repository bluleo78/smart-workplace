// 서랍 「역할」 절(WP-2180·WP-2231) — 요약, 추가, 이름 바꾸기, 담당 지정표(칩·고르기·바로 저장), 삭제 가드, 쓰이지 않는 지정.
import { screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { beforeEach, expect, it, vi } from 'vitest'

import { type AssignmentEntry, type WorkflowAssignments, workflowKeys, type WorkflowProblem } from '@/lib/workflows'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

import { parseWorkflowGraph, readRoles } from './graphYaml'
import { RolesSection } from './RolesSection'

// WP-2918 — 구성원 응답에 실리는 에이전트 그룹. 리뷰봇은 「검수팀」 그룹(이름에 없는 글자라 그룹명 검색을 가린다), 그룹 없는 AI 도 하나 둔다.
const reviewGroup = { id: 11, name: '검수팀', sortOrder: 0 }
const members = [
  { userId: 1, username: 'kim', name: '김개발', kind: 'HUMAN', role: 'MEMBER', createdAt: null },
  { userId: 2, username: 'bot', name: '리뷰봇', kind: 'AGENT', role: 'MEMBER', createdAt: null, agentGroup: reviewGroup },
  { userId: 3, username: 'lee', name: '이기획', kind: 'HUMAN', role: 'MEMBER', createdAt: null },
  { userId: 7, username: 'han', name: '한디자인', kind: 'HUMAN', role: 'MEMBER', createdAt: null },
  { userId: 8, username: 'free', name: '자유봇', kind: 'AGENT', role: 'MEMBER', createdAt: null, agentGroup: null },
]
const u = (id: number, name: string, active = true) => ({ id, username: 'u' + id, name, active })

const YAML = `schema: genia/workflow@1
name: 흐름
roles:
  dev: { name: 개발자 }
  solo: { name: 혼자 }
  idle: { name: 안 씀 }
  starter: { name: 시작역할 }
  asker: { name: 질문자 }
  mixed: { name: 겸용 }
nodes:
  start: { type: start, name: 시작 }
  build: { type: agent_task, name: 개발, role: dev, ask: { role: asker } }
  check: { type: agent_task, name: 점검, ask: { role: mixed } }
start:
  - { when: { assigneeRole: starter }, to: build }
  - { when: { assigneeRole: mixed }, to: check }
`

const entry = (key: string, users: ReturnType<typeof u>[], unused = false): AssignmentEntry => ({ key, name: key, users, unused })
const baseView = (): WorkflowAssignments => ({
  roles: [entry('dev', [u(1, '김개발'), u(2, '리뷰봇')]), entry('solo', [u(3, '이기획')]), entry('idle', [])],
  nodes: [],
  warnings: [],
})

let puts: { kind: string; key: string; userIds: number[]; expectedUserIds?: number[] }[]
let gets: number
let view: WorkflowAssignments

/** 지정표 GET·PUT·구성원 GET 핸들러 — PUT body 는 puts 에 모으고 성공하면 지정표 응답을 돌려 준다. */
function handlers(opts: { getStatus?: number; putStatus?: number; putDelay?: number } = {}) {
  return [
    http.get('/api/v1/workflows/42/assignments', () => {
      gets++
      return opts.getStatus ? new HttpResponse(null, { status: opts.getStatus }) : HttpResponse.json(view)
    }),
    http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
      puts.push((await request.json()) as (typeof puts)[number])
      if (opts.putDelay) await delay(opts.putDelay)
      if (opts.putStatus) {
        return HttpResponse.json({ code: 'WORKFLOW_ASSIGNMENT_INVALID', message: '프로젝트의 활성 구성원이 아닌 사용자는 지정할 수 없습니다.' }, { status: opts.putStatus })
      }
      return HttpResponse.json(view)
    }),
    http.get('/api/v1/projects/WP/members', () => HttpResponse.json(members)),
  ]
}

/** 부모(OverviewDrawer)처럼 YAML 을 파싱한 그래프 */
function graphOf(yaml: string) {
  const parsed = parseWorkflowGraph(yaml)
  if (!('graph' in parsed)) throw new Error('fixture')
  return parsed.graph
}

function setup({ readOnly = false, yaml = YAML, savedYaml = YAML as string | undefined, problems = [] as WorkflowProblem[], opts = {} as Parameters<typeof handlers>[0] } = {}) {
  const onChange = vi.fn()
  const screenResult = renderScreen(
    <RolesSection yaml={yaml} graph={graphOf(yaml)} problems={problems} savedYaml={savedYaml} workflowId={42} readOnly={readOnly} projectKey="WP" onChange={onChange} />,
    { handlers: handlers(opts) },
  )
  return { onChange, ...screenResult }
}
const lastYaml = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as string
/** 펼침 머리 — 휴지통(「… 역할 삭제」)과 겹치지 않게 aria-expanded 단추 중에서 고른다 */
const head = (title: RegExp) => screen.getAllByRole('button', { name: title }).find((b) => b.hasAttribute('aria-expanded'))!

/** 펼침 머리를 찾는다 — 지정표가 와서 요약이 그려질 때까지 기다린다 */
const findHead = async (title: RegExp) => (await screen.findAllByRole('button', { name: title })).find((b) => b.hasAttribute('aria-expanded'))!

beforeEach(() => {
  puts = []
  gets = 0
  view = baseView()
})

it('접힌 요약 — 2명이면 「구성원 2명」, 1명이면 이름, 0명이면 「지정 없음」', async () => {
  setup()
  expect(await screen.findByRole('button', { name: /개발자.*구성원 2명/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /혼자.*이기획/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /안 씀.*지정 없음/ })).toBeInTheDocument()
})

it('펼치면 지정표의 사람이 칩으로 보이고 0명이면 경고 글, 절 머리 아래에 「바로 반영」 안내', async () => {
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  expect(screen.getByText('김개발')).toBeInTheDocument()
  expect(screen.getByText('리뷰봇')).toBeInTheDocument()
  await user.click(head(/안 씀/))
  // 안 쓰는 역할의 0명은 게시를 막지 않아 경고 색이다(WP-2572)
  expect(screen.getByText('지정된 사람이 없습니다')).toHaveClass('text-warning-text')
  expect(screen.getByText('바로 반영 · 게시 불필요')).toBeInTheDocument()
})

/** 서버가 낸 「지정 없음」 문제 — 서버는 roles.<키> 줄(YAML 의 줄 번호)에 단다 */
const missingAt = (line: number): WorkflowProblem => ({ severity: 'ERROR', code: 'ASSIGNMENT_MISSING', message: '지정 없음', line, column: 3, nodeKey: 'build' })

it('서버가 지정 없음(ASSIGNMENT_MISSING)을 낸 역할의 「지정된 사람이 없습니다」는 오류 색 — 게시를 막는 오류다(WP-2572)', async () => {
  view = { ...baseView(), roles: [entry('dev', []), entry('solo', [u(3, '이기획')]), entry('idle', [])] }
  // roles.dev 는 YAML 4번째 줄
  const { user } = setup({ problems: [missingAt(4)] })
  await user.click(await findHead(/개발자/))
  const hint = screen.getByText('지정된 사람이 없습니다')
  expect(hint).toHaveClass('text-destructive')
  expect(hint).not.toHaveClass('text-warning-text')
})

it('분기 조건에만 쓰는 빈 역할은 서버가 게시를 막지 않아(문제 없음) 경고 색이다(WP-2572 리뷰 후속)', async () => {
  // 서버는 노드 역할(ask 가 만드는 질문 노드 포함)·시작 조건·담당 바꾸기의 빈 역할만 막는다 — 분기 조건(conditions.when.assigneeRole)은 막지 않는다
  const yaml = YAML.replace('  mixed: { name: 겸용 }\n', '  mixed: { name: 겸용 }\n  checker: { name: 점검자 }\n')
    .replace('start:\n  - {', '  route:\n    type: decision\n    conditions:\n      - { when: { assigneeRole: checker }, to: build }\nstart:\n  - {')
  view = { ...baseView(), roles: [...baseView().roles, entry('checker', [])] }
  // 다른 역할(dev)에 낸 문제가 checker 색을 바꾸지 않는다
  const { user } = setup({ yaml, savedYaml: yaml, problems: [missingAt(4)] })
  await user.click(await findHead(/점검자/))
  const hint = screen.getByText('지정된 사람이 없습니다')
  expect(hint).toHaveClass('text-warning-text')
  expect(hint).not.toHaveClass('text-destructive')
})

it('노드가 쓰는 빈 역할도 서버 문제가 없으면(아직 검사 전) 경고 색 — 색은 화면이 세지 않고 서버 판정을 따른다(WP-2572 리뷰 후속)', async () => {
  view = { ...baseView(), roles: [entry('dev', []), entry('solo', [u(3, '이기획')]), entry('idle', [])] }
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  expect(screen.getByText('지정된 사람이 없습니다')).toHaveClass('text-warning-text')
})

it('「+ 역할」은 새 역할을 더한다', async () => {
  const { user, onChange } = setup()
  await user.click(await screen.findByRole('button', { name: '+ 역할' }))
  expect(readRoles(lastYaml(onChange)).find((r) => r.key === 'role_1')?.name).toBe('새 역할')
})

it('이름을 고쳐 blur 하면 updateRole 결과를 올린다', async () => {
  const { user, onChange } = setup()
  await user.click(await findHead(/개발자/))
  const input = screen.getByRole('textbox', { name: '이름' })
  await user.clear(input)
  await user.type(input, '백엔드')
  await user.tab()
  expect(readRoles(lastYaml(onChange)).find((r) => r.key === 'dev')?.name).toBe('백엔드')
})

it('이름을 비우고 blur 하면 이전 이름으로 되돌리고 YAML 은 안 바꾼다', async () => {
  const { user, onChange } = setup()
  await user.click(await findHead(/개발자/))
  const input = screen.getByRole('textbox', { name: '이름' })
  await user.clear(input)
  await user.tab()
  expect(onChange).not.toHaveBeenCalled()
  expect(input).toHaveValue('개발자')
})

it('「+ 구성원」은 이미 있는 사람을 빼고 보이며 고르면 id 로 바로 저장하고 YAML 은 건드리지 않는다', async () => {
  const { user, onChange } = setup()
  await user.click(await findHead(/개발자/))
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  const list = screen.getByRole('listbox')
  expect(within(list).queryByText('김개발')).not.toBeInTheDocument()
  expect(within(list).queryByText('리뷰봇')).not.toBeInTheDocument()
  await user.click(within(list).getByText('한디자인'))
  await waitFor(() => expect(puts).toEqual([{ kind: 'ROLE', key: 'dev', userIds: [1, 2, 7], expectedUserIds: [1, 2] }]))
  expect(onChange).not.toHaveBeenCalled()
})

// WP-2918 — 검색 없이 열면 사람 → AI · 그룹 → AI · 그룹 없음 구역(이미 있는 김개발·리뷰봇은 빠진다).
it('「+ 구성원」을 열면 사람·AI 그룹 구역 머리말로 나뉜다 — 이미 있는 사람은 빠진 채', async () => {
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  const list = screen.getByRole('listbox')
  const headings = within(list).getAllByTestId(/^assignee-section-/)
  // 리뷰 그룹의 유일한 구성원(리뷰봇)이 이미 지정돼 그 구역은 비어 만들지 않는다.
  expect(headings.map((h) => h.textContent)).toEqual(['사람', 'AI'])
  expect(within(list).queryByTestId('agent-badge')).not.toBeInTheDocument()
  expect(within(list).getByText('자유봇')).toBeInTheDocument()
})

// WP-2918 — cmdk 검색은 그룹명으로도 맞고, 검색 중에는 머리말이 사라지며 AI 행에 배지·그룹 꼬리표가 붙는다.
it('「+ 구성원」을 그룹명으로 검색하면 머리말 없이 그 그룹 AI 만 배지·꼬리표와 함께 보인다', async () => {
  view = { ...baseView(), roles: [entry('dev', [u(1, '김개발')]), entry('solo', [u(3, '이기획')]), entry('idle', [])] }
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  await user.type(await screen.findByRole('combobox', { name: '구성원 검색' }), '검수')
  const list = screen.getByRole('listbox')
  await waitFor(() => expect(within(list).queryByText('한디자인')).not.toBeInTheDocument())
  expect(within(list).queryAllByTestId(/^assignee-section-/)).toHaveLength(0)
  expect(within(list).queryByText('자유봇')).not.toBeInTheDocument()
  const row = within(list).getByText('리뷰봇').closest('[cmdk-item]') as HTMLElement
  expect(within(row).getByTestId('agent-badge')).toBeInTheDocument()
  expect(within(row).getByTestId('assignee-group-2')).toHaveTextContent('검수팀')
})

// WP-3020 — 후보 목록이 cmdk 기본 영어 이름("Suggestions") 대신 한국어 이름으로 읽힌다. 결과 없음에서도 이름은 같다.
it('「+ 구성원」 후보 목록은 「구성원 후보」라는 이름으로 읽힌다 — 결과가 없어도', async () => {
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  expect(screen.getByRole('listbox', { name: '구성원 후보' })).toBeInTheDocument()
  // 값만 채우면 되므로 한 글자씩 치지 않고 붙여 넣는다 — 부하에서 user.type 이 느려 시간 초과가 나지 않게
  await user.click(await screen.findByRole('combobox', { name: '구성원 검색' }))
  await user.paste('없는사람zzz')
  // 정말 결과가 없는 상태에서 이름을 본다 — 필터가 걸리기 전 목록을 보고 통과하지 않게
  const list = screen.getByRole('listbox', { name: '구성원 후보' })
  expect(await within(list).findByText('결과 없음')).toBeInTheDocument()
  expect(screen.queryByRole('listbox', { name: 'Suggestions' })).not.toBeInTheDocument()
})

it('저장 응답 전에는 고르기·빼기가 꺼져 낡은 지정으로 두 번째 저장이 만들어지지 않는다', async () => {
  const { user } = setup({ opts: { putDelay: 300 } })
  await user.click(await findHead(/개발자/))
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  await user.click(within(screen.getByRole('listbox')).getByText('한디자인'))
  await waitFor(() => expect(screen.getByRole('button', { name: '+ 구성원' })).toBeDisabled())
  // 빼기 단추는 숨기지 않고 끈다 — 칩 폭이 흔들리지 않게(리뷰 지적)
  expect(screen.getByRole('button', { name: '김개발 빼기' })).toBeDisabled()
  await waitFor(() => expect(screen.getByRole('button', { name: '+ 구성원' })).toBeEnabled())
  expect(screen.getByRole('button', { name: '김개발 빼기' })).toBeEnabled()
  expect(puts).toHaveLength(1)
})

it('지정표를 읽는 중에는 「초안 저장 뒤 지정」 을 띄우지 않는다', async () => {
  setup()
  await findHead(/개발자/)
  expect(screen.queryByText('초안 저장 뒤 지정')).not.toBeInTheDocument()
})

it('1명인 역할에 더하면 payload 는 {ROLE, dev, [1,7]}', async () => {
  view.roles = [entry('dev', [u(1, '김개발')])]
  const { user, onChange } = setup()
  await user.click(await findHead(/개발자/))
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  await user.click(within(screen.getByRole('listbox')).getByText('한디자인'))
  await waitFor(() => expect(puts).toEqual([{ kind: 'ROLE', key: 'dev', userIds: [1, 7], expectedUserIds: [1] }]))
  expect(onChange).not.toHaveBeenCalled()
})

it('나간 사람이 섞인 역할에 더하면 그 사람은 payload 에서 빠지고 토스트로 알린다', async () => {
  view.roles = [entry('dev', [u(1, '김개발'), u(3, '박', false)])]
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  expect(screen.getByText('프로젝트를 나간 사람이 있습니다 — 저장하면 빠집니다')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  await user.click(within(screen.getByRole('listbox')).getByText('한디자인'))
  await waitFor(() => expect(puts).toEqual([{ kind: 'ROLE', key: 'dev', userIds: [1, 7], expectedUserIds: [1, 3] }]))
  expect(await screen.findByText('나간 사람 1명(박)은 지정에서 빠졌습니다')).toBeInTheDocument()
})

it('나간 사람 칩은 취소선으로 보이고 빼면 payload 에 그 사람이 없다', async () => {
  view.roles = [entry('dev', [u(1, '김개발'), u(3, '박', false)])]
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  expect(screen.getByText('박')).toHaveClass('line-through')
  await user.click(screen.getByRole('button', { name: '박 빼기' }))
  await waitFor(() => expect(puts).toEqual([{ kind: 'ROLE', key: 'dev', userIds: [1], expectedUserIds: [1, 3] }]))
})

it('마지막 활성 사람을 빼면 userIds 는 빈 배열', async () => {
  const { user } = setup()
  await user.click(await findHead(/혼자/))
  await user.click(screen.getByRole('button', { name: '이기획 빼기' }))
  await waitFor(() => expect(puts).toEqual([{ kind: 'ROLE', key: 'solo', userIds: [], expectedUserIds: [3] }]))
})

it('AI 구성원 칩에는 Bot 아이콘이 붙는다', async () => {
  view.roles = [entry('dev', [{ id: 2, username: 'bot', name: '리뷰봇', active: true }])]
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  const chip = screen.getByText('리뷰봇').parentElement!
  await waitFor(() => expect(chip.querySelector('svg.lucide-bot')).not.toBeNull())
})

it('서버가 거절하면 메시지를 보이고 지정표를 다시 받는다', async () => {
  const { user } = setup({ opts: { putStatus: 400 } })
  await user.click(await findHead(/혼자/))
  const before = gets
  await user.click(screen.getByRole('button', { name: '이기획 빼기' }))
  expect(await screen.findByText('프로젝트의 활성 구성원이 아닌 사용자는 지정할 수 없습니다.')).toBeInTheDocument()
  await waitFor(() => expect(gets).toBeGreaterThan(before))
})

it('그사이 다른 사람이 담당을 넣었으면 저장하지 않고 알린 뒤 최신 담당을 보이며, 다시 고르면 둘 다 보낸다(WP-3639)', async () => {
  const message = '그사이 담당 지정이 바뀌었습니다. 최신 담당을 확인한 뒤 다시 시도해 주세요.'
  const { user } = setup()
  // 첫 저장은 그사이 이기획이 들어간 것으로 409, 그 뒤 저장은 성공한다
  server.use(http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
    puts.push((await request.json()) as (typeof puts)[number])
    if (puts.length > 1) return HttpResponse.json(view)
    view = { ...view, roles: view.roles.map((r) => (r.key === 'idle' ? entry('idle', [u(3, '이기획')]) : r)) }
    return HttpResponse.json({ status: 409, message, errors: { code: 'WORKFLOW_ASSIGNMENT_CONFLICT' } }, { status: 409 })
  }))
  const pickHan = async () => {
    await user.click(screen.getByRole('button', { name: '+ 구성원' }))
    await user.click(within(screen.getByRole('listbox')).getByText('한디자인'))
  }
  await user.click(await findHead(/안 씀/))
  await pickHan()
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: '이기획 빼기' })).toBeInTheDocument()
  expect(puts[0]).toEqual({ kind: 'ROLE', key: 'idle', userIds: [7], expectedUserIds: [] })
  await waitFor(() => expect(screen.getByRole('button', { name: '+ 구성원' })).toBeEnabled())
  await pickHan()
  await waitFor(() => expect(puts[1]).toEqual({ kind: 'ROLE', key: 'idle', userIds: [3, 7], expectedUserIds: [3] }))
})

it('저장 전에 시작한 느린 지정표 조회가 늦게 와도 저장 결과를 되돌리지 않는다(WP-3639)', async () => {
  const { user, queryClient } = setup()
  await user.click(await findHead(/안 씀/))
  // 옛 목록을 읽은 조회가 저장 응답보다 늦게 돌아온다
  let slowDone = false
  server.use(
    http.get('/api/v1/workflows/42/assignments', async () => {
      await delay(400)
      slowDone = true
      return HttpResponse.json(baseView())
    }),
    http.put('/api/v1/workflows/42/assignments', () => HttpResponse.json({ ...baseView(), roles: [entry('idle', [u(7, '한디자인')])] })),
  )
  void queryClient.invalidateQueries({ queryKey: workflowKeys.assignments(42) })
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  await user.click(within(screen.getByRole('listbox')).getByText('한디자인'))
  expect(await screen.findByRole('button', { name: '한디자인 빼기' })).toBeInTheDocument()
  await waitFor(() => expect(slowDone).toBe(true))
  await delay(50)
  expect(screen.getByRole('button', { name: '한디자인 빼기' })).toBeInTheDocument()
})

it('저장 중에 시작한 느린 지정표 조회가 늦게 와도 저장 결과를 되돌리지 않는다(WP-3639)', async () => {
  const { user, queryClient } = setup()
  await user.click(await findHead(/안 씀/))
  let slowDone = false
  server.use(
    http.get('/api/v1/workflows/42/assignments', async () => {
      await delay(400)
      slowDone = true
      return HttpResponse.json(baseView())
    }),
    http.put('/api/v1/workflows/42/assignments', async () => {
      // 저장이 도는 사이 다른 까닭으로 조회가 시작된다
      void queryClient.invalidateQueries({ queryKey: workflowKeys.assignments(42) })
      await delay(50)
      return HttpResponse.json({ ...baseView(), roles: [entry('idle', [u(7, '한디자인')])] })
    }),
  )
  await user.click(screen.getByRole('button', { name: '+ 구성원' }))
  await user.click(within(screen.getByRole('listbox')).getByText('한디자인'))
  expect(await screen.findByRole('button', { name: '한디자인 빼기' })).toBeInTheDocument()
  await waitFor(() => expect(slowDone).toBe(true))
  await delay(50)
  expect(screen.getByRole('button', { name: '한디자인 빼기' })).toBeInTheDocument()
})

it('저장된 초안에 없는 새 역할은 「초안 저장 뒤 지정」 안내와 함께 고르기·빼기가 꺼진다', async () => {
  const yaml = YAML.replace('roles:\n', 'roles:\n  fresh: { name: 새로운 }\n')
  const { user } = setup({ yaml })
  await user.click(await findHead(/새로운/))
  expect(screen.getByText('초안 저장 뒤 지정')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '+ 구성원' })).toBeDisabled()
})

it('읽기 전용이면 「+ 구성원」은 꺼지고 빼기 단추는 없다', async () => {
  const { user } = setup({ readOnly: true })
  await user.click(await findHead(/혼자/))
  expect(screen.getByText('이기획')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '이기획 빼기' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '+ 구성원' })).toBeDisabled()
})

it('지정표 조회가 실패하면 안내를 보이고 고르기가 꺼진다', async () => {
  const { user } = setup({ opts: { getStatus: 500 } })
  await user.click(await findHead(/개발자/))
  expect(await screen.findByText('지정을 불러오지 못했습니다')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '+ 구성원' })).toBeDisabled()
})

it('쓰는 노드·시작 단계가 있는 역할은 휴지통이 꺼지고, 안 쓰면 지운다', async () => {
  const { user, onChange } = setup()
  expect(await screen.findByRole('button', { name: '개발자 역할 삭제' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '시작역할 역할 삭제' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: '안 씀 역할 삭제' }))
  expect(readRoles(lastYaml(onChange)).map((r) => r.key)).not.toContain('idle')
})

it('펼치면 쓰는 노드 이름을 나열하고 없으면 「없음」', async () => {
  const { user } = setup()
  await user.click(await findHead(/개발자/))
  expect(screen.getByText('개발', { selector: 'li' })).toBeInTheDocument()
  await user.click(head(/안 씀/))
  expect(screen.getByText('없음')).toBeInTheDocument()
})

it('읽기 전용이면 이름 입력이 꺼진다', async () => {
  const { user } = setup({ readOnly: true })
  expect(await screen.findByRole('button', { name: '+ 역할' })).toBeDisabled()
  await user.click(head(/안 씀/))
  expect(screen.getByRole('textbox', { name: '이름' })).toBeDisabled()
})

it('꺼진 휴지통 안내 — 노드가 쓰면 「쓰는 노드」 문구', async () => {
  const { user } = setup()
  await user.hover((await screen.findByRole('button', { name: '개발자 역할 삭제' })).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('쓰는 노드가 있어 삭제할 수 없습니다')
})

it('꺼진 휴지통 안내 — 질문 역할(ask.role)로만 쓰면 질문 역할 문구', async () => {
  const { user } = setup()
  await user.hover((await screen.findByRole('button', { name: '질문자 역할 삭제' })).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('질문 역할로 쓰고 있어 삭제할 수 없습니다')
})

it('꺼진 휴지통 안내 — 질문 역할과 시작 조건에 함께 쓰면 질문 역할까지 말한다', async () => {
  const { user } = setup()
  await user.hover((await screen.findByRole('button', { name: '겸용 역할 삭제' })).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('질문 역할·시작 조건·담당 바꾸기에서 쓰고 있어 삭제할 수 없습니다')
})

it('꺼진 휴지통 안내 — 시작 단계에서만 쓰면 시작 조건 문구', async () => {
  const { user } = setup()
  await user.hover((await screen.findByRole('button', { name: '시작역할 역할 삭제' })).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('시작 조건·담당 바꾸기에서 쓰고 있어 삭제할 수 없습니다')
})

it('쓰이지 않는 지정 — 옮기기는 대상 역할에 합쳐 저장한 뒤 옛 키를 비우고 나간 사람은 안내한다', async () => {
  view.roles = [entry('dev', [u(2, '리뷰봇')]), entry('old', [u(1, '김개발'), u(3, '박', false)], true)]
  const { user } = setup()
  const row = (await screen.findByText('old')).closest('li')!
  expect(within(row).getByText(/김개발/)).toBeInTheDocument()
  await user.selectOptions(within(row).getByRole('combobox', { name: 'old 옮길 역할' }), 'dev')
  await user.click(within(row).getByRole('button', { name: 'old 옮기기' }))
  await waitFor(() => expect(puts).toEqual([
    { kind: 'ROLE', key: 'dev', userIds: [2, 1], expectedUserIds: [2] },
    { kind: 'ROLE', key: 'old', userIds: [], expectedUserIds: [1, 3] },
  ]))
  expect(await screen.findByText('1명(박)은 프로젝트를 나가 옮기지 않았습니다')).toBeInTheDocument()
})

it.each([
  ['한 명을 뺐으면', [entry('old', [u(1, '김개발')], true)]],
  ['모두 비웠으면', []],
])('쓰이지 않는 지정 — 옮기기 전에 다른 사람이 옛 지정에서 %s 대상에 저장하지 않고 알린다(WP-3639)', async (_name, changed) => {
  view.roles = [entry('dev', []), entry('old', [u(1, '김개발'), u(2, '리뷰봇')], true)]
  const { user } = setup()
  const row = (await screen.findByText('old')).closest('li')!
  await user.selectOptions(within(row).getByRole('combobox', { name: 'old 옮길 역할' }), 'dev')
  view = { ...view, roles: [entry('dev', []), ...changed] }
  await user.click(within(row).getByRole('button', { name: 'old 옮기기' }))
  expect(await screen.findByText('그사이 담당 지정이 바뀌었습니다. 최신 담당을 확인한 뒤 다시 시도해 주세요.')).toBeInTheDocument()
  expect(puts).toEqual([])
})

it('쓰이지 않는 지정 — 대상에 옮긴 뒤 옛 지정을 비우지 못하면 이미 옮긴 것을 알린다(WP-3639)', async () => {
  view.roles = [entry('dev', []), entry('old', [u(1, '김개발')], true)]
  const { user } = setup()
  server.use(http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
    puts.push((await request.json()) as (typeof puts)[number])
    return puts.length === 1 ? HttpResponse.json(view) : HttpResponse.json({ status: 409, message: '그사이 바뀜' }, { status: 409 })
  }))
  const row = (await screen.findByText('old')).closest('li')!
  await user.selectOptions(within(row).getByRole('combobox', { name: 'old 옮길 역할' }), 'dev')
  await user.click(within(row).getByRole('button', { name: 'old 옮기기' }))
  expect(await screen.findByText('개발자 역할에는 이미 옮겼습니다 — old 지정은 남아 있습니다')).toBeInTheDocument()
})

it('쓰이지 않는 지정 — 옛 지정 비우기가 실패해도 남은 사람이 없으면 남아 있다고 하지 않고 나간 사람은 안내한다(WP-3639)', async () => {
  view.roles = [entry('dev', []), entry('old', [u(1, '김개발'), u(3, '박', false)], true)]
  const { user } = setup()
  server.use(http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
    puts.push((await request.json()) as (typeof puts)[number])
    if (puts.length === 1) return HttpResponse.json(view)
    // 비우기는 됐는데 응답만 잃었다
    view = { ...view, roles: [entry('dev', [u(1, '김개발')])] }
    return new HttpResponse(null, { status: 502 })
  }))
  const row = (await screen.findByText('old')).closest('li')!
  await user.selectOptions(within(row).getByRole('combobox', { name: 'old 옮길 역할' }), 'dev')
  await user.click(within(row).getByRole('button', { name: 'old 옮기기' }))
  expect(await screen.findByText('개발자 역할에는 이미 옮겼습니다')).toBeInTheDocument()
  expect(await screen.findByText('1명(박)은 프로젝트를 나가 옮기지 않았습니다')).toBeInTheDocument()
  expect(screen.queryByText(/지정은 남아 있습니다/)).not.toBeInTheDocument()
})

it('쓰이지 않는 지정 — 옛 지정 비우기도 다시 읽기도 실패하면 확인하지 못했다고 알린다(WP-3639)', async () => {
  view.roles = [entry('dev', []), entry('old', [u(1, '김개발')], true)]
  const { user } = setup()
  server.use(http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
    puts.push((await request.json()) as (typeof puts)[number])
    if (puts.length === 1) return HttpResponse.json(view)
    server.use(http.get('/api/v1/workflows/42/assignments', () => new HttpResponse(null, { status: 500 })))
    return new HttpResponse(null, { status: 500 })
  }))
  const row = (await screen.findByText('old')).closest('li')!
  await user.selectOptions(within(row).getByRole('combobox', { name: 'old 옮길 역할' }), 'dev')
  await user.click(within(row).getByRole('button', { name: 'old 옮기기' }))
  expect(await screen.findByText('개발자 역할에는 이미 옮겼습니다 — old 지정이 남았는지는 확인하지 못했습니다')).toBeInTheDocument()
})

/** 옮기기를 눌러 지정표를 다시 읽는 중에 멈춘 화면 — release 로 응답을 보낸다. */
const moveWhileReading = async () => {
  view.roles = [entry('dev', [u(2, '리뷰봇')]), entry('old', [u(1, '김개발')], true)]
  view.nodes = [entry('build', [u(3, '이기획')], true)]
  const r = setup()
  await r.user.click(await findHead(/개발자/))
  const row = (await screen.findByText('old')).closest('li')!
  await r.user.selectOptions(within(row).getByRole('combobox', { name: 'old 옮길 역할' }), 'dev')
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  server.use(http.get('/api/v1/workflows/42/assignments', async () => { await gate; return HttpResponse.json(view) }))
  await r.user.click(within(row).getByRole('button', { name: 'old 옮기기' }))
  return { ...r, release }
}

it('쓰이지 않는 지정 — 옮기기가 지정표를 다시 읽는 동안에도 지정 편집이 모두 꺼지고 끝나면 켜진다(WP-3639)', async () => {
  const { release } = await moveWhileReading()
  const names = ['old 지우기', 'old 옮기기', '개발 노드 지정 지우기', '리뷰봇 빼기', '+ 구성원']
  await waitFor(() => expect(screen.getByRole('button', { name: 'old 지우기' })).toBeDisabled())
  for (const name of names) expect(screen.getByRole('button', { name })).toBeDisabled()
  expect(puts).toEqual([])
  release()
  await waitFor(() => expect(puts).toHaveLength(2))
  await waitFor(() => { for (const name of names) expect(screen.getByRole('button', { name })).toBeEnabled() })
})

it('쓰이지 않는 지정 — 옮기기 전에 다시 읽던 조회가 거둬지면 읽지 못한 것으로 보고 저장하지 않는다(WP-3639)', async () => {
  const { release, queryClient } = await moveWhileReading()
  await waitFor(() => expect(queryClient.isFetching({ queryKey: workflowKeys.assignments(42) })).toBe(1))
  await queryClient.cancelQueries({ queryKey: workflowKeys.assignments(42) })
  expect(await screen.findByText('지정을 불러오지 못했습니다')).toBeInTheDocument()
  expect(puts).toEqual([])
  release()
})

it('쓰이지 않는 지정 — 지우기는 옛 키를 빈 목록으로 한 번 저장한다', async () => {
  view.roles = [entry('dev', []), entry('old', [u(1, '김개발')], true)]
  const { user } = setup()
  await user.click(await screen.findByRole('button', { name: 'old 지우기' }))
  await waitFor(() => expect(puts).toEqual([{ kind: 'ROLE', key: 'old', userIds: [], expectedUserIds: [1] }]))
})

it('쓰이지 않는 지정 — 노드 줄(직접 지정을 다른 방식으로 바꾼 노드)은 노드 이름으로 보이고 지우기만 있어 NODE 빈 목록으로 저장한다', async () => {
  view.nodes = [entry('build', [u(1, '김개발')], true)]
  const { user } = setup()
  const row = (await screen.findByText('노드 · 직접 지정 아님')).closest('li')!
  // 초안의 노드 이름(「개발」)으로 보이고 옮기기는 없다
  expect(within(row).getByText('개발')).toBeInTheDocument()
  expect(within(row).getByText('김개발')).toBeInTheDocument()
  expect(within(row).queryByRole('button', { name: /옮기기/ })).not.toBeInTheDocument()
  await user.click(within(row).getByRole('button', { name: '개발 노드 지정 지우기' }))
  await waitFor(() => expect(puts).toEqual([{ kind: 'NODE', key: 'build', userIds: [], expectedUserIds: [1] }]))
})

it('쓰이지 않는 지정 — 초안에서 지운 노드의 줄은 키로 보이고 읽기 전용이면 지우기가 꺼진다', async () => {
  view.nodes = [entry('gone', [u(1, '김개발')], true)]
  setup({ readOnly: true })
  const row = (await screen.findByText('노드 · 직접 지정 아님')).closest('li')!
  expect(within(row).getByText('gone')).toBeInTheDocument()
  expect(within(row).getByRole('button', { name: 'gone 노드 지정 지우기' })).toBeDisabled()
})

it('쓰이지 않는 지정 — 편집 중 초안에서 다시 직접 지정으로 돌린 노드의 줄은 보이지 않는다(곧 다시 쓰일 지정)', async () => {
  view.nodes = [entry('build', [u(1, '김개발')], true)]
  const local = YAML.replace('build: { type: agent_task, name: 개발, role: dev, ask: { role: asker } }', 'build: { type: agent_task, name: 개발, assign: direct, ask: { role: asker } }')
  setup({ yaml: local })
  await findHead(/개발자/)
  await waitFor(() => expect(gets).toBeGreaterThan(0))
  expect(screen.queryByText('노드 · 직접 지정 아님')).not.toBeInTheDocument()
})

it('쓰이지 않는 지정 — 지운 역할 키를 초안에서 다시 만들면 그 키는 쓰이지 않는 지정에 보이지 않고 다른 줄의 옮길 대상으로만 보인다(리뷰 후속)', async () => {
  // 서버는 저장된 초안 기준으로 dev 를 unused 로 주지만, 편집 중 초안에는 dev 가 다시 있다
  view.roles = [entry('dev', [u(1, '김개발')], true), entry('old', [u(3, '이기획')], true)]
  setup()
  const row = (await screen.findByText('old')).closest('li')!
  expect(screen.queryByRole('button', { name: 'dev 지우기' })).not.toBeInTheDocument()
  const options = within(within(row).getByRole('combobox', { name: 'old 옮길 역할' })).getAllByRole('option').map((o) => o.getAttribute('value'))
  expect(options).toContain('dev')
  expect(options).not.toContain('old')
})

it('쓰이지 않는 지정 — 저장 중에는 옮길 역할 고르기도 꺼진다(리뷰 후속)', async () => {
  view.roles = [entry('dev', []), entry('old', [u(1, '김개발')], true)]
  const { user } = setup({ opts: { putDelay: 300 } })
  const row = (await screen.findByText('old')).closest('li')!
  const select = within(row).getByRole('combobox', { name: 'old 옮길 역할' })
  expect(select).toBeEnabled()
  await user.click(within(row).getByRole('button', { name: 'old 지우기' }))
  await waitFor(() => expect(select).toBeDisabled())
  await waitFor(() => expect(puts).toHaveLength(1))
})

it('읽기 전용이면 「바로 반영 · 게시 불필요」 안내가 없다(리뷰 후속)', async () => {
  setup({ readOnly: true })
  await findHead(/개발자/)
  expect(screen.queryByText('바로 반영 · 게시 불필요')).not.toBeInTheDocument()
})
