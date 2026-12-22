// WP-3153: 저장한 마지막 위치가 아직 열리는지(ok·gone·error) 확인하는 함수 테스트 — MSW 로 실제 api 경로를 지나게 한다.
import { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { server } from '@/test/msw/server'

import { createSpace } from '../../e2e/factories/drive.factory'
import { mailAccount } from '../../e2e/factories/mail.factory'
import { createChannel, createDm } from '../../e2e/factories/messaging.factory'
import { createProject } from '../../e2e/factories/project.factory'
import { checkAppLastLocation } from './appLastLocationCheck'

/** 재시도를 끈 새 QueryClient — 테스트끼리 캐시가 섞이지 않게 한다. */
function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

const status = (code: number) => HttpResponse.json({ status: code, message: 'x' }, { status: code })

describe('checkAppLastLocation', () => {
  it.each([
    [200, 'ok'],
    [404, 'gone'],
    [403, 'gone'],
    [500, 'error'],
  ] as const)('프로젝트 상세 %i → %s', async (code, expected) => {
    server.use(
      http.get('/api/v1/projects/WP', () => (code === 200 ? HttpResponse.json(createProject({ key: 'WP' })) : status(code))),
    )
    expect(await checkAppLastLocation('/projects/WP/issues', newClient())).toBe(expected)
  })

  it('채널 200 → ok, 404 → gone', async () => {
    server.use(http.get('/api/v1/messaging/channels/7', () => HttpResponse.json(createChannel({ id: 7 }))))
    expect(await checkAppLastLocation('/chat/channels/7', newClient())).toBe('ok')
    server.use(http.get('/api/v1/messaging/channels/8', () => status(404)))
    expect(await checkAppLastLocation('/chat/channels/8', newClient())).toBe('gone')
  })

  it('DM 목록에 있으면 ok, 없으면 gone', async () => {
    server.use(http.get('/api/v1/messaging/dms', () => HttpResponse.json([createDm({ id: 34 })])))
    expect(await checkAppLastLocation('/chat/dms/34', newClient())).toBe('ok')
    expect(await checkAppLastLocation('/chat/dms/35', newClient())).toBe('gone')
  })

  it('메일 계정 목록에 있으면 ok, 없으면 gone', async () => {
    server.use(http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount({ id: 3 })])))
    expect(await checkAppLastLocation('/mail/3?box=5', newClient())).toBe('ok')
    expect(await checkAppLastLocation('/mail/4', newClient())).toBe('gone')
  })

  it('드라이브 공간·폴더 경로', async () => {
    server.use(
      http.get('/api/v1/drive/spaces/2', () => HttpResponse.json(createSpace({ id: 2 }))),
      http.get('/api/v1/drive/folders/10/path', () => HttpResponse.json([])),
      http.get('/api/v1/drive/folders/11/path', () => status(404)),
      http.get('/api/v1/drive/spaces/3', () => status(403)),
    )
    expect(await checkAppLastLocation('/drive/spaces/2?folderId=10', newClient())).toBe('ok')
    expect(await checkAppLastLocation('/drive/spaces/2', newClient())).toBe('ok')
    expect(await checkAppLastLocation('/drive/spaces/2?folderId=11', newClient())).toBe('gone')
    expect(await checkAppLastLocation('/drive/spaces/3', newClient())).toBe('gone')
  })

  it('확인할 것이 없는 경로는 요청 없이 ok', async () => {
    expect(await checkAppLastLocation('/issues', newClient())).toBe('ok')
    expect(await checkAppLastLocation('/drive/recent', newClient())).toBe('ok')
  })
})
