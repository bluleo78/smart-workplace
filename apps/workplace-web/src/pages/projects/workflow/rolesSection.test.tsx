// 서랍 「역할」 절(WP-2180) — 요약, 추가, 이름 바꾸기, 구성원 칩·고르기, 삭제 가드.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { readRoles } from './graphYaml'
import { RolesSection } from './RolesSection'

const members = [
  { userId: 1, username: 'kim', name: '김개발', kind: 'HUMAN', role: 'MEMBER', createdAt: null },
  { userId: 2, username: 'bot', name: '리뷰봇', kind: 'AGENT', role: 'MEMBER', createdAt: null },
  { userId: 3, username: 'lee', name: '이기획', kind: 'HUMAN', role: 'MEMBER', createdAt: null },
]
vi.mock('@/hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: members }) }))

const YAML = `schema: genia/workflow@1
name: 흐름
roles:
  dev: { name: 개발자, members: [kim, bot] }
  solo: { name: 혼자, members: [lee] }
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

function setup(readOnly = false) {
  const onChange = vi.fn()
  renderWithProviders(<RolesSection yaml={YAML} readOnly={readOnly} projectKey="WP" onChange={onChange} />)
  return onChange
}
const lastYaml = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as string
/** 펼침 머리 — 휴지통(「… 역할 삭제」)과 겹치지 않게 aria-expanded 단추 중에서 고른다 */
const expand = (title: RegExp) => userEvent.click(screen.getAllByRole('button', { name: title }).find((b) => b.hasAttribute('aria-expanded'))!)

beforeEach(() => vi.clearAllMocks())

it('접힌 요약에 이름과 구성원 수, 1명이면 그 사람의 표시 이름을 보인다', () => {
  setup()
  expect(screen.getByRole('button', { name: /개발자.*구성원 2명/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /혼자.*이기획/ })).toBeInTheDocument()
})

it('「+ 역할」은 새 역할을 더한다', async () => {
  const onChange = setup()
  await userEvent.click(screen.getByRole('button', { name: '+ 역할' }))
  const y = lastYaml(onChange)
  expect(readRoles(y).find((r) => r.key === 'role_1')?.name).toBe('새 역할')
})

it('이름을 고쳐 blur 하면 updateRole 결과를 올린다', async () => {
  const onChange = setup()
  await expand(/개발자/)
  const input = screen.getByRole('textbox', { name: '이름' })
  await userEvent.clear(input)
  await userEvent.type(input, '백엔드')
  await userEvent.tab()
  expect(readRoles(lastYaml(onChange)).find((r) => r.key === 'dev')?.name).toBe('백엔드')
})

it('이름을 비우고 blur 하면 이전 이름으로 되돌리고 YAML 은 안 바꾼다', async () => {
  const onChange = setup()
  await expand(/개발자/)
  const input = screen.getByRole('textbox', { name: '이름' })
  await userEvent.clear(input)
  await userEvent.tab()
  expect(onChange).not.toHaveBeenCalled()
  expect(input).toHaveValue('개발자')
})

it('칩 ✕ 는 구성원을 뺀다', async () => {
  const onChange = setup()
  await expand(/개발자/)
  await userEvent.click(screen.getByRole('button', { name: '김개발 빼기' }))
  expect(readRoles(lastYaml(onChange)).find((r) => r.key === 'dev')?.members).toEqual(['bot'])
})

it('「+ 구성원」은 이미 있는 사람을 빼고 보이며 고르면 더한다', async () => {
  const onChange = setup()
  await expand(/개발자/)
  await userEvent.click(screen.getByRole('button', { name: '+ 구성원' }))
  const list = screen.getByRole('listbox')
  expect(within(list).queryByText('김개발')).not.toBeInTheDocument()
  expect(within(list).queryByText('리뷰봇')).not.toBeInTheDocument()
  await userEvent.click(within(list).getByText('이기획'))
  expect(readRoles(lastYaml(onChange)).find((r) => r.key === 'dev')?.members).toEqual(['kim', 'bot', 'lee'])
})

it('쓰는 노드·시작 단계가 있는 역할은 휴지통이 꺼지고, 안 쓰면 지운다', async () => {
  const onChange = setup()
  expect(screen.getByRole('button', { name: '개발자 역할 삭제' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '시작역할 역할 삭제' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: '안 씀 역할 삭제' }))
  expect(readRoles(lastYaml(onChange)).map((r) => r.key)).not.toContain('idle')
})

it('펼치면 쓰는 노드 이름을 나열하고 없으면 「없음」', async () => {
  setup()
  await expand(/개발자/)
  expect(screen.getByText('개발', { selector: 'li' })).toBeInTheDocument()
  await expand(/안 씀/)
  expect(screen.getByText('없음')).toBeInTheDocument()
})

it('읽기 전용이면 입력과 단추가 꺼진다', async () => {
  setup(true)
  expect(screen.getByRole('button', { name: '+ 역할' })).toBeDisabled()
  await expand(/안 씀/)
  expect(screen.getByRole('textbox', { name: '이름' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '+ 구성원' })).toBeDisabled()
})

it('YAML 구성원 username 은 대소문자 구분 없이 구성원과 맞춘다(표시 이름·후보 제외)', async () => {
  const yaml = `schema: genia/workflow@1
roles:
  mix: { name: 섞음, members: [Lee, KIM] }
nodes:
  start: { type: start, name: 시작 }
`
  renderWithProviders(<RolesSection yaml={yaml} readOnly={false} projectKey="WP" onChange={vi.fn()} />)
  await expand(/섞음/)
  expect(screen.getByText('이기획')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: '+ 구성원' }))
  const list = screen.getByRole('listbox')
  expect(within(list).queryByText('이기획')).not.toBeInTheDocument()
  expect(within(list).queryByText('김개발')).not.toBeInTheDocument()
  expect(within(list).getByText('리뷰봇')).toBeInTheDocument()
})

it('꺼진 휴지통 안내 — 노드가 쓰면 「쓰는 노드」 문구', async () => {
  setup()
  await userEvent.hover(screen.getByRole('button', { name: '개발자 역할 삭제' }).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('쓰는 노드가 있어 삭제할 수 없습니다')
})

it('꺼진 휴지통 안내 — 질문 역할(ask.role)로만 쓰면 질문 역할 문구', async () => {
  setup()
  await userEvent.hover(screen.getByRole('button', { name: '질문자 역할 삭제' }).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('질문 역할로 쓰고 있어 삭제할 수 없습니다')
})

it('꺼진 휴지통 안내 — 질문 역할과 시작 조건에 함께 쓰면 질문 역할까지 말한다', async () => {
  setup()
  await userEvent.hover(screen.getByRole('button', { name: '겸용 역할 삭제' }).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('질문 역할·시작 조건·담당 바꾸기에서 쓰고 있어 삭제할 수 없습니다')
})

it('꺼진 휴지통 안내 — 시작 단계에서만 쓰면 시작 조건 문구', async () => {
  setup()
  await userEvent.hover(screen.getByRole('button', { name: '시작역할 역할 삭제' }).parentElement!)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('시작 조건·담당 바꾸기에서 쓰고 있어 삭제할 수 없습니다')
})
