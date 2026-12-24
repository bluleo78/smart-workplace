// 기안 저장 훅(WP-3193) 테스트 — 만들기·고치기·상신의 요청 순서와 본문, 상신 실패 때도 만든 문서를 알리는지.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AuthContext } from '@/hooks/auth-context-value'
import { readRecentForms } from '@/lib/approval/recentForms'
import { createApprovalDocument } from '@/test/kits/approval/factories'
import { memoryStorage } from '@/test/memoryStorage'
import { server } from '@/test/msw/server'
import { testAuthValue } from '@/test/renderWithProviders'

import { approvalKeys } from './approvalKeys'
import { useSaveApproval } from './useApprovalCompose'

const draft = createApprovalDocument({ id: 5, status: 'DRAFT', version: 3 })

/** 요청을 순서대로 모으는 핸들러 — submitStatus·updateStatus 로 상신·고치기 실패를 만든다. */
function setup(submitStatus = 200, updateStatus = 200) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const record = async (request: Request) => {
    calls.push({ method: request.method, path: new URL(request.url).pathname, body: await request.json() })
  }
  server.use(
    http.post('/api/v1/approval/documents', async ({ request }) => {
      await record(request)
      return HttpResponse.json(draft, { status: 201 })
    }),
    http.put('/api/v1/approval/documents/5', async ({ request }) => {
      await record(request)
      return HttpResponse.json(draft, { status: updateStatus })
    }),
    http.post('/api/v1/approval/documents/5/submit', async ({ request }) => {
      await record(request)
      return HttpResponse.json(draft, { status: submitStatus })
    }),
  )
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={testAuthValue}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  )
  const { result } = renderHook(() => useSaveApproval(), { wrapper })
  return { calls, invalidate, save: result.current.mutateAsync }
}

const req = { formId: 1, title: '제목' }
const summary = (calls: { method: string; path: string }[]) => calls.map((c) => `${c.method} ${c.path}`)

describe('useSaveApproval', () => {
  it('새 기안의 임시 저장은 만들기 한 번이고 onSaved 를 부른다', async () => {
    const { calls, invalidate, save } = setup()
    const onSaved = vi.fn()
    await save({ saved: null, req, submit: false, onSaved })
    expect(summary(calls)).toEqual(['POST /api/v1/approval/documents'])
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 5, version: 3 }))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: approvalKeys.all })
  })

  it('새 기안의 상신이 막혀도 만든 문서는 onSaved 로 알리고 캐시를 무효화한다', async () => {
    const { calls, invalidate, save } = setup(400)
    const onSaved = vi.fn()
    await expect(save({ saved: null, req, submit: true, onSaved })).rejects.toThrow()
    expect(summary(calls)).toEqual(['POST /api/v1/approval/documents', 'POST /api/v1/approval/documents/5/submit'])
    expect(calls[1].body).toEqual({ ...req, version: 3 })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: approvalKeys.all })
  })

  it.each([
    [false, 'PUT /api/v1/approval/documents/5'],
    [true, 'POST /api/v1/approval/documents/5/submit'],
  ])('저장된 문서는 한 번만 보낸다(submit=%s)', async (submit, expected) => {
    const { calls, save } = setup()
    const onSaved = vi.fn()
    await save({ saved: { id: 5, version: 2 }, req, submit, onSaved })
    expect(summary(calls)).toEqual([expected])
    expect(calls[0].body).toEqual({ ...req, version: 2 })
    expect(onSaved).not.toHaveBeenCalled()
  })
})

describe('useSaveApproval 의 최근 쓴 양식 기록(WP-3399)', () => {
  const owner = { userId: 1, tenantId: 1 }
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
  })

  it('새 기안을 만들면 기록한다', async () => {
    const { save } = setup()
    await save({ saved: null, req, submit: false, onSaved: vi.fn() })
    expect(readRecentForms(owner)).toEqual([1])
  })

  it('만들기가 되고 상신만 막혀도 저장된 것이라 기록한다', async () => {
    const { save } = setup(400)
    await expect(save({ saved: null, req, submit: true, onSaved: vi.fn() })).rejects.toThrow()
    expect(readRecentForms(owner)).toEqual([1])
  })

  it.each([false, true])('저장된 문서의 고치기·상신이 되면 기록한다(submit=%s)', async (submit) => {
    const { save } = setup()
    await save({ saved: { id: 5, version: 2 }, req, submit, onSaved: vi.fn() })
    expect(readRecentForms(owner)).toEqual([1])
  })

  it.each([false, true])('저장된 문서의 고치기·상신이 409 면 기록하지 않는다(submit=%s)', async (submit) => {
    const { save } = setup(409, 409)
    await expect(save({ saved: { id: 5, version: 2 }, req, submit, onSaved: vi.fn() })).rejects.toThrow()
    expect(readRecentForms(owner)).toEqual([])
  })
})
