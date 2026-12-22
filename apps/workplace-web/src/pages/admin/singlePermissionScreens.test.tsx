// 단일 권한으로 여는 관리 화면(SSO·작업 관리·노트) — 비-ADMIN 페이지 테스트(WP-3109).
// 세 화면은 호출하는 API 가 모두 자기 권한 하나(sso:manage / issue_relation_type:manage / wiki_share:manage)라 코드 변경 없이 열린다 —
// 그 사실을 지킨다: 권한을 가진 비-ADMIN 이 화면을 열고 저장 요청(payload)이 나가며, 다른 관리 권한만 가진 사람은 「권한 없음」이다.
// 화면이 요구 권한 밖 API(/roles·/users 등)를 부르면 MSW 핸들러 부재로 실패하도록 해당 핸들러는 일부러 두지 않는다.
// renderPage 를 쓰는 이유: 라우트 가드(AdminRoute)·권한 조회·화면을 실제 앱 그대로 지나야 한다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { defaultRelationTypes } from '../../../e2e/factories/issueRelation.factory'

/** SSO 화면 조회·저장 — 저장 본문은 puts 에 쌓는다. */
function ssoHandlers(puts: unknown[]) {
  return [
    http.get('/api/v1/admin/sso', () =>
      HttpResponse.json({ available: true, enabled: false, adminConsentUrl: 'https://example.com/consent', passwordlessMemberCount: 0 }),
    ),
    http.put('/api/v1/admin/sso/enabled', async ({ request }) => {
      puts.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
  ]
}

/** 작업 관리 화면 조회·숨기기 저장. */
function workHandlers(puts: unknown[]) {
  const types = defaultRelationTypes().map((t) => ({ ...t, relationCount: 0, externalLinkCount: 0 }))
  return [
    http.get('/api/v1/admin/issue-relation-types', () => HttpResponse.json(types)),
    http.put('/api/v1/admin/issue-relation-types/:id/hidden', async ({ request, params }) => {
      puts.push({ id: Number(params.id), ...((await request.json()) as object) })
      return HttpResponse.json(types[0])
    }),
  ]
}

/** 노트 화면 조회·정책 저장 — 공유 목록은 비어 있어 끄기 확인 없이 바로 저장된다. */
function wikiHandlers(puts: unknown[]) {
  return [
    http.get('/api/v1/admin/wiki/shares', () => HttpResponse.json([])),
    http.get('/api/v1/admin/wiki/share-policy', () => HttpResponse.json({ externalShareEnabled: true })),
    http.get('/api/v1/admin/wiki/recording-policy', () => HttpResponse.json({ enabled: false, retentionDays: 90, engineName: null, engineHost: null })),
    http.put('/api/v1/admin/wiki/share-policy', async ({ request }) => {
      const body = (await request.json()) as { externalShareEnabled: boolean }
      puts.push(body)
      return HttpResponse.json(body)
    }),
  ]
}

describe('sso:manage 구성원', () => {
  test('SSO 화면을 열고 켜면 저장 요청이 나간다', async () => {
    const puts: unknown[] = []
    const { user } = renderPage('/settings/sso', { handlers: [myPermissionsHandler(['sso:manage']), ...ssoHandlers(puts)] })
    const toggle = await screen.findByRole('switch', { name: 'SSO 로그인 사용' }, { timeout: PAGE_LOAD_TIMEOUT })
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    await waitFor(() => expect(puts).toEqual([{ enabled: true }]))
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
  })

  test('다른 관리 권한만 가진 구성원은 「권한 없음」과 필요한 권한을 본다', async () => {
    renderPage('/settings/sso', { handlers: [myPermissionsHandler(['audit:read'])] })
    expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByText('필요한 권한: SSO 관리(sso:manage)')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'SSO 로그인 사용' })).not.toBeInTheDocument()
  })
})

describe('issue_relation_type:manage 구성원', () => {
  test('작업 관리 화면을 열고 유형을 숨기면 저장 요청이 나간다', async () => {
    const puts: unknown[] = []
    const { user } = renderPage('/settings/apps/work', {
      handlers: [myPermissionsHandler(['issue_relation_type:manage']), ...workHandlers(puts)],
    })
    const types = defaultRelationTypes().filter((t) => t.code !== 'BLOCKS')
    const target = types[0]
    await user.click(await screen.findByRole('button', { name: `${target.name} 숨기기` }, { timeout: PAGE_LOAD_TIMEOUT }))
    await waitFor(() => expect(puts).toEqual([{ id: target.id, hidden: true }]))
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
  })

  test('다른 관리 권한만 가진 구성원은 「권한 없음」을 본다', async () => {
    renderPage('/settings/apps/work', { handlers: [myPermissionsHandler(['sso:manage'])] })
    expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByText('필요한 권한: 작업 관리 설정(issue_relation_type:manage)')).toBeInTheDocument()
    expect(screen.queryByTestId('relation-type-add')).not.toBeInTheDocument()
  })
})

describe('wiki_share:manage 구성원', () => {
  test('노트 화면을 열고 외부 공유를 끄면 저장 요청이 나간다', async () => {
    const puts: unknown[] = []
    const { user } = renderPage('/settings/apps/wiki', { handlers: [myPermissionsHandler(['wiki_share:manage']), ...wikiHandlers(puts)] })
    const toggle = await screen.findByTestId('wiki-external-share-switch', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    await waitFor(() => expect(puts).toEqual([{ externalShareEnabled: false }]))
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
  })

  test('다른 관리 권한만 가진 구성원은 「권한 없음」을 본다', async () => {
    renderPage('/settings/apps/wiki', { handlers: [myPermissionsHandler(['issue_relation_type:manage'])] })
    expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByText('필요한 권한: 노트 공유 관리(wiki_share:manage)')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-external-share-switch')).not.toBeInTheDocument()
  })
})
