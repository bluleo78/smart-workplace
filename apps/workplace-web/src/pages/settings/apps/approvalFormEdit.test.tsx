// 결재 양식 만들기·고치기 화면(ApprovalFormEditPage, WP-3192) 테스트.
// 서버는 상태 없는 모킹 — 쓰기 요청 본문은 calls 에 쌓아 payload 를 비교한다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { ApprovalFieldType, ApprovalForm, ApprovalFormField, ApprovalFormRequest } from '@/types/approval'

import ApprovalFormEditPage from './ApprovalFormEditPage'

/** 테스트가 받는 저장 요청 — 화면은 항상 fields 를 싣는다. */
type SavedRequest = ApprovalFormRequest & { fields: ApprovalFormField[] }

const FORMS = '/api/v1/admin/approval-forms'
const MEMBERS = '/api/v1/members'

const f = (key: string, label: string, type: ApprovalFieldType = 'TEXT') => ({ key, label, type, required: false, options: [] as string[], help: '' })
const EXISTING: ApprovalForm = {
  id: 7, builtInCode: null, name: '출장 신청', description: '설명', bodyTemplate: '본문',
  fields: [f('field_1', '목적'), f('field_2', '기간', 'DATE_RANGE'), f('field_3', '비용', 'MONEY')],
  defaultLine: { orgApprovers: true, steps: [{ kind: 'APPROVAL', userId: 11 }] },
  enabled: true, sortOrder: 0, version: 4, updatedAt: '2026-12-01T00:00:00Z',
}
const MEMBER = (userId: number, name: string) => ({
  userId, username: 'u' + userId, name, email: null, title: null, kind: 'HUMAN', active: true, membershipRole: 'MEMBER', membershipStatus: 'ACTIVE', department: null,
})
const PEOPLE = [MEMBER(11, '김결재'), MEMBER(12, '이합의')]

type Opts = { putStatus?: number; postStatus?: number; getStatus?: number; rereadStatus?: number; reread?: ApprovalForm }

function setup(path: string, opts: Opts = {}) {
  const calls = { posts: [] as SavedRequest[], puts: [] as SavedRequest[], gets: 0 }
  const handlers = [
    http.get(FORMS + '/:id', () => {
      calls.gets++
      if (opts.getStatus) return HttpResponse.json({ message: '없음' }, { status: opts.getStatus })
      // rereadStatus: 첫 조회는 성공, 다시 읽기(두 번째부터)는 그 상태로 실패한다.
      if (opts.rereadStatus && calls.gets > 1) return HttpResponse.json({ message: '서버 오류' }, { status: opts.rereadStatus })
      // 두 번째 조회부터는 서버가 바뀐 값(reread)을 돌려준다 — 저장 뒤·409 뒤 재조회를 흉내 낸다.
      return HttpResponse.json(calls.gets > 1 && opts.reread ? opts.reread : EXISTING)
    }),
    http.get(FORMS, () => HttpResponse.json([EXISTING])),
    http.post(FORMS, async ({ request }) => {
      calls.posts.push((await request.json()) as SavedRequest)
      if (opts.postStatus) return HttpResponse.json({ message: '이름이 너무 깁니다' }, { status: opts.postStatus })
      return HttpResponse.json({ ...EXISTING, id: 99 })
    }),
    http.put(FORMS + '/:id', async ({ request }) => {
      calls.puts.push((await request.json()) as SavedRequest)
      if (opts.putStatus === 400) return HttpResponse.json({ message: '칸 이름이 올바르지 않습니다' }, { status: 400 })
      if (opts.putStatus) return HttpResponse.json({ message: '충돌' }, { status: opts.putStatus })
      return HttpResponse.json(EXISTING)
    }),
    http.get(MEMBERS, () => HttpResponse.json({ content: PEOPLE, page: 0, size: 100, totalElements: 2, totalPages: 1 })),
    http.get('/api/v1/admin/approval-settings', () => HttpResponse.json({ docPrefix: null, effectivePrefix: 'APR' })),
  ]
  const view = renderScreen(
    <Routes>
      <Route path="/settings/apps/approval/forms/new" element={<ApprovalFormEditPage />} />
      <Route path="/settings/apps/approval/forms/:id" element={<ApprovalFormEditPage />} />
      <Route path="/settings/apps/approval" element={<p>목록 화면</p>} />
    </Routes>,
    { path, handlers },
  )
  return { ...view, calls }
}

test('도움말 대상은 approval-app.edit — 화면 help 와 섹션 data-help 모두', async () => {
  const { container } = setup('/settings/apps/approval/forms/new')
  await screen.findByLabelText('이름')
  const helps = Array.from(container.querySelectorAll('[data-help]')).map((el) => el.getAttribute('data-help'))
  expect(helps.length).toBeGreaterThanOrEqual(3)
  expect(new Set(helps)).toEqual(new Set(['approval-app.edit']))
})

test('저장 검사 오류가 나면 오류 안내로 스크롤하고 토스트로도 알린다', async () => {
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView')
  const { user } = setup('/settings/apps/approval/forms/new')
  await screen.findByLabelText('이름')
  await user.click(screen.getByRole('button', { name: '저장' }))
  const alert = await screen.findByTestId('approval-form-error-message')
  await waitFor(() => expect(spy.mock.contexts).toContain(alert))
  expect(await screen.findAllByText(alert.textContent ?? '')).toHaveLength(2)
  spy.mockRestore()
})

test('서버 400 이어도 오류 안내로 스크롤한다', async () => {
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView')
  const { user } = setup('/settings/apps/approval/forms/7', { putStatus: 400 })
  await user.clear(await screen.findByLabelText('이름'))
  await user.type(screen.getByLabelText('이름'), '출장')
  await user.click(screen.getByRole('button', { name: '저장' }))
  const alert = await screen.findByTestId('approval-form-error-message')
  expect(alert).toHaveTextContent('칸 이름이 올바르지 않습니다')
  await waitFor(() => expect(spy.mock.contexts).toContain(alert))
  spy.mockRestore()
})

const ALL_TYPES: ApprovalFieldType[] = ['TEXT', 'TEXTAREA', 'NUMBER', 'MONEY', 'DATE', 'DATE_RANGE', 'SELECT', 'USER']

test('새 양식 — 칸 8종을 더해 저장하면 추가한 순서·서로 다른 key 로 POST 하고 목록으로 간다', async () => {
  const { user, calls, location } = setup('/settings/apps/approval/forms/new')
  await user.type(await screen.findByLabelText('이름'), '새 양식')
  for (let i = 0; i < ALL_TYPES.length; i++) {
    await user.click(screen.getByRole('button', { name: '칸 추가' }))
    await user.type(screen.getByLabelText(`${i + 1}번째 칸 이름`), '칸' + (i + 1))
    await user.selectOptions(screen.getByLabelText(`${i + 1}번째 칸 종류`), ALL_TYPES[i])
    if (ALL_TYPES[i] === 'SELECT') await user.type(screen.getByLabelText(`${i + 1}번째 칸 선택지`), '가')
  }
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.posts).toHaveLength(1))
  expect(calls.posts[0].fields.map((x: ApprovalFormField) => x.type)).toEqual(ALL_TYPES)
  const keys = calls.posts[0].fields.map((x: ApprovalFormField) => x.key)
  keys.forEach((k: string) => expect(k).toMatch(/^field_[a-z0-9]+$/))
  expect(new Set(keys).size).toBe(8)
  expect('version' in calls.posts[0]).toBe(false)
  await waitFor(() => expect(location()).toBe('/settings/apps/approval'))
})

test('길이 제한 — 이름 100·설명 500·본문 20000·칸 이름 50·도움말 200', async () => {
  const { user } = setup('/settings/apps/approval/forms/new')
  expect(await screen.findByLabelText('이름')).toHaveAttribute('maxlength', '100')
  expect(screen.getByLabelText('설명')).toHaveAttribute('maxlength', '500')
  expect(screen.getByLabelText('본문 서식')).toHaveAttribute('maxlength', '20000')
  await user.click(screen.getByRole('button', { name: '칸 추가' }))
  expect(screen.getByLabelText('1번째 칸 이름')).toHaveAttribute('maxlength', '50')
  expect(screen.getByLabelText('1번째 칸 도움말')).toHaveAttribute('maxlength', '200')
})

test('고치기 — 기존 값이 채워지고 2번째 칸을 위로 올려 저장하면 PUT 순서가 바뀌고 version 이 실린다', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/7')
  expect(await screen.findByLabelText('이름')).toHaveValue('출장 신청')
  expect(screen.getByLabelText('1번째 칸 이름')).toHaveValue('목적')
  await user.click(screen.getByRole('button', { name: '2번째 칸 위로' }))
  expect(screen.getByLabelText('1번째 칸 이름')).toHaveValue('기간')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.puts).toHaveLength(1))
  expect(calls.puts[0].fields.map((x: ApprovalFormField) => x.key)).toEqual(['field_2', 'field_1', 'field_3'])
  expect(calls.puts[0].version).toBe(4)
})

test('칸을 지우고 다시 더하면 남은 칸과 key 가 겹치지 않는다', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/7')
  await screen.findByLabelText('이름')
  await user.click(screen.getByRole('button', { name: '2번째 칸 삭제' }))
  await user.click(screen.getByRole('button', { name: '칸 추가' }))
  await user.type(screen.getByLabelText('3번째 칸 이름'), '새칸')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.puts).toHaveLength(1))
    const keys = calls.puts[0].fields.map((x: ApprovalFormField) => x.key)
  expect(keys.slice(0, 2)).toEqual(['field_1', 'field_3'])
  // 지운 칸의 key(field_2)를 새 칸이 이어받지 않는다.
  expect(keys[2]).toMatch(/^field_[a-z0-9]+$/)
  expect(keys[2]).not.toBe('field_2')
})

test('선택 칸 — 줄바꿈으로 나눈 선택지가 options 배열로 나가고, 다른 종류로 바꾸면 []', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/new')
  await user.type(await screen.findByLabelText('이름'), 'x')
  await user.click(screen.getByRole('button', { name: '칸 추가' }))
  await user.type(screen.getByLabelText('1번째 칸 이름'), '구분')
  await user.selectOptions(screen.getByLabelText('1번째 칸 종류'), 'SELECT')
  await user.type(screen.getByLabelText('1번째 칸 선택지'), '가{Enter}나{Enter}다')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.posts).toHaveLength(1))
  expect(calls.posts[0].fields[0].options).toEqual(['가', '나', '다'])
})

test('선택 칸을 다른 종류로 바꾸면 options 가 [] 로 나간다', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/new')
  await user.type(await screen.findByLabelText('이름'), 'x')
  await user.click(screen.getByRole('button', { name: '칸 추가' }))
  await user.type(screen.getByLabelText('1번째 칸 이름'), '구분')
  await user.selectOptions(screen.getByLabelText('1번째 칸 종류'), 'SELECT')
  await user.type(screen.getByLabelText('1번째 칸 선택지'), '가')
  await user.selectOptions(screen.getByLabelText('1번째 칸 종류'), 'TEXT')
  expect(screen.queryByLabelText('1번째 칸 선택지')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.posts).toHaveLength(1))
  expect(calls.posts[0].fields[0]).toMatchObject({ type: 'TEXT', options: [] })
})

test('고정 단계에 사람을 안 고르고 저장하면 오류 문구만 보이고 요청은 없다', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/new')
  await user.type(await screen.findByLabelText('이름'), 'x')
  await user.click(screen.getByRole('button', { name: '단계 추가' }))
  await user.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByText('1번째 결재선 단계의 사람을 골라 주세요')).toBeInTheDocument()
  expect(calls.posts).toHaveLength(0)
})

// 문구의 번호는 참조를 세지 않는데 줄에는 번호가 보이지 않는다 — 그 줄의 단추로 데려가야 찾을 수 있다(WP-3399).
test('참조 뒤의 단계에 사람이 빠졌으면 초점이 그 단계의 「사람 고르기」로 간다', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/new')
  await user.type(await screen.findByLabelText('이름'), 'x')
  await user.click(screen.getByRole('button', { name: '단계 추가' }))
  await user.selectOptions(screen.getByLabelText('1번째 단계 종류'), 'REFERENCE')
  await user.click(screen.getByRole('button', { name: '사람 고르기' }))
  await user.click(await screen.findByTestId('member-search-row-12'))
  await user.click(screen.getByRole('button', { name: '단계 추가' }))
  await user.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByTestId('approval-form-error-message')).toHaveTextContent('1번째 결재선 단계의 사람을 골라 주세요')
  expect(within(screen.getByTestId('approval-step-1')).getByRole('button', { name: '사람 고르기' })).toHaveFocus()
  expect(calls.posts).toHaveLength(0)
})

test('사람을 골라 저장하면 defaultLine.steps 가 나가고, 조직 결재자 해제는 false', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/new')
  await user.type(await screen.findByLabelText('이름'), 'x')
  await user.click(screen.getByRole('button', { name: '단계 추가' }))
  await user.selectOptions(screen.getByLabelText('1번째 단계 종류'), 'AGREEMENT')
  await user.click(within(screen.getByTestId('approval-step-0')).getByRole('button', { name: '사람 고르기' }))
  await user.click(await screen.findByTestId('member-search-row-12'))
  expect(within(screen.getByTestId('approval-step-0')).getByText('이합의')).toBeInTheDocument()
  await user.click(screen.getByRole('checkbox', { name: '조직 결재자를 자동으로 넣기' }))
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.posts).toHaveLength(1))
  expect(calls.posts[0].defaultLine).toEqual({ orgApprovers: false, steps: [{ kind: 'AGREEMENT', userId: 12 }] })
})

test('기존 단계의 사람 이름을 구성원 디렉터리에서 풀어 보인다', async () => {
  setup('/settings/apps/approval/forms/7')
  const row = await screen.findByTestId('approval-step-0')
  expect(await within(row).findByText('김결재')).toBeInTheDocument()
})

test('PUT 409 면 안내 토스트 뒤 단건을 다시 읽는다', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/7', { putStatus: 409 })
  await screen.findByLabelText('이름')
  const before = calls.gets
  await user.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByText('다른 관리자가 먼저 고쳤습니다 — 새로 불러옵니다')).toBeInTheDocument()
  await waitFor(() => expect(calls.gets).toBeGreaterThan(before))
})

test('저장 뒤 단건 재조회가 새 version 을 돌려줘도 목록으로 간다(편집기가 다시 마운트되지 않는다)', async () => {
  const { user, calls, location } = setup('/settings/apps/approval/forms/7', { reread: { ...EXISTING, version: 5 } })
  await screen.findByLabelText('이름')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.puts).toHaveLength(1))
  await waitFor(() => expect(location()).toBe('/settings/apps/approval'))
})

test('PUT 409 뒤에는 다시 읽은 서버 값으로 초안이 바뀐다', async () => {
  const { user } = setup('/settings/apps/approval/forms/7', { putStatus: 409, reread: { ...EXISTING, name: '서버가 바꾼 이름', version: 5 } })
  await user.type(await screen.findByLabelText('이름'), ' 내 편집')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue('서버가 바꾼 이름'))
})

test('PUT 409 뒤 다시 읽기가 실패하면 고친 내용을 그대로 두고 오류를 알린다', async () => {
  const { user, calls } = setup('/settings/apps/approval/forms/7', { putStatus: 409, rereadStatus: 400 })
  await user.click(await screen.findByLabelText('이름'))
  await user.keyboard('{End}')
  await user.paste(' 내 편집')
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.gets).toBeGreaterThan(1))
  expect(await screen.findByText('양식을 다시 불러오지 못했습니다 — 고친 내용은 그대로 두었습니다')).toBeInTheDocument()
  expect(screen.getByLabelText('이름')).toHaveValue(EXISTING.name + ' 내 편집')
})

test('숫자가 아닌 id 는 요청 없이 「양식을 찾을 수 없습니다」를 보인다', async () => {
  const { calls } = setup('/settings/apps/approval/forms/abc')
  expect(await screen.findByTestId('approval-form-not-found')).toHaveTextContent('양식을 찾을 수 없습니다')
  expect(calls.gets).toBe(0)
})

test('PUT 400 이면 서버 메시지를 폼 위에 그대로 보인다', async () => {
  const { user } = setup('/settings/apps/approval/forms/7', { putStatus: 400 })
  await screen.findByLabelText('이름')
  await user.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByText('칸 이름이 올바르지 않습니다')).toBeInTheDocument()
})

test('없는 양식(404)은 「양식을 찾을 수 없습니다」와 목록 링크', async () => {
  setup('/settings/apps/approval/forms/404', { getStatus: 404 })
  expect(await screen.findByText('양식을 찾을 수 없습니다')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /목록으로/ })).toHaveAttribute('href', '/settings/apps/approval')
})
