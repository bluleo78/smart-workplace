// 설정 › AI 비서(AssistantSettingsPage) 상단 — 화면 컴포넌트 테스트(WP-971, WP-995).
// 화면 제목(#651)·매뉴얼 도움말 참고(WP-1508)·「AI에게 묻기」가 입력창 문구를 채워 AI 를 엶(WP-414), 추천 질문 스위치(개인 비서 없어도 보임)와
// 추천 모델 선택(자동 라벨·모델 고르기·자동으로 되돌리기·직접 입력 접두, 관리자 공통 비서 상세)의 저장 payload(WP-139)는
// 브라우저 없이 판정되므로 e2e/pages/settings/ai-suggestion-settings.spec.ts·settings-layout.spec.ts 에서 옮겼다.
// 메모리 카드는 aiMemoryCard.test.tsx, 공용 메모리 탭은 shared/sharedMemory.test.tsx 가 본다. 화면 배선(@wiring)은 ai-memory-settings.spec.ts 에 남는다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { AgentConnectionSection } from '@/pages/admin/components/AgentConnectionSection'
import { PersonalAssistantSection } from '@/pages/profile/PersonalAssistantSection'
import { currentScreenContext, withScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { expectHelpTarget } from '@/test/kits/help/expectHelpTarget'
import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

import AssistantSettingsPage from './AssistantSettingsPage'
import { aiMemoriesApi, aiPreferencesApi, memoryChangesApi, memoryItem } from './memoryTestkit-b7'
import { withAssistant } from './testkit-b7'

const status = (over: Record<string, unknown> = {}) => ({
  configured: true, tokenLabel: null, tokenLastUsedAt: null, model: 'claude-sonnet-5-5', thinkingDepth: 'HIGH',
  name: null, provider: 'anthropic', baseUrl: null, suggestionModel: null, suggestionModelAuto: 'claude-haiku-5-5', ...over,
})
const NO_ASSISTANT = { ...status(), configured: false, provider: null, model: null, suggestionModelAuto: null }

/** 개인 비서 상태·모델 목록·설정 저장(PUT 본문은 puts 에). */
function assistantApi(s: Record<string, unknown>, models: Array<{ id: string; label: string }> = []) {
  const puts: unknown[] = []
  return {
    puts,
    handlers: [
      http.get('/api/v1/users/me/assistant', () => HttpResponse.json(s)),
      http.get('/api/v1/users/me/assistant/models', () => HttpResponse.json({ provider: s.provider ?? 'anthropic', models })),
      http.put('/api/v1/users/me/assistant/settings', async ({ request }) => {
        puts.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  }
}

describe('AI 비서 화면', () => {
  /** 화면 전체(개인 비서 없음·빈 메모리)를 띄운다 — 「AI에게 묻기」를 보려고 AI Provider 로 감싼다. */
  async function openPage() {
    const prefs = aiPreferencesApi(true)
    const view = renderScreen(withAssistant(<AssistantSettingsPage />), {
      path: '/settings/assistant',
      handlers: [...assistantApi(NO_ASSISTANT).handlers, ...prefs.handlers, ...aiMemoriesApi([]).handlers, ...memoryChangesApi([], 0).handlers, ...shellHandlers],
    })
    await screen.findByTestId('ai-memory-empty')
    return { ...view, prefs }
  }

  // 페이지 제목은 사이드바 메뉴 라벨과 같다(#651). WP-1508 — 칸·대화상자가 매뉴얼 도움말 절로 이어진다.
  test('제목이 「AI 비서」이고 칸·대화상자가 맞는 도움말 절로 이어진다 (#651·WP-1508)', async () => {
    const { user } = await openPage()
    expect(screen.getByTestId('page-header')).toHaveTextContent('AI 비서')
    expectHelpTarget(screen.getByRole('heading', { level: 2, name: '개인 비서' }), 'assistant.personal')
    expectHelpTarget(screen.getByRole('heading', { level: 2, name: '추천 질문' }), 'assistant.suggestions')
    expectHelpTarget(screen.getByRole('heading', { level: 2, name: '메모리' }), 'assistant.memory')
    expectHelpTarget(screen.getByTestId('ai-memory-tab-shared'), 'assistant.memory.shared')
    // 공용 메모리 탭을 열면 그 탭 내용도 같은 절이다.
    await user.click(screen.getByTestId('ai-memory-tab-shared'))
    await waitFor(() => expect(screen.getByTestId('ai-memory-tab-shared')).toHaveAttribute('data-state', 'active'))
    const panel = document.querySelector('[role="tabpanel"][data-state="active"]')!
    expectHelpTarget(panel, 'assistant.memory.shared')
  })

  test('모두 지우기 단추와 확인 창이 메모리 모두 지우기 절로 이어진다 (WP-1508)', async () => {
    const prefs = aiPreferencesApi(true)
    const { user } = renderScreen(withAssistant(<AssistantSettingsPage />), {
      path: '/settings/assistant',
      handlers: [
        ...assistantApi(NO_ASSISTANT).handlers,
        ...prefs.handlers,
        ...aiMemoriesApi([memoryItem(1)]).handlers,
        ...memoryChangesApi([], 0).handlers,
      ],
    })
    const clear = await screen.findByTestId('ai-memory-clear')
    expectHelpTarget(clear, 'assistant.memory.clear')
    await user.click(clear)
    expectHelpTarget(await screen.findByTestId('ai-memory-clear-dialog'), 'assistant.memory.clear')
  })

  // 설정 가이드 대신 매뉴얼 대표 절 요약이 AI 화면 참고에 실린다.
  test('가이드 없이 화면 참고에 「설정 · AI 비서」와 매뉴얼 설명이 실린다 (WP-1508)', async () => {
    const prefs = aiPreferencesApi(true)
    renderScreen(withScreenContextProbe(<AssistantSettingsPage />), {
      path: '/settings/assistant',
      handlers: [
        ...helpBundleHandlers(),
        ...assistantApi(NO_ASSISTANT).handlers,
        ...prefs.handlers,
        ...aiMemoriesApi([]).handlers,
        ...memoryChangesApi([], 0).handlers,
        ...shellHandlers,
      ],
    })
    await screen.findByTestId('ai-memory-empty')
    await waitFor(() => expect(currentScreenContext()?.scope?.facts).toBeDefined())
    expect(currentScreenContext()!.view).toBe('설정 · AI 비서')
    for (const f of [
      { label: '소개', value: '비서 본문.' },
      { label: '개인 비서 · 주의', value: '연결 해제 주의.' },
      { label: '개인 비서', value: '개인 비서 본문.' },
    ])
      expect(currentScreenContext()!.scope!.facts).toContainEqual(f)
  })

  test('개인 비서가 없어도 추천 질문 스위치가 보이고, 끄면 false 를 저장한다 (WP-139)', async () => {
    const { user, prefs } = await openPage()
    const card = screen.getByTestId('ai-suggestions-card')
    expect(card).toHaveTextContent('추천 질문')
    expect(card).toHaveTextContent('AI 대화에서 시작할 질문과 답 뒤 이어 물을 질문을 제안합니다')
    const toggle = screen.getByTestId('ai-suggestions-toggle')
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await user.click(toggle)
    await waitFor(() => expect(prefs.puts).toEqual([{ suggestionsEnabled: false }]))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  })
})

// WP-2108 개인 비서 사용 한도 대기 배지 — 연결 줄(assistant-configured)에 「한도 대기 · … 이후」를 보인다.
describe('개인 비서 한도 대기 배지 (WP-2108)', () => {
  async function openPersonalStatus(s: Record<string, unknown>) {
    const api = assistantApi(s)
    const view = renderScreen(<PersonalAssistantSection />, { path: '/settings/assistant', handlers: api.handlers })
    await screen.findByTestId('assistant-configured')
    return view
  }

  test('limitWaitUntil 이 미래면 연결 줄에 한도 대기 배지가 보인다', async () => {
    await openPersonalStatus(status({ limitWaitUntil: new Date(Date.now() + 3 * 3600_000).toISOString() }))
    const badge = await screen.findByTestId('assistant-limit-wait-badge')
    expect(badge.textContent).toMatch(/^한도 대기 · /)
    expect(within(screen.getByTestId('assistant-configured')).getByTestId('assistant-limit-wait-badge')).toBe(badge)
  })

  test('limitWaitUntil 이 null 이면 배지가 없다', async () => {
    await openPersonalStatus(status({ limitWaitUntil: null }))
    expect(screen.queryByTestId('assistant-limit-wait-badge')).not.toBeInTheDocument()
  })
})

// WP-139 추천 질문 모델 — 개인 비서 섹션만 띄운다.
describe('개인 비서 추천 모델 (WP-139)', () => {
  async function openPersonal(s: Record<string, unknown>, models: Array<{ id: string; label: string }>) {
    const api = assistantApi(s, models)
    const view = renderScreen(<PersonalAssistantSection />, { path: '/settings/assistant', handlers: api.handlers })
    await screen.findByText('개인 비서', { exact: true })
    return { ...view, puts: api.puts }
  }

  test('자동 라벨은 서버 자동 모델이고, 모델을 고르면 그 id 를 저장한다', async () => {
    const { user, puts } = await openPersonal(status(), [
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    ])
    const trigger = await screen.findByTestId('assistant-suggestion-model')
    await waitFor(() => expect(trigger).toHaveTextContent('자동 (Claude Haiku 5.5)'))
    expect(screen.getByText('추천·후속 질문을 만들 때만 쓰는 가벼운 모델입니다.')).toBeInTheDocument()
    await user.click(trigger)
    await user.click(await screen.findByRole('option', { name: 'Claude Sonnet 5.5' }))
    await waitFor(() => expect(puts).toEqual([{ suggestionModel: 'claude-sonnet-5-5' }]))
  })

  test('저장된 추천 모델에서 자동으로 되돌리면 null 을 보낸다', async () => {
    const { user, puts } = await openPersonal(status({ suggestionModel: 'claude-sonnet-5-5' }), [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }])
    await user.click(await screen.findByTestId('assistant-suggestion-model'))
    await user.click(await screen.findByRole('option', { name: /^자동/ }))
    await waitFor(() => expect(puts).toEqual([{ suggestionModel: null }]))
  })

  // 직접 입력에 providerId/ 접두가 없으면 비서 모델의 providerId 를 붙여 저장한다(접두 규칙 자체는 src/lib/ai/suggestionModel.test.ts).
  test('목록 조회를 지원하지 않는 연결은 직접 입력이고 자동 라벨은 비서 모델, 저장은 providerId 접두를 붙인다', async () => {
    const { user, puts } = await openPersonal(
      status({ provider: 'opencode', model: 'amazon-bedrock-openai/gpt-oss', suggestionModelAuto: 'amazon-bedrock-openai/gpt-oss' }),
      [],
    )
    await waitFor(() => expect(screen.getByTestId('assistant-suggestion-model-current')).toHaveTextContent('자동 (amazon-bedrock-openai/gpt-oss)'))
    await user.click(screen.getByTestId('assistant-suggestion-model-input'))
    await user.paste('small')
    await user.click(screen.getByTestId('assistant-suggestion-model-apply'))
    await waitFor(() => expect(puts).toEqual([{ suggestionModel: 'amazon-bedrock-openai/small' }]))
  })
})

// 관리자 › 에이전트 상세의 공통 비서 연결 섹션 — 추천 질문 모델 칸과 저장 payload.
test('관리자 공통 비서 상세에 추천 질문 모델 칸이 있고 저장 payload 가 맞다 (WP-139)', async () => {
  const AGENT_ID = 5
  const puts: unknown[] = []
  const { user } = renderScreen(<AgentConnectionSection agentUserId={AGENT_ID} canConfigure />, {
    path: '/settings/agents',
    handlers: [
      http.get('/api/v1/admin/workspace-assistant', () =>
        HttpResponse.json({ agentUserId: AGENT_ID, agentName: 'AI 봇', hasActiveToken: true, model: 'claude-sonnet-5-5', thinkingDepth: 'HIGH', suggestionModel: null, suggestionModelAuto: 'claude-haiku-5-5' }),
      ),
      http.get('/api/v1/admin/agents/:id/provider-credential', () =>
        HttpResponse.json({ id: 1, provider: 'anthropic', baseUrl: null, label: 't', createdAt: '2026-05-31T00:00:00Z', lastUsedAt: null }),
      ),
      http.get('/api/v1/admin/agents/:id/models', () =>
        HttpResponse.json({ provider: 'anthropic', models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }, { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }] }),
      ),
      http.put('/api/v1/admin/workspace-assistant/settings', async ({ request }) => {
        puts.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  const trigger = await screen.findByTestId('workspace-assistant-suggestion-model')
  await waitFor(() => expect(trigger).toHaveTextContent('자동 (Claude Haiku 5.5)'))
  await user.click(trigger)
  await user.click(await within(document.body).findByRole('option', { name: 'Claude Haiku 5.5' }))
  await waitFor(() => expect(puts).toEqual([{ suggestionModel: 'claude-haiku-5-5' }]))
})
