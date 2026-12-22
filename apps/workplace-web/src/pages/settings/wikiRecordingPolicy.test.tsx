// 설정 › 앱 설정 › 노트 › 「회의 녹음」 구역 테스트(WP-3232) — 사용 켜기·엔진 없음 잠금·보관 기간 줄이기 확인.
// 서버는 MSW 목: PUT 본문을 puts 에, 미리보기 요청 수를 previews 에 모은다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import WikiSharingPage from '@/pages/admin/WikiSharingPage'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { RecordingPolicy } from '@/types/wikiRecording'

const ADMIN = { isAdmin: true, hasRole: (r: string) => r === 'ADMIN' }
const READY: RecordingPolicy = { enabled: false, retentionDays: 90, engineName: 'http', engineHost: 'stt.example.internal' }

/** 정책 서버 — 저장하면 다음 GET 에 반영되고, delay 로 첫 조회를 늦출 수 있다. */
function policyServer(init: RecordingPolicy = READY, opts: { expiringNow?: number; delayMs?: number } = {}) {
  const state = { ...init }
  const puts: unknown[] = []
  const previews: (string | null)[] = []
  const handlers = [
    http.get('/api/v1/admin/wiki/shares', () => HttpResponse.json([])),
    http.get('/api/v1/admin/wiki/share-policy', () => HttpResponse.json({ externalShareEnabled: true })),
    http.get('/api/v1/admin/wiki/recording-policy', async () => {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
      return HttpResponse.json(state)
    }),
    http.get('/api/v1/admin/wiki/recording-policy/preview', ({ request }) => {
      previews.push(new URL(request.url).searchParams.get('retentionDays'))
      return HttpResponse.json({ expiringNow: opts.expiringNow ?? 0 })
    }),
    http.put('/api/v1/admin/wiki/recording-policy', async ({ request }) => {
      const body = (await request.json()) as { enabled: boolean; retentionDays: RecordingPolicy['retentionDays'] }
      puts.push(body)
      Object.assign(state, body)
      return HttpResponse.json(state)
    }),
  ]
  return { handlers, puts, previews }
}

function open(api: ReturnType<typeof policyServer>) {
  return renderScreen(<WikiSharingPage />, { path: '/settings/apps/wiki', auth: ADMIN, handlers: api.handlers })
}

/** 보관 기간 선택을 열어 옵션을 고른다. */
async function pickRetention(user: ScreenUser, option: string) {
  await user.click(screen.getByRole('combobox', { name: '소리 보관 기간' }))
  await user.click(await screen.findByRole('option', { name: option }))
}

describe('회의 녹음 정책', () => {
  test('회의 녹음 구역을 보인다', async () => {
    const { user } = open(policyServer())
    expect(await screen.findByRole('heading', { name: '회의 녹음' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '회의 녹음 사용' })).toBeInTheDocument()
    const combo = screen.getByRole('combobox', { name: '소리 보관 기간' })
    await waitFor(() => expect(combo).toHaveTextContent('90일'))
    await user.click(combo)
    for (const label of ['30일', '90일', '1년', '계속 보관']) {
      expect(await screen.findByRole('option', { name: label })).toBeInTheDocument()
    }
  })

  test('켜기 전에 소리를 보내는 곳을 보인다', async () => {
    open(policyServer())
    expect(await screen.findByText('소리를 보내는 곳 · stt.example.internal')).toBeInTheDocument()
  })

  test('엔진이 없으면 스위치를 잠근다', async () => {
    open(policyServer({ enabled: false, retentionDays: 90, engineName: null, engineHost: null }))
    expect(await screen.findByText('음성 변환 서버 설정 필요')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '회의 녹음 사용' })).toBeDisabled()
  })

  test('엔진이 없어도 이미 켜져 있으면 끌 수 있다', async () => {
    const api = policyServer({ enabled: true, retentionDays: 90, engineName: null, engineHost: null })
    const { user } = open(api)
    const toggle = await screen.findByRole('switch', { name: '회의 녹음 사용' })
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    await waitFor(() => expect(api.puts).toEqual([{ enabled: false, retentionDays: 90 }]))
  })

  test('켜면 PUT 한다', async () => {
    const api = policyServer()
    const { user } = open(api)
    const toggle = await screen.findByRole('switch', { name: '회의 녹음 사용' })
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    await waitFor(() => expect(api.puts).toEqual([{ enabled: true, retentionDays: 90 }]))
  })

  test('보관 기간을 줄이면 지워질 개수를 확인받는다', async () => {
    const api = policyServer(READY, { expiringNow: 3 })
    const { user } = open(api)
    const combo = await screen.findByRole('combobox', { name: '소리 보관 기간' })
    await waitFor(() => expect(combo).toBeEnabled())
    await pickRetention(user, '30일')
    expect(await screen.findByText('녹음 3개의 소리가 지워집니다')).toBeInTheDocument()
    // 취소하면 저장하지 않는다.
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByText('녹음 3개의 소리가 지워집니다')).not.toBeInTheDocument())
    expect(api.puts).toHaveLength(0)
    // 다시 골라 확인하면 저장한다.
    await pickRetention(user, '30일')
    await user.click(await screen.findByRole('button', { name: '줄이기' }))
    await waitFor(() => expect(api.puts).toEqual([{ enabled: false, retentionDays: 30 }]))
  })

  test('지워질 것이 없으면 바로 저장한다', async () => {
    const api = policyServer(READY, { expiringNow: 0 })
    const { user } = open(api)
    const combo = await screen.findByRole('combobox', { name: '소리 보관 기간' })
    await waitFor(() => expect(combo).toBeEnabled())
    await pickRetention(user, '30일')
    await waitFor(() => expect(api.puts).toEqual([{ enabled: false, retentionDays: 30 }]))
    expect(screen.queryByText(/소리가 지워집니다/)).not.toBeInTheDocument()
  })

  test('늘리면 미리보기 없이 저장한다', async () => {
    const api = policyServer(READY, { expiringNow: 5 })
    const { user } = open(api)
    const combo = await screen.findByRole('combobox', { name: '소리 보관 기간' })
    await waitFor(() => expect(combo).toBeEnabled())
    await pickRetention(user, '계속 보관')
    await waitFor(() => expect(api.puts).toEqual([{ enabled: false, retentionDays: null }]))
    expect(api.previews).toHaveLength(0)
  })

  test('불러오기 전엔 잠근다', async () => {
    open(policyServer(READY, { delayMs: 400 }))
    expect(await screen.findByRole('switch', { name: '회의 녹음 사용' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: '소리 보관 기간' })).toBeDisabled()
    await waitFor(() => expect(screen.getByRole('switch', { name: '회의 녹음 사용' })).toBeEnabled())
  })
})
