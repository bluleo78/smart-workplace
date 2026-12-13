// DeferredBody 컴포넌트 테스트(WP-2803) — 긴 본문은 첫 페인트 전 스켈레톤(편집 단추 없음), 마운트 뒤 본문·편집 단추.
// RTL render 는 effect·transition 을 act 안에서 flush 해 「지연 중」을 볼 수 없으므로 useDeferredMount 만 목으로 제어한다.
import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { DeferredBody } from './DeferredBody'

const deferred = vi.hoisted(() => ({ ready: false }))
// 실제 훅처럼 enabled=false(지연할 게 없다)면 곧바로 true, 아니면 테스트가 정한 ready.
vi.mock('@/hooks/useDeferredMount', () => ({ useDeferredMount: (enabled = true) => !enabled || deferred.ready }))
vi.mock('@/hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useApiBlobUrl', () => ({
  useApiBlobUrl: (path: string | null | undefined) => ({ url: path ? 'blob:fixed' : null, isError: false, blob: null }),
}))

type Props = Parameters<typeof DeferredBody>[0]

const LONG = `긴 본문 시작 ${'가'.repeat(2100)}`

function renderDeferred(props: Partial<Props> = {}) {
  const base: Props = { body: LONG, onSave: vi.fn(async () => true), disabled: false, projectKey: 'WP', issueNumber: 1, ...props }
  return renderWithProviders(<DeferredBody {...base} />)
}

describe('DeferredBody', () => {
  beforeEach(() => {
    deferred.ready = false
  })

  it('긴_본문은_지연_중_스켈레톤만_있고_편집_단추가_없다', () => {
    renderDeferred()
    const sk = screen.getByRole('status', { name: '본문 불러오는 중' })
    expect(sk).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText(/긴 본문 시작/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '본문 편집' })).not.toBeInTheDocument()
  })

  it('마운트_뒤에는_스켈레톤이_사라지고_본문과_편집_단추가_나온다', async () => {
    deferred.ready = false
    const view = renderDeferred()
    expect(screen.getByRole('status', { name: '본문 불러오는 중' })).toBeInTheDocument()
    deferred.ready = true
    view.rerender(<DeferredBody body={LONG} onSave={vi.fn(async () => true)} disabled={false} projectKey="WP" issueNumber={1} />)
    expect(screen.queryByRole('status', { name: '본문 불러오는 중' })).not.toBeInTheDocument()
    expect(await screen.findByText(/긴 본문 시작/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '본문 편집' })).toBeInTheDocument()
  })

  it('짧은_본문은_지연_없이_바로_본문과_편집_단추', () => {
    renderDeferred({ body: '짧은 본문' })
    expect(screen.queryByRole('status', { name: '본문 불러오는 중' })).not.toBeInTheDocument()
    expect(screen.getByText('짧은 본문')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '본문 편집' })).toBeInTheDocument()
  })

  it('빈_본문도_지연_없이_바로_그린다', () => {
    renderDeferred({ body: null })
    expect(screen.queryByRole('status', { name: '본문 불러오는 중' })).not.toBeInTheDocument()
  })
})
