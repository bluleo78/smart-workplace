// 결재 양식 관리 훅(WP-3192) — 양식 수정은 PUT 에 이름·version 을 싣고 성공 뒤 목록을 다시 받으며,
// 문서 번호 접두 저장은 빈 값을 null 로 보낸다(기본 접두로 되돌림).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { server } from '@/test/msw/server'
import type { ApprovalForm } from '@/types/approval'

import { useAdminApprovalForms, useUpdateApprovalForm, useUpdateApprovalSetting } from './useApprovalAdmin'

const form: ApprovalForm = {
  id: 7,
  builtInCode: null,
  name: '지출 결의서',
  description: '',
  bodyTemplate: '',
  fields: [],
  defaultLine: { orgApprovers: false, steps: [] },
  enabled: true,
  sortOrder: 0,
  version: 3,
  updatedAt: '2026-12-22T00:00:00Z',
}

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  return { qc, wrapper }
}

describe('useUpdateApprovalForm', () => {
  it('PUT /admin/approval-forms/7 에 이름·version 을 보내고 성공 뒤 목록을 다시 부른다', async () => {
    const bodies: unknown[] = []
    let listCalls = 0
    server.use(
      http.get('*/api/v1/admin/approval-forms', () => {
        listCalls += 1
        return HttpResponse.json([form])
      }),
      http.put('*/api/v1/admin/approval-forms/7', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ ...form, version: 4 })
      }),
    )
    const { wrapper } = setup()
    const list = renderHook(() => useAdminApprovalForms(), { wrapper })
    await waitFor(() => expect(list.result.current.data).toEqual([form]))
    const { result } = renderHook(() => useUpdateApprovalForm(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ id: 7, req: { name: '지출 결의서', version: 3 } })
    })
    expect(bodies).toEqual([{ name: '지출 결의서', version: 3 }])
    await waitFor(() => expect(listCalls).toBe(2))
  })
})

describe('useUpdateApprovalSetting', () => {
  it('접두를 비우면 PUT /admin/approval-settings 에 docPrefix null 을 보낸다', async () => {
    const bodies: unknown[] = []
    server.use(
      http.put('*/api/v1/admin/approval-settings', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ docPrefix: null, effectivePrefix: 'DOC' })
      }),
    )
    const { wrapper } = setup()
    const { result } = renderHook(() => useUpdateApprovalSetting(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ docPrefix: null })
    })
    expect(bodies).toEqual([{ docPrefix: null }])
  })
})
