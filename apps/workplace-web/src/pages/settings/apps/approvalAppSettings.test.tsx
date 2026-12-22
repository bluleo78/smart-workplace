// 설정 › 앱 설정 › 결재(ApprovalAppSettingsPage, WP-3192) — 양식 목록·사용 여부 스위치·문서 번호 접두 화면 테스트.
// 서버는 상태 있는 모킹 — 쓰기 요청은 calls 에 쌓이고 다음 GET 에 반영된다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { ApprovalForm, ApprovalSetting } from '@/types/approval'

import ApprovalAppSettingsPage from './ApprovalAppSettingsPage'

const FORMS = '/api/v1/admin/approval-forms'
const SETTING = '/api/v1/admin/approval-settings'

const form = (over: Partial<ApprovalForm>): ApprovalForm => ({
  id: 1, builtInCode: null, name: '양식', description: '', bodyTemplate: '', fields: [],
  defaultLine: { orgApprovers: true, steps: [] }, enabled: true, sortOrder: 0, version: 3, updatedAt: '2026-12-01T00:00:00Z', ...over,
})
const field = (key: string) => ({ key, label: key, type: 'TEXT' as const, required: false, options: [], help: '' })

type Opts = { holdRefetch?: boolean; echoPut?: boolean; settingGetStatus?: number; putStatus?: number; settingPutStatus?: number; formsStatus?: number; setting?: ApprovalSetting }

function approvalApi(opts: Opts = {}) {
  const forms = [
    form({ id: 1, builtInCode: 'LEAVE', name: '휴가 신청', fields: [field('a'), field('b'), field('c')] }),
    form({ id: 2, name: '지출 품의', fields: [field('x')], enabled: false, version: 5 }),
  ]
  const calls = { formPuts: [] as unknown[], settingPuts: [] as unknown[], formGets: 0 }
  let setting: ApprovalSetting = opts.setting ?? { docPrefix: null, effectivePrefix: 'APR' }
  const handlers = [
    http.get(FORMS, async () => {
      calls.formGets++
      // holdRefetch: 첫 조회 뒤 목록 재조회가 끝나지 않는다 — 재조회 전에 다시 누르는 경우를 만든다.
      if (opts.holdRefetch && calls.formGets > 1) await new Promise(() => {})
      return opts.formsStatus ? HttpResponse.json({ message: 'x' }, { status: opts.formsStatus }) : HttpResponse.json(forms)
    }),
    http.put(`${FORMS}/:id`, async ({ request, params }) => {
      // 본문은 한 번만 읽는다(읽은 뒤 clone 은 던진다) — 기록과 echoPut 이 같은 값을 쓴다.
      const body = (await request.json()) as { version: number; enabled: boolean }
      calls.formPuts.push({ id: Number(params.id), ...body })
      if (opts.putStatus) return HttpResponse.json({ message: '충돌' }, { status: opts.putStatus })
      // echoPut: 서버처럼 보낸 version 이 지금 값과 다르면 409, 같으면 version 을 올려 돌려준다.
      if (opts.echoPut) {
        const i = forms.findIndex((f) => f.id === Number(params.id))
        if (body.version !== forms[i].version) return HttpResponse.json({ message: '충돌' }, { status: 409 })
        forms[i] = { ...forms[i], enabled: body.enabled, version: forms[i].version + 1 }
        return HttpResponse.json(forms[i])
      }
      return HttpResponse.json(forms[0])
    }),
    http.get(SETTING, () => (opts.settingGetStatus ? HttpResponse.json({ message: 'x' }, { status: opts.settingGetStatus }) : HttpResponse.json(setting))),
    http.put(SETTING, async ({ request }) => {
      const body = (await request.json()) as { docPrefix: string | null }
      calls.settingPuts.push(body)
      if (opts.settingPutStatus) return HttpResponse.json({ message: '접두는 영문·숫자·한글·하이픈만 쓸 수 있습니다' }, { status: opts.settingPutStatus })
      setting = { docPrefix: body.docPrefix, effectivePrefix: body.docPrefix ?? 'APR' }
      return HttpResponse.json(setting)
    }),
  ]
  return { handlers, calls }
}

async function open(opts: Opts = {}) {
  const api = approvalApi(opts)
  const view = renderScreen(<ApprovalAppSettingsPage />, { path: '/settings/apps/approval', handlers: api.handlers })
  return { ...view, calls: api.calls }
}

test('양식 목록 — 기본 양식에 「기본」 배지와 칸 수, 이름 링크와 새 양식 링크', async () => {
  await open()
  const row1 = await screen.findByTestId('approval-form-row-1')
  expect(row1).toHaveTextContent('휴가 신청')
  expect(row1).toHaveTextContent('기본')
  expect(row1).toHaveTextContent('칸 3개')
  const row2 = screen.getByTestId('approval-form-row-2')
  expect(row2).not.toHaveTextContent('기본')
  expect(row2).toHaveTextContent('칸 1개')
  expect(within(row2).getByRole('link', { name: '지출 품의' })).toHaveAttribute('href', '/settings/apps/approval/forms/2')
  expect(screen.getByRole('link', { name: /새 양식/ })).toHaveAttribute('href', '/settings/apps/approval/forms/new')
  expect(screen.getByTestId('approval-form-enabled-1')).toBeChecked()
  expect(screen.getByTestId('approval-form-enabled-2')).not.toBeChecked()
})

test('스위치를 끄면 name·version·enabled 만 PUT 하고 목록을 다시 읽는다', async () => {
  const { user, calls } = await open()
  await screen.findByTestId('approval-form-row-1')
  const before = calls.formGets
  await user.click(screen.getByTestId('approval-form-enabled-1'))
  await waitFor(() => expect(calls.formPuts).toEqual([{ id: 1, name: '휴가 신청', version: 3, enabled: false }]))
  await waitFor(() => expect(calls.formGets).toBeGreaterThan(before))
})

test('스위치 PUT 이 409 면 안내 토스트를 띄우고 목록을 다시 읽어 스위치가 서버 값으로 돌아간다', async () => {
  const { user, calls } = await open({ putStatus: 409 })
  await screen.findByTestId('approval-form-row-1')
  const before = calls.formGets
  await user.click(screen.getByTestId('approval-form-enabled-1'))
  expect(await screen.findByText('다른 관리자가 먼저 고쳤습니다 — 새로 불러옵니다')).toBeInTheDocument()
  await waitFor(() => expect(calls.formGets).toBeGreaterThan(before))
  await waitFor(() => expect(screen.getByTestId('approval-form-enabled-1')).toBeChecked())
})

test('스위치를 잇달아 두 번 눌러도 두 번째 PUT 은 첫 응답의 version 을 실어 409 가 나지 않는다', async () => {
  const { user, calls } = await open({ echoPut: true, holdRefetch: true })
  await screen.findByTestId('approval-form-row-1')
  await user.click(screen.getByTestId('approval-form-enabled-1'))
  await waitFor(() => expect(screen.getByTestId('approval-form-enabled-1')).not.toBeDisabled())
  await waitFor(() => expect(screen.getByTestId('approval-form-enabled-1')).not.toBeChecked())
  await user.click(screen.getByTestId('approval-form-enabled-1'))
  await waitFor(() => expect(calls.formPuts).toHaveLength(2))
  expect(calls.formPuts).toEqual([
    { id: 1, name: '휴가 신청', version: 3, enabled: false },
    { id: 1, name: '휴가 신청', version: 4, enabled: true },
  ])
  await waitFor(() => expect(screen.getByTestId('approval-form-enabled-1')).toBeChecked())
  expect(screen.queryByText('다른 관리자가 먼저 고쳤습니다 — 새로 불러옵니다')).not.toBeInTheDocument()
})

test('목록에서 스위치를 눌러도 양식 단건 캐시를 새로 만들지 않는다', async () => {
  const { user, calls, queryClient } = await open({ echoPut: true })
  await screen.findByTestId('approval-form-row-1')
  await user.click(screen.getByTestId('approval-form-enabled-1'))
  await waitFor(() => expect(calls.formPuts).toHaveLength(1))
  await waitFor(() => expect(screen.getByTestId('approval-form-enabled-1')).not.toBeChecked())
  expect(queryClient.getQueryCache().find({ queryKey: ['approvalAdmin', 'form', 1] })).toBeUndefined()
})

test('문서 번호 접두 — 저장하면 docPrefix 가 나가고, 비우면 null 과 기본 접두 안내', async () => {
  const { user, calls } = await open()
  const input = await screen.findByLabelText('문서 번호 접두')
  expect(input).toHaveAttribute('maxlength', '20')
  expect(await screen.findByText(/기본 접두/)).toHaveTextContent('APR')
  await user.type(input, 'ACME')
  expect(screen.getByTestId('approval-doc-prefix-preview')).toHaveTextContent(`ACME-${new Date().getFullYear()}-1`)
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.settingPuts).toEqual([{ docPrefix: 'ACME' }]))
  await waitFor(() => expect(input).toHaveValue('ACME'))
  await user.clear(input)
  await user.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(calls.settingPuts).toEqual([{ docPrefix: 'ACME' }, { docPrefix: null }]))
  expect(await screen.findByText(/기본 접두/)).toHaveTextContent('APR')
})

test('접두를 정해 둔 상태에서 비우면 지금 접두를 기본 접두로 보이지 않는다', async () => {
  // 서버 effectivePrefix 는 설정값이 있으면 그 값이다 — 비워도 돌아갈 기본 접두는 알 수 없다.
  const { user } = await open({ setting: { docPrefix: 'ACME', effectivePrefix: 'ACME' } })
  const input = await screen.findByLabelText('문서 번호 접두')
  await waitFor(() => expect(input).toHaveValue('ACME'))
  await user.clear(input)
  expect(await screen.findByText(/기본 접두/)).toHaveTextContent('회사 주소 이름 또는 DOC')
  expect(screen.getByText(/기본 접두/)).not.toHaveTextContent('ACME')
  expect(input).not.toHaveAttribute('placeholder', 'ACME')
  expect(screen.queryByTestId('approval-doc-prefix-preview')).not.toBeInTheDocument()
})

test('접두 저장이 400 이면 서버 메시지를 그대로 보인다', async () => {
  const { user } = await open({ settingPutStatus: 400 })
  const input = await screen.findByLabelText('문서 번호 접두')
  await user.type(input, 'A B')
  await user.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByText('접두는 영문·숫자·한글·하이픈만 쓸 수 있습니다')).toBeInTheDocument()
})

test('목록 조회가 실패하면 LoadErrorState', async () => {
  await open({ formsStatus: 500 })
  expect(await screen.findByTestId('approval-forms-error')).toBeInTheDocument()
})

test('접두 설정 조회가 실패하면 입력 대신 인라인 오류를 보인다', async () => {
  await open({ settingGetStatus: 500 })
  expect(await screen.findByTestId('approval-doc-prefix-error')).toBeInTheDocument()
})
