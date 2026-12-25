// 에이전트 상세 페이지(/settings/agents/:id, WP-1281) — 서버가 판정한 runMode(SERVER·WORKSPACE·EXTERNAL)와 유형(개인·공통)에 따라
// 어떤 섹션·묶음이 그려지는지, 시작이 막히는 이유(맡는 프로젝트 0 등), 다음 교체 시각, 404 상태를 본다.
// 작업 공간 AI 의 AI 계정은 계정 목록에서 고른다(WP-1451) — 맞는 종류만·고르면 PUT {accountId}·사용률·다시 시작/쉴 때 적용 안내(WP-1515)·빈 목록·거절 문구를 본다.
// 확인창·PUT payload 같은 섹션별 동작은 agentManagement.test.tsx 가 본다. 섹션·묶음·대화상자가 매뉴얼 17장 도움말 절(data-help)로
// 이어지는지와 AI 화면 참고(매뉴얼 요약 + 에이전트 대상)는 아래 「도움말 문맥」 묶음이 본다(WP-1507).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, test } from 'vitest'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { agentRuntimeKeys } from '@/hooks/queries/agentRuntimeKeys'
import { agentAccountKeys } from '@/hooks/queries/useAgentAccounts'
import { aiAgentsKeys } from '@/hooks/queries/useAiAgents'
import { formatDateMonthDayPadded } from '@/lib/formatters'
import { currentScreenContext, withScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { withAppProviders } from '@/test/kits/appProviders'
import { expectHelpTarget } from '@/test/kits/help/expectHelpTarget'
import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import type { AgentResponse } from '@/types/agent'
import type { AgentApiKey } from '@/types/agentKey'
import type { AgentRepoCredential } from '@/types/agentRuntime'

import { createRole, createUserDetail } from '../../../e2e/factories/auth.factory'
import { createAccount, createUsage } from '../../test/kits/admin/agentAccounts'
import {
  agentRuntimeApi,
  CLAUDE_TEMPLATE,
  CODEX_TEMPLATE,
  createAgent,
  createLocation,
  createObserved,
  createSetting,
  DEFAULT_TEMPLATE,
  PROJECTS,
  type RuntimeApiOptions,
  TEMPLATES,
} from '../../test/kits/admin/agentRuntime'
import AgentDetailPage from './AgentDetailPage'
import { AgentRunSection } from './components/agent-detail/AgentRunSection'

// WP-1507: 에이전트 화면·상세는 AI 화면 참고용으로 /help 묶음을 받는다 — 모든 테스트에 묶음을 깐다(테스트 핸들러가 앞에 붙어 이긴다).
beforeEach(() => {
  // 앱 상태 Provider(withAppProviders)가 부르는 앱 셸 기본 조회도 깐다.
  server.use(...helpBundleHandlers(), ...shellHandlers)
})

const ROLE = createRole({ id: 3, name: 'AGENT', description: 'AI 에이전트', isSystem: true })

/** 섹션의 도움말 id — 화면 SettingsSection 의 data-help 와 매뉴얼 17장 절이 같은 값을 쓴다(WP-1507). */
const SECTION = ['agent.status', 'agent.profile', 'agent.roles', 'agent.work', 'agent.run', 'agent.repos', 'agent.danger'] as const

/** 지금 화면에 있는 섹션의 도움말 id 들(화면 순서). */
const presentSections = () => SECTION.filter((id) => document.querySelector(`section[data-help="${id}"]`) != null)

const NOW_KEY: AgentApiKey = {
  id: 1, userId: 0, keyPrefix: 'ak_old', label: null, createdBy: null, createdAt: '2026-10-01T00:00:00Z',
  lastUsedAt: null, revokedAt: null, managed: true, expiresAt: '2026-11-30T12:00:00Z',
}

/** 저장소 토큰 메타 — 등록 11-02, 최근 사용은 5분 전(없으면 null). */
function repoCred(id: number, host: string, over: Partial<AgentRepoCredential> = {}): AgentRepoCredential {
  return { id, kind: host.includes('github') ? 'GITHUB' : 'GITLAB', host, createdAt: '2026-11-02T01:00:00Z', lastUsedAt: new Date(Date.now() - 5 * 60_000).toISOString(), ...over }
}

interface Opts extends RuntimeApiOptions {
  agent: AgentResponse
  /** 접속 키 목록 */
  keys?: AgentApiKey[]
  /** 단건 조회 응답을 바꾼다(실패 흉내) — 없으면 agent 를 준다. */
  agentResponse?: () => Response
  /** 그린 뒤 기다릴 testid(기본 agent-detail-page). */
  readyTestId?: string
  /** 모델 목록(/admin/agents/:id/models) 응답 — 없으면 빈 목록(계정 없음 모양). */
  models?: () => Response
  /** AI 화면 참고 탐침을 함께 그린다(WP-1507) — 탐침 JSON 에 이름 등이 들어가 다른 글자 찾기에 걸리지 않게 필요할 때만. */
  probe?: boolean
  /** 기본 목보다 먼저 맞출 핸들러 — 특정 조회를 멈춰 「받는 중」 을 흉내 낼 때. */
  extraHandlers?: RequestHandler[]
  /** 조회 재시도 기본값(renderScreen 의 queryRetry) — 훅이 재시도를 끄는지 볼 때만(WP-1781). */
  queryRetry?: number | false
}

/** 상세 페이지 — 에이전트 한 명·계정·역할·키·공통 비서와 AI 실행 API 를 준다. */
async function renderDetail({ agent, keys = [], agentResponse, readyTestId = 'agent-detail-page', models, probe = false, extraHandlers = [], queryRetry, ...runtimeOpts }: Opts) {
  const runtime = agentRuntimeApi(runtimeOpts)
  /** 모델 목록 조회 횟수 — 계정 모델 칸이 없는 방식은 부르지 않는지 본다. */
  const modelCalls = { count: 0 }
  const handlers = [
    ...extraHandlers,
    http.get('/api/v1/admin/agents/:id', ({ params }) =>
      agentResponse
        ? agentResponse()
        : Number(params.id) === agent.id
          ? HttpResponse.json(agent)
          : HttpResponse.json({ message: '없음' }, { status: 404 }),
    ),
    http.get('/api/v1/admin/workspace-assistant', () =>
      HttpResponse.json({
        agentUserId: agent.type === 'WORKSPACE' ? agent.id : null,
        agentName: agent.type === 'WORKSPACE' ? agent.name : null,
        hasActiveToken: false,
        model: null,
        thinkingDepth: null,
      }),
    ),
    http.get('/api/v1/users/:id', () =>
      HttpResponse.json(createUserDetail({ id: agent.id, username: agent.username, name: agent.name, kind: 'AGENT', roles: [ROLE] })),
    ),
    http.get('/api/v1/roles', () => HttpResponse.json([ROLE])),
    http.get('/api/v1/admin/agents/:id/keys', () => HttpResponse.json(keys)),
    http.get('/api/v1/admin/agents/:id/models', () => {
      modelCalls.count += 1
      return models ? models() : HttpResponse.json({ models: [] })
    }),
    ...runtime.handlers,
  ]
  // 앱 상태 Provider — 외부 방식의 「연결 방법」 단추가 도움말 패널을 여는 데 쓴다(앱에서는 AppLayout 이 끼운다).
  // 탐침을 쓰는 테스트는 AI 패널을 연 상태로 — 화면 참고 요약은 AI·도움말 패널이 열려 있을 때만 매뉴얼을 받는다.
  const routes = (
    <Routes>
      <Route path="/settings/agents/:id" element={<AgentDetailPage />} />
    </Routes>
  )
  const view = renderScreen(probe ? withScreenContextProbe(routes) : withAppProviders(routes), {
    path: `/settings/agents/${agent.id}`,
    handlers,
    queryRetry,
  })
  await screen.findByTestId(readyTestId)
  return { ...view, ...runtime, modelCalls }
}

/**
 * 「실행」 카드의 ⋯ 메뉴를 연다(WP-2823) — 작업 화면 보기·재시작·종료는 메뉴 안에 있어 누르기 전에 연다.
 * Radix DropdownMenu 는 포인터 클릭으로 열린다(jsdom 에서도 userEvent 클릭이면 충분).
 */
async function openRunMenu(user: UserEvent) {
  await user.click(await screen.findByTestId('agent-run-menu'))
  await screen.findByRole('menu')
}

describe('실행 방식별 섹션 구성', () => {
  test('SERVER(기본) — 저장소 섹션 없이 6개, 실행은 AI 계정·접속 키(발급 폼)이고 작업 설정·마지막 접속은 없다', async () => {
    await renderDetail({ agent: createAgent(100, { name: '내부봇', username: 'ai-dev' }) })
    await screen.findByTestId('agent-ai-account-group')
    expect(presentSections()).toEqual(['agent.status', 'agent.profile', 'agent.roles', 'agent.work', 'agent.run', 'agent.danger'])
    // 머리 배지는 방식 이름(기본)
    expect(screen.getByTestId('agent-detail-page')).toHaveTextContent('@ai-dev')
    // 작업 공간이 아니면 방식 이름이 머리 배지로 남는다(WP-2823)
    expect(within(screen.getByRole('heading', { level: 1 })).getByTestId('agent-badge')).toBeInTheDocument()
    expect(screen.getByTestId('agent-detail-page').textContent).toContain('기본')
    expect(screen.getByRole('radio', { name: /기본/ })).toBeChecked()
    expect(screen.queryByTestId('agent-work-settings-group')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-last-access')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-run-group')).not.toBeInTheDocument()
    expect(await screen.findByTestId('key-issue-form')).toBeInTheDocument()
    // 공통 비서 묶음 — 일반 AI 는 지정할 수 있다.
    expect(await screen.findByTestId('agent-assistant-group')).toBeInTheDocument()
  })

  test('WORKSPACE(Claude Code) — 상태에 실행 묶음, 실행에 AI 계정·작업 설정·접속 키(Works 가 관리), 저장소 섹션이 있다', async () => {
    const id = 200
    await renderDetail({
      agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' }),
      settings: { [id]: createSetting(id) },
      claudeFor: [id],
    })
    expect(await screen.findByTestId('agent-run-group')).toBeInTheDocument()
    await screen.findByTestId('agent-work-settings-group')
    expect(presentSections()).toEqual([...SECTION])
    expect(await screen.findByTestId('agent-ai-account-group')).toBeInTheDocument()
    expect(screen.getByTestId('agent-managed-keys-group')).toBeInTheDocument()
    // 접속 키는 Works 가 관리한다 — 발급 폼이 없다.
    expect(screen.queryByTestId('key-issue-form')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-last-access')).not.toBeInTheDocument()
    // 머리 배지 = 저장된 방식의 카드 제목
    // 방식 이름은 머리가 아니라 「실행 · Claude Code」 제목에 있다(WP-2823)
    expect(screen.getByTestId('agent-run-group')).toHaveTextContent('실행 · Claude Code')
    // 작업 설정 칸은 방식 정의대로(모델·추론 강도·대기열 라벨 + 실행 환경)
    expect(screen.getByTestId('agent-runtime-config-model')).toBeInTheDocument()
    expect(screen.getByTestId('agent-runtime-config-queue')).toHaveValue('AI 개발팀')
    // 추론 강도 — 저장값이 없으면 기본(high)으로 보인다(WP-1542)
    expect(screen.getByTestId('agent-runtime-config-effort')).toHaveTextContent('high')
    expect(screen.getByTestId('agent-runtime-location')).toBeInTheDocument()
    expect(await screen.findByTestId('agent-runtime-projects')).toHaveTextContent('WD')
  })

  test('EXTERNAL — 상태에 마지막 접속, 실행에 접속 키(발급 폼)·「연결 방법」 단추, 저장소 섹션이 있고 AI 계정·작업 설정은 없다', async () => {
    await renderDetail({ agent: createAgent(300, { runtime: 'EXTERNAL', runMode: 'EXTERNAL', username: 'ext' }) })
    expect(await screen.findByTestId('external-connect-card')).toBeInTheDocument()
    // 좁은 창에서 말줄임된 이름은 호버로 전체를 본다(WP-3548).
    const heading = screen.getByRole('heading', { level: 1 })
    expect(within(heading).getByText('AI 300')).toHaveAttribute('title', 'AI 300')
    expect(presentSections()).toEqual([...SECTION])
    expect(screen.getByTestId('agent-last-access')).toHaveTextContent('아직 접속 안 함')
    expect(screen.getByTestId('agent-detail-page')).toHaveTextContent('외부')
    expect(screen.queryByTestId('agent-ai-account-group')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-settings-group')).not.toBeInTheDocument()
    expect(await screen.findByTestId('key-issue-form')).toBeInTheDocument()
    // 연결 순서(플러그인 설치·로그인·자동 처리)는 화면이 아니라 도움말 절이다 — 카드에는 그 절을 여는 짧은 단추만(WP-1507).
    expect(await screen.findByTestId('external-connect-help-open')).toHaveTextContent('연결 방법')
    expect(screen.queryByTestId('external-connect-guide-hint')).not.toBeInTheDocument()
  })

  test('EXTERNAL 에서 접속한 적이 있으면 마지막 접속을 상대 시각으로 보이고 연결 방법 안내는 없다', async () => {
    const used = { ...NOW_KEY, id: 5, managed: false, expiresAt: null, lastUsedAt: new Date(Date.now() - 5 * 60_000).toISOString() }
    await renderDetail({
      agent: createAgent(300, { runtime: 'EXTERNAL', runMode: 'EXTERNAL', lastKeyUsedAt: used.lastUsedAt }),
      keys: [used],
    })
    expect(await screen.findByTestId('agent-last-access')).toHaveTextContent('마지막 접속 5분 전')
    await screen.findByTestId('key-row-5')
    expect(screen.queryByTestId('external-connect-help-open')).not.toBeInTheDocument()
  })

  // WP-1707 — 「상태」 묶음의 마지막 접속 아래 플러그인 버전 한 줄. 판정은 lib pluginUpdateInfo 한 곳이고, 여기서는 줄 모양만 본다.
  test('EXTERNAL 이 옛 플러그인을 보고했으면 「플러그인 보고 · 최신 x [업데이트 필요]」', async () => {
    await renderDetail({ agent: createAgent(300, { runtime: 'EXTERNAL', runMode: 'EXTERNAL', pluginVersion: '0.1.49', latestPluginVersion: '0.1.51' }) })
    const line = await screen.findByTestId('agent-plugin-version')
    expect(line).toHaveTextContent('플러그인 0.1.49 · 최신 0.1.51')
    expect(within(line).getByTestId('agent-plugin-update-needed')).toHaveTextContent('업데이트 필요')
  })

  test('EXTERNAL 이 최신이거나 최신을 모르면 「플러그인 보고」만 — 배지 없음', async () => {
    const { unmount } = await renderDetail({ agent: createAgent(300, { runtime: 'EXTERNAL', runMode: 'EXTERNAL', pluginVersion: '0.1.51', latestPluginVersion: '0.1.51' }) })
    expect(await screen.findByTestId('agent-plugin-version')).toHaveTextContent(/^플러그인 0\.1\.51$/)
    expect(screen.queryByTestId('agent-plugin-update-needed')).not.toBeInTheDocument()
    unmount()
    await renderDetail({ agent: createAgent(301, { runtime: 'EXTERNAL', runMode: 'EXTERNAL', pluginVersion: '0.1.49', latestPluginVersion: null }) })
    expect(await screen.findByTestId('agent-plugin-version')).toHaveTextContent(/^플러그인 0\.1\.49$/)
    expect(screen.queryByTestId('agent-plugin-update-needed')).not.toBeInTheDocument()
  })

  test('EXTERNAL 이 버전을 보고한 적 없으면 플러그인 줄이 없다', async () => {
    await renderDetail({ agent: createAgent(300, { runtime: 'EXTERNAL', runMode: 'EXTERNAL', latestPluginVersion: '0.1.51' }) })
    await screen.findByTestId('agent-last-access')
    expect(screen.queryByTestId('agent-plugin-version')).not.toBeInTheDocument()
  })

  test('개인 비서 — 역할·저장소·위험 구역이 없고 사용 스위치는 「주인이 관리」로 막히며, 실행 카드는 기본으로 고정된다', async () => {
    await renderDetail({ agent: createAgent(400, { type: 'PERSONAL', ownerName: '홍길동', name: '홍길동의 비서' }) })
    await screen.findByTestId('agent-ai-account-group')
    expect(presentSections()).toEqual(['agent.status', 'agent.profile', 'agent.work', 'agent.run'])
    expect(screen.getByRole('switch', { name: '사용' })).toBeDisabled()
    expect(screen.getByTestId('agent-use-toggle')).toHaveTextContent('주인이 관리')
    expect(screen.getByTestId('agent-run-mode-lock')).toHaveTextContent('개인 비서는 기본 방식만 가능')
    expect(screen.getByTestId('agent-run-mode-EXTERNAL')).toBeDisabled()
    // 공통 비서 지정 블록 없음(예전 지정이 남지 않은 개인 비서)
    expect(screen.queryByTestId('agent-assistant-group')).not.toBeInTheDocument()
    // 맡은 일·지시는 보기만
    expect(screen.getByLabelText('맡은 일')).toBeDisabled()
    expect(screen.getByLabelText('지시')).toBeDisabled()
    expect(screen.queryByTestId('agent-duty-save')).not.toBeInTheDocument()
  })

  test('개인 비서의 키 안내 — 쓸 수 있는 키가 없으면 폐기하라는 말을 붙이지 않고, 남은 키가 있으면 붙인다(WP-1162)', async () => {
    const personal = createAgent(400, { type: 'PERSONAL', ownerName: '홍길동', name: '홍길동의 비서' })
    const { unmount } = await renderDetail({ agent: personal, keys: [] })
    const note = await screen.findByTestId('key-issue-blocked')
    await screen.findByText(/발급한 키 없음/)
    expect(note).toHaveTextContent('개인 비서의 키는 관리자가 발급할 수 없음')
    expect(note).not.toHaveTextContent('폐기해 정리')
    unmount()

    await renderDetail({ agent: personal, keys: [{ ...NOW_KEY, id: 7, managed: false, expiresAt: null }] })
    await waitFor(() => expect(screen.getByTestId('key-issue-blocked')).toHaveTextContent('남은 키는 접속되지 않음 — 폐기해 정리'))
  })

  test('공통 비서 — 실행 방식은 「기본」 고정(다른 카드는 막힘)이고 공통 비서 묶음에 지정됨이 보인다', async () => {
    await renderDetail({ agent: createAgent(500, { type: 'WORKSPACE', name: '공통봇' }) })
    expect(await screen.findByTestId('workspace-assistant-current')).toHaveTextContent('지정됨')
    expect(presentSections()).toEqual(['agent.status', 'agent.profile', 'agent.roles', 'agent.work', 'agent.run', 'agent.danger'])
    expect(screen.getByTestId('agent-run-mode-SERVER')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('agent-run-mode-EXTERNAL')).toBeDisabled()
    expect(screen.getByTestId('agent-run-mode-claude-code')).toBeDisabled()
    expect(screen.getByRole('switch', { name: '사용' })).toBeDisabled()
  })
})

describe('AI 기본 정보 — 작은 아바타·아이디 안내(WP-2823)', () => {
  test('아바타는 size-14 에 형식 안내가 없고, 아이디 안내는 아이디를 바꿨을 때만 보인다', async () => {
    await renderDetail({ agent: createAgent(100, { name: '내부봇', username: 'ai-dev' }) })
    const preview = await screen.findByTestId('agent-avatar-preview')
    expect(preview).toHaveClass('size-14')
    expect(screen.getByTestId('agent-avatar-change')).toBeVisible()
    expect(screen.queryByText(/PNG·JPEG·GIF·WebP/)).not.toBeInTheDocument()

    const input = screen.getByTestId('agent-username-input')
    expect(screen.queryByText('예전 아이디 멘션은 끊김')).not.toBeInTheDocument()
    expect(input).not.toHaveAttribute('aria-describedby')
    fireEvent.change(input, { target: { value: 'ai-dev2' } })
    const help = await screen.findByText('예전 아이디 멘션은 끊김')
    expect(input).toHaveAttribute('aria-describedby', help.id)
    fireEvent.change(input, { target: { value: 'ai-dev' } })
    await waitFor(() => expect(screen.queryByText('예전 아이디 멘션은 끊김')).not.toBeInTheDocument())
    expect(input).not.toHaveAttribute('aria-describedby')
  })
})

describe('Works 실행 AI — 시작 막힘·접속 키 교체 시각', () => {
  const id = 200
  const works = (over: Partial<Opts> = {}): Opts => ({
    agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' }),
    settings: { [id]: createSetting(id) },
    claudeFor: [id],
    // 기본 프로젝트(WD)의 저장소 호스트는 이미 연결된 상태 — 저장소 막힘은 따로 본다.
    repoCredentials: [repoCred(1, 'github.com')],
    ...over,
  })

  test('맡는 프로젝트가 0 이면 시작이 막히고 이유를 보인다(WP-1281 결정)', async () => {
    await renderDetail(works({ projects: [] }))
    const start = await screen.findByTestId('agent-runtime-start')
    await waitFor(() => expect(screen.getByTestId('agent-runtime-checks')).toHaveTextContent('맡는 프로젝트'))
    expect(start).toBeDisabled()
    expect(screen.getByTestId('agent-run-group')).toHaveTextContent('맡는 프로젝트를 먼저 정해 주세요')
    expect(screen.getByRole('link', { name: '프로젝트에 추가하러 가기' })).toHaveAttribute('href', '/projects')
  })

  test('프로젝트가 있고 Claude 가 연결돼 있고 실행 환경에 자리가 있으면 시작이 열리고 POST start 를 보낸다', async () => {
    const { user, calls } = await renderDetail(works({ projects: PROJECTS }))
    const start = await screen.findByTestId('agent-runtime-start')
    await waitFor(() => expect(start).toBeEnabled())
    expect(screen.getByTestId('agent-runtime-checks')).toHaveTextContent('맡는 프로젝트 1개')
    await user.click(start)
    await waitFor(() => expect(calls.actions).toEqual(['start']))
  })

  test('Claude 가 연결돼 있지 않으면 프로젝트가 있어도 「Claude 구독을 먼저 연결해 주세요」로 막힌다(프로젝트 0 보다 먼저)', async () => {
    await renderDetail(works({ claudeFor: [], projects: [] }))
    const start = await screen.findByTestId('agent-runtime-start')
    await waitFor(() => expect(screen.getByTestId('agent-run-group')).toHaveTextContent('Claude 구독을 먼저 연결해 주세요'))
    expect(start).toBeDisabled()
  })

  test('실행 환경에 자리가 없으면 「실행 환경에 여유가 없습니다」로 막힌다', async () => {
    await renderDetail(works({ locations: [createLocation({ capacity: 3, used: 3 })] }))
    await waitFor(() => expect(screen.getByTestId('agent-run-group')).toHaveTextContent('실행 환경에 여유가 없습니다'))
    expect(screen.getByTestId('agent-runtime-start')).toBeDisabled()
  })

  test('사용 중지된 AI 는 시작을 막는다 — 가장 먼저 「사용 중지된 AI는 실행할 수 없습니다」', async () => {
    await renderDetail(works({ agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE', isActive: false }) }))
    await waitFor(() => expect(screen.getByTestId('agent-run-group')).toHaveTextContent('사용 중지된 AI는 실행할 수 없습니다'))
    expect(screen.getByTestId('agent-runtime-start')).toBeDisabled()
  })

  test('실행 중 observed.message 가 있으면 「실행」 묶음에 경고 한 줄이 보인다 (WP-1794)', async () => {
    const message = 'agent 컨테이너가 다시 시작됐습니다 — 메모리 한도 초과(OOMKilled) · 11-19 11:43'
    const observed = createObserved({ agentState: 'IDLE', message })
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    // 긴 원문은 줄이고(shortRuntimeNotice) 원문은 화면 읽기 전용 글로 함께 둔다(WP-2823 리뷰 후속 — 마우스 전용 title 대신)
    const notice = await screen.findByTestId('agent-runtime-notice')
    expect(notice).toHaveTextContent('메모리 한도로 재시작됨 · 11-19 11:43')
    expect(notice.querySelector('.sr-only')).toHaveTextContent(message)
    expect(notice).not.toHaveAttribute('title')
  })

  test('형식 밖 긴 경고는 자르지 않고 원문 전체가 화면 글로 남는다 (WP-2823 리뷰 후속)', async () => {
    const message = '노드 압박으로 작업 공간이 다른 노드로 옮겨졌습니다 — 디스크 사용량이 임계값을 넘어 kubelet 이 축출했습니다'
    const observed = createObserved({ agentState: 'IDLE', message })
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    const notice = await screen.findByTestId('agent-runtime-notice')
    expect(notice).toHaveTextContent(message)
    // title(마우스 전용)에 기대지 않는다 — 잘림(truncate) 없이 줄바꿈하고, 줄인 것이 없으니 원문을 다시 읽히지 않는다.
    expect(notice.querySelector('.truncate')).toBeNull()
    expect(notice.querySelector('.sr-only')).toBeNull()
  })

  test('오류면 경고 한 줄 없이 기존 오류 사유만 보인다 (WP-1794)', async () => {
    const observed = createObserved({ message: '이미지를 받지 못했습니다 (ImagePullBackOff)' })
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN', observed }) } }))
    expect(await screen.findByTestId('agent-runtime-detail')).toHaveTextContent('ImagePullBackOff')
    expect(screen.queryByTestId('agent-runtime-notice')).not.toBeInTheDocument()
  })

  test('실행 중이면 시작 대신 재시작·종료가 보이고, 상태 알약은 AI 보고(작업 중)를 따른다', async () => {
    const setting = createSetting(id, { status: 'RUNNING', desired: 'RUN', observed: createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-319' }) })
    const { user } = await renderDetail(works({ settings: { [id]: setting } }))
    expect(await screen.findByTestId('agent-runtime-status')).toHaveTextContent('작업 중')
    expect(screen.getByTestId('agent-runtime-detail')).toHaveTextContent('WD-319')
    // 재시작·종료는 「실행」 카드의 ⋯ 메뉴 안에 있다(WP-2823) — 열기 전에는 DOM 에 없다.
    expect(screen.queryByTestId('agent-runtime-restart')).not.toBeInTheDocument()
    await openRunMenu(user)
    expect(await screen.findByTestId('agent-screen-open')).toHaveTextContent('작업 화면 보기')
    expect(screen.getByTestId('agent-runtime-restart')).toHaveTextContent('재시작')
    expect(screen.getByTestId('agent-runtime-stop')).toHaveTextContent('종료')
    expect(screen.getAllByRole('menuitem')).toHaveLength(3)
    expect(screen.queryByTestId('agent-runtime-start')).not.toBeInTheDocument()
    // 실행 중에는 방식 카드를 바꿀 수 없다.
    expect(screen.getByTestId('agent-run-mode-lock')).toHaveTextContent('실행 중에는 바꿀 수 없음')
  })

  test('여러 칸이 일하면 상태 카드에 현재 이슈 링크가 모두 보인다 (WP-1409)', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'HR-2', agentIssueKeys: ['HR-2', 'WP-1'] })
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    const detail = await screen.findByTestId('agent-runtime-detail')
    const links = within(detail).getAllByRole('link')
    expect(links.map((a) => a.textContent)).toEqual(['HR-2', 'WP-1'])
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/projects/HR/issues/2', '/projects/WP/issues/1'])
  })

  test('일하는 중 재시작 확인 창은 일하는 이슈를 모두 적는다 (WP-1409)', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'HR-2', agentIssueKeys: ['HR-2', 'WP-1'] })
    const { user } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-restart'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('지금 재시작할까요?')
    expect(dialog).toHaveTextContent('HR-2, WP-1')
    expect(dialog).toHaveTextContent('이어 받습니다')
  })

  // 확인 창 게이트(WP-2018) — 하던 일이 있는 AI(작업 중·차단됨, 실패 포함)는 재시작 전에 확인을 거치고,
  // 하던 일이 없으면(아이들) 확인 없이 바로 보낸다. 판정은 saved.status 와 observed.agentState 뿐이다.
  test('실행 중 작업 중은 재시작을 확인한다', async () => {
    const observed = createObserved({ agentState: 'WORKING' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-restart'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('지금 재시작할까요?')
    // 리뷰 후속(WP-2018) — 가장 흔한 작업 중 문구가 제대로 나와야, 차단됨·시작 실패가 「아닌」 쪽으로 검증된다.
    expect(dialog).toHaveTextContent('처리하고 있습니다')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(calls.actions).toEqual([])
  })

  test('실행 중 차단됨도 재시작을 확인한다', async () => {
    const observed = createObserved({ agentState: 'BLOCKED', agentIssueKeys: ['WP-1234'] })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-restart'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('지금 재시작할까요?')
    expect(dialog).toHaveTextContent('WP-1234')
    // 리뷰 후속(WP-2018) — 차단됨은 「사람의 답 대기」로, 작업 중 문구와 나눠 보인다.
    expect(dialog).toHaveTextContent('사람의 답을 기다리고 있습니다')
    expect(dialog).not.toHaveTextContent('처리하고 있습니다')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(calls.actions).toEqual([])
  })

  test('실패했지만 작업 중이면 재시작을 확인한다', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WP-1' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN', observed }) } }))
    await user.click(await screen.findByTestId('agent-runtime-start'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('지금 재시작할까요?')
    // 리뷰 후속(WP-2018) — 시작 실패는 「시작에 실패」로 나뉘고, 이슈 키 자리의 조사도 주제격(은/는) 이어야 한다(목적격은 문법이 깨진다).
    expect(dialog).toHaveTextContent('시작에 실패했지만 WP-1 은 아직 하던 일입니다')
    expect(dialog).not.toHaveTextContent('처리하고 있습니다')
    await user.click(within(dialog).getByRole('button', { name: '재시작' }))
    await waitFor(() => expect(calls.actions).toEqual(['start']))
  })

  test('실행 중 아이들은 재시작을 확인 없이 바로 보낸다', async () => {
    const observed = createObserved({ agentState: 'IDLE' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-restart'))
    await waitFor(() => expect(calls.actions).toEqual(['restart']))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  // 게이트의 반대쪽 — 실패(FAILED)여도 아이들은 하던 일이 없으니 확인 없이 바로 보낸다(회귀 금지).
  test('실패했지만 아이들은 재시작을 확인 없이 바로 보낸다', async () => {
    const observed = createObserved({ agentState: 'IDLE' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN', observed }) } }))
    await user.click(await screen.findByTestId('agent-runtime-start'))
    await waitFor(() => expect(calls.actions).toEqual(['start']))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  // 리뷰 후속(WP-2018) — 확인 창을 열 때 보낼 동작을 고정한다. 열고~확정 사이에 시작 실패 미룸(held)이 풀려도
  // 창에서 보고 확인한 요청이 나가야 한다 — 확정 시점에 다시 읽으면 사람이 본 것과 다른 동작이 나간다.
  test('확인 창을 연 뒤 미룬 실패가 풀려도 확정은 열 때의 동작을 보낸다', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-319' })
    const held = createSetting(id, { status: 'FAILED', desired: 'RUN', pendingApply: 'AT_IDLE', observed })
    const { user, calls, queryClient } = await renderDetail(works({ settings: { [id]: held } }))
    // 미룬 실패이므로 「바꾼 설정은 쉴 때 적용됩니다.」 배너가 있고(held), 재시작은 확인 창을 먼저 거친다.
    await screen.findByTestId('agent-runtime-apply-pending')
    await user.click(await screen.findByTestId('agent-runtime-start'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('지금 재시작할까요?')
    expect(calls.actions).toEqual([])

    // 창이 떠 있는 동안 서버가 미룬 실패를 풀었다(pendingApply AT_IDLE → null) — 배너가 사라진 것으로 확인한다.
    server.use(http.get('/api/v1/admin/agents/:id/runtime-setting', () => HttpResponse.json({ ...held, pendingApply: null })))
    await queryClient.invalidateQueries({ queryKey: agentRuntimeKeys.setting(id) })
    await waitFor(() => expect(screen.queryByTestId('agent-runtime-apply-pending')).not.toBeInTheDocument())

    // 확정 — 열 때의 미룬 실패(restart)를 그대로 보낸다. 다시 읽었으면 held 가 없어 start 가 나간다.
    await user.click(within(dialog).getByRole('button', { name: '재시작' }))
    await waitFor(() => expect(calls.actions).toEqual(['restart']))
  })

  // 「지금 적용」도 같은 게이트를 거친다(interrupts 확장, WP-2018).
  test('쉴 때 적용 대기인데 차단됨이면 지금 적용도 확인 창을 거친다', async () => {
    const observed = createObserved({ agentState: 'BLOCKED', agentIssueKeys: ['WP-1234'] })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'APPLY_PENDING', desired: 'RUN', pendingApply: 'AT_IDLE', observed }) } }))
    const banner = await screen.findByTestId('agent-runtime-apply-pending')
    await user.click(within(banner).getByTestId('agent-runtime-apply-now'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('지금 적용할까요?')
    expect(calls.saves).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: '지금 적용' }))
    await waitFor(() => expect(calls.saves.map((b) => b.applyMode)).toEqual(['NOW']))
  })

  // 리뷰 후속(WP-2018) — 「지금 적용」은 창을 열 때가 아니라 확정 때의 설정을 보낸다.
  // 창이 떠 있는 사이 다른 관리자가 저장하면 그 새 설정이 나가야지, 열 때 읽은 옛 config 로 덮어쓰면 안 된다(이 PR 이 만든 회귀).
  test('확인 창을 연 뒤 다른 관리자가 저장한 설정은 지금 적용 확정에 그대로 간다', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-319' })
    const settingAtOpen = createSetting(id, { status: 'APPLY_PENDING', desired: 'RUN', pendingApply: 'AT_IDLE', observed })
    const { user, calls, queryClient } = await renderDetail(works({ settings: { [id]: settingAtOpen } }))
    const banner = await screen.findByTestId('agent-runtime-apply-pending')
    await user.click(within(banner).getByTestId('agent-runtime-apply-now'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('지금 적용할까요?')
    expect(calls.saves).toEqual([])

    // 창이 떠 있는 동안 다른 관리자가 저장했다 — 서버 설정이 바뀌어 다시 읽힌다(배너가 사라진 것을 신호로 삼는다).
    // templateName·locationId·config 세 값을 다 바꿔, 어느 하나라도 열 때 값으로 굳으면 걸러지게 한다(WP-2018 리뷰).
    const savedByOther = { ...settingAtOpen, locationId: 1, config: { model: 'sonnet', queue: 'AI 개발팀' }, pendingApply: null }
    server.use(http.get('/api/v1/admin/agents/:id/runtime-setting', () => HttpResponse.json(savedByOther)))
    await queryClient.invalidateQueries({ queryKey: agentRuntimeKeys.setting(id) })
    await waitFor(() => expect(screen.queryByTestId('agent-runtime-apply-pending')).not.toBeInTheDocument())

    // 확정 — 확정 시점의 최신 설정이 나간다. 열 때의 값을 그대로 쓰면 locationId null · opus 로 덮어쓴다.
    await user.click(within(dialog).getByRole('button', { name: '지금 적용' }))
    await waitFor(() =>
      expect(calls.saves).toEqual([{ templateName: 'claude-code', locationId: 1, config: { model: 'sonnet', queue: 'AI 개발팀' }, applyMode: 'NOW' }]),
    )
  })

  test('쉴 때 적용 대기면 「바꾼 설정은 쉴 때 적용됩니다.」와 「지금 적용」 — 계정·작업 설정을 함께 가리키는 말 (WP-1515)', async () => {
    const observed = createObserved({ agentState: 'IDLE' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'APPLY_PENDING', desired: 'RUN', pendingApply: 'AT_IDLE', observed }) } }))
    const banner = await screen.findByTestId('agent-runtime-apply-pending')
    expect(banner).toHaveTextContent('바꾼 설정은 쉴 때 적용됩니다.')
    expect(banner).not.toHaveTextContent('작업 설정')
    // 일하는 중이 아니면 확인 창 없이 같은 설정을 NOW 로 다시 보낸다.
    await user.click(within(banner).getByTestId('agent-runtime-apply-now'))
    await waitFor(() => expect(calls.saves.map((b) => b.applyMode)).toEqual(['NOW']))
  })

  // 서버가 내려준 적용 시점(WP-2000) — 화면은 pendingApply·accountChangeAppliesNow 만 읽는다.
  const NEW_COPY = '새 설정으로 작업 공간을 다시 띄우고 있습니다'

  test('쉴 때 적용 대기 + 서버 NOW 면 새 문구만 — 배너 없이 작업 화면 보기·CPU 칸은 그대로 (WP-2000)', async () => {
    const observed = createObserved({ agentState: 'IDLE', startedAt: '2026-01-01T00:00:00Z' })
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'APPLY_PENDING', desired: 'RUN', pendingApply: 'NOW', observed }) } }))
    expect(await screen.findByText(NEW_COPY)).toBeInTheDocument()
    expect(screen.queryByTestId('agent-runtime-apply-pending')).not.toBeInTheDocument()
    expect(screen.getByTestId('agent-run-menu')).toBeInTheDocument()
    expect(screen.getByTestId('agent-runtime-usage')).toHaveTextContent('CPU')
  })

  test('시작 중 + 서버 NOW + startedAt 이면 새 문구와 경고 줄, 배너는 없다 (WP-2000)', async () => {
    const observed = createObserved({ startedAt: '2026-01-01T00:00:00Z', message: '메모리 한도로 다시 시작됐어요' })
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'STARTING', desired: 'RUN', pendingApply: 'NOW', observed }) } }))
    expect(await screen.findByText(NEW_COPY)).toBeInTheDocument()
    expect(screen.getByTestId('agent-runtime-notice')).toHaveTextContent('메모리 한도로')
    expect(screen.queryByTestId('agent-runtime-apply-pending')).not.toBeInTheDocument()
  })

  test('시작 중 + 서버 NOW + startedAt 없으면 「작업 공간을 준비하고 있습니다」 (WP-2000)', async () => {
    const observed = createObserved({ startedAt: null })
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'STARTING', desired: 'RUN', pendingApply: 'NOW', observed }) } }))
    expect(await screen.findByText('작업 공간을 준비하고 있습니다')).toBeInTheDocument()
    expect(screen.queryByText(NEW_COPY)).not.toBeInTheDocument()
  })

  test('시작 중 + 서버 AT_IDLE 이어도 배너는 없다 (WP-2000)', async () => {
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'STARTING', desired: 'RUN', pendingApply: 'AT_IDLE', observed: createObserved() }) } }))
    expect(await screen.findByTestId('agent-runtime-status')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-runtime-apply-pending')).not.toBeInTheDocument()
  })

  describe('시작 실패를 쉴 때까지 미룬 상태(FAILED + AT_IDLE) (WP-2000)', () => {
    const heldSetting = (observed: ReturnType<typeof createObserved>, pendingApply: 'AT_IDLE' | null = 'AT_IDLE') =>
      createSetting(id, { status: 'FAILED', desired: 'RUN', pendingApply, observed })
    const working = () => createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-319', message: 'ImagePullBackOff', startedAt: '2026-01-01T00:00:00Z' })

    // 「n개 진행 중」 문구는 없앴다(WP-2823) — 자리 조회도 부르지 않는다.
    test('「동시 진행」 행에 진행 중 문구가 없고 자리 조회도 부르지 않는다', async () => {
      const { calls } = await renderDetail(works({ settings: { [id]: heldSetting(working()) } }))
      const row = await screen.findByTestId('agent-slot-limit')
      expect(row).not.toHaveTextContent('진행 중')
      expect(calls.slotsReads).toBe(0)
    })

    // 화면 참고 근거도 실행 중과 같게 — 알약은 「오류」라 차단 보고를 「AI 상태」로 따로 싣는다.
    test('화면 참고 focus.facts 에 차단된 AI 상태가 실린다', async () => {
      const setting = heldSetting(createObserved({ agentState: 'BLOCKED', agentIssueKey: 'WD-319', message: 'ImagePullBackOff', startedAt: '2026-01-01T00:00:00Z' }))
      await renderDetail({ ...works({ settings: { [id]: setting } }), probe: true })
      await waitFor(() => expect(currentScreenContext()?.focus?.facts).toContainEqual({ label: 'AI 상태', value: '차단됨' }))
      expect(currentScreenContext()!.focus!.facts).toContainEqual({ label: '실행 상태', value: '오류' })
    })

    test('오류 알약·까닭·배너·지금 적용이 보이고 CPU 칸·경과는 없다', async () => {
      await renderDetail(works({ settings: { [id]: heldSetting(working()) } }))
      expect(await screen.findByTestId('agent-runtime-status')).toHaveTextContent('오류')
      expect(screen.getByTestId('agent-runtime-detail')).toHaveTextContent('ImagePullBackOff')
      expect(screen.getByTestId('agent-runtime-apply-pending')).toBeInTheDocument()
      expect(screen.getByTestId('agent-runtime-apply-now')).toBeInTheDocument()
      expect(screen.queryByTestId('agent-runtime-usage')).not.toBeInTheDocument()
      expect(screen.queryByText(/째/)).not.toBeInTheDocument()
    })

    test('일하는 중이면 지금 적용은 확인 창을 거친다 — 확인 전엔 요청이 없다', async () => {
      const { user, calls } = await renderDetail(works({ settings: { [id]: heldSetting(working()) } }))
      await user.click(await screen.findByTestId('agent-runtime-apply-now'))
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('지금 적용할까요?')
      expect(calls.saves).toEqual([])
      expect(calls.actions).toEqual([])
    })

    test('일하는 중이면 재시작은 확인 뒤 restart 를 보낸다(start 가 아님)', async () => {
      const { user, calls } = await renderDetail(works({ settings: { [id]: heldSetting(working()) } }))
      await user.click(await screen.findByTestId('agent-runtime-start'))
      const dialog = await screen.findByRole('alertdialog')
      expect(dialog).toHaveTextContent('지금 재시작할까요?')
      expect(calls.actions).toEqual([])
      await user.click(within(dialog).getByRole('button', { name: '재시작' }))
      await waitFor(() => expect(calls.actions).toEqual(['restart']))
    })

    test('일하는 중이고 초안을 고쳤으면 확인 뒤 applyMode NOW 로 저장한다', async () => {
      const locations = [createLocation({ id: 1, isDefault: true, capacity: 4, used: 1 }), createLocation({ id: 2, name: 'PoC', isDefault: false, capacity: 4, used: 0 })]
      const { user, calls } = await renderDetail(works({ settings: { [id]: heldSetting(working()) }, locations }))
      await user.click(await screen.findByTestId('agent-runtime-location'))
      await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: /PoC/ }))
      await user.click(screen.getByTestId('agent-runtime-start'))
      const dialog = await screen.findByRole('alertdialog')
      expect(calls.saves).toEqual([])
      await user.click(within(dialog).getByRole('button', { name: '재시작' }))
      await waitFor(() => expect(calls.saves.map((b) => b.applyMode)).toEqual(['NOW']))
      expect(calls.actions).toEqual([])
    })

    test('일하는 중이면 종료는 종료 확인 창을 거친다', async () => {
      const { user, calls } = await renderDetail(works({ settings: { [id]: heldSetting(working()) } }))
      await user.click(await screen.findByTestId('agent-runtime-stop'))
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('종료할까요?')
      expect(calls.actions).toEqual([])
    })

    test('상태 보고가 없으면 재시작은 확인 없이 restart', async () => {
      const { user, calls } = await renderDetail(works({ settings: { [id]: heldSetting(createObserved({ agentState: null, message: 'ImagePullBackOff' })) } }))
      await user.click(await screen.findByTestId('agent-runtime-start'))
      await waitFor(() => expect(calls.actions).toEqual(['restart']))
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })

    // 서버 판정(pendingApply)이 없어도 하던 일이 있으면(WP-2018) 재시작은 확인 창을 먼저 거친다 — 확인 뒤에도 미룬 실패와 달리 start 로 보낸다.
    test('서버 판정이 없으면(pendingApply null) 배너 없이 재시작은 확인 뒤 start', async () => {
      const { user, calls } = await renderDetail(works({ settings: { [id]: heldSetting(working(), null) } }))
      expect(await screen.findByTestId('agent-runtime-status')).toHaveTextContent('오류')
      expect(screen.queryByTestId('agent-runtime-apply-pending')).not.toBeInTheDocument()
      await user.click(screen.getByTestId('agent-runtime-start'))
      const dialog = await screen.findByRole('alertdialog')
      expect(dialog).toHaveTextContent('지금 재시작할까요?')
      expect(calls.actions).toEqual([])
      await user.click(within(dialog).getByRole('button', { name: '재시작' }))
      await waitFor(() => expect(calls.actions).toEqual(['start']))
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
  })

  test('옛 서버 응답(agentIssueKeys 없음)이면 확인 창은 agentIssueKey 하나로 적는다 (WP-1409)', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-319' })
    const { user } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-restart'))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('WD-319')
  })

  // 「새 작업 받기」 스위치(WP-1514) — 끄면 하던 일은 마치고 새 이슈를 가져가지 않는다. 종료는 하던 일을 끊으니 일하는 중이면 확인 창.
  test('실행 중이면 「새 작업 받기」 스위치가 켜져 있고, 끄면 PUT {acceptNewWork:false} 뒤 「새 작업 안 받음」이 보인다 (WP-1514)', async () => {
    const setting = createSetting(id, { status: 'RUNNING', desired: 'RUN', observed: createObserved({ agentState: 'IDLE' }) })
    const { user, calls } = await renderDetail(works({ settings: { [id]: setting } }))
    const toggle = await screen.findByRole('switch', { name: '새 작업 받기' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByText('새 작업 안 받음')).not.toBeInTheDocument()
    await user.click(toggle)
    await waitFor(() => expect(calls.acceptNewWorks).toEqual([{ acceptNewWork: false }]))
    expect(await screen.findByTestId('agent-new-work-paused')).toHaveTextContent('새 작업 안 받음')
    expect(screen.getByRole('switch', { name: '새 작업 받기' })).toHaveAttribute('aria-checked', 'false')
    // 스위치는 시작·종료가 아니다 — 실행 요청은 가지 않는다.
    expect(calls.actions).toEqual([])
  })

  test('「새 작업 받기」 PUT 이 실패하면 스위치가 다시 켜짐으로 돌아가고 표시 없이 오류 토스트 (WP-1514)', async () => {
    const setting = createSetting(id, { status: 'RUNNING', desired: 'RUN', observed: createObserved({ agentState: 'IDLE' }) })
    const { user, calls } = await renderDetail(works({ settings: { [id]: setting }, failWrites: { status: 500, message: '서버 오류가 났어요' } }))
    await user.click(await screen.findByRole('switch', { name: '새 작업 받기' }))
    await waitFor(() => expect(calls.acceptNewWorks).toEqual([{ acceptNewWork: false }]))
    expect(await screen.findByText('서버 오류가 났어요')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('switch', { name: '새 작업 받기' })).toHaveAttribute('aria-checked', 'true'))
    expect(screen.queryByTestId('agent-new-work-paused')).not.toBeInTheDocument()
  })

  test('스위치가 꺼진 채로 저장돼 있으면 꺼짐과 「새 작업 안 받음」이 보인다 (WP-1514)', async () => {
    const setting = createSetting(id, { status: 'RUNNING', desired: 'RUN', acceptNewWork: false, observed: createObserved({ agentState: 'WORKING', agentIssueKeys: ['WP-1'] }) })
    await renderDetail(works({ settings: { [id]: setting } }))
    expect(await screen.findByRole('switch', { name: '새 작업 받기' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('agent-new-work-paused')).toHaveTextContent('새 작업 안 받음')
  })

  test('종료된 AI(desired STOP)에는 「새 작업 받기」 스위치가 없다 (WP-1514)', async () => {
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'OFF', desired: 'STOP' }) } }))
    expect(await screen.findByTestId('agent-runtime-status')).toHaveTextContent('종료됨')
    expect(screen.queryByRole('switch', { name: '새 작업 받기' })).not.toBeInTheDocument()
  })

  test('정지 확인 못 한 종료(OFF_UNCONFIRMED)는 「종료됨」과 사유가 보이고 「시작」이 활성이며 「종료」·「재시작」·새 작업 받기 스위치는 없다 (WP-3056)', async () => {
    const setting = createSetting(id, {
      status: 'OFF_UNCONFIRMED',
      desired: 'STOP',
      observed: createObserved({ message: '실행 위치 연결 끊김 — 정지 확인 못 함' }),
    })
    await renderDetail(works({ settings: { [id]: setting } }))
    expect(await screen.findByTestId('agent-runtime-status')).toHaveTextContent('종료됨')
    expect(screen.getByTestId('agent-runtime-detail')).toHaveTextContent('실행 위치 연결 끊김 — 정지 확인 못 함')
    expect(screen.queryByText('작업 중')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-runtime-start')).toBeEnabled())
    expect(screen.queryByTestId('agent-runtime-restart')).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: '새 작업 받기' })).not.toBeInTheDocument()
  })

  // 「동시 진행」(WP-1754) — 한 번에 맡는 이슈 수. 템플릿 기본값을 고르면 null 을 보내 기본을 따른다.
  describe('동시 진행', () => {
    const running = () => createSetting(id, { status: 'RUNNING', desired: 'RUN', observed: createObserved({ agentState: 'IDLE' }) })

    // 상세는 AI 한 명 자리 조회(/runtime-setting/slots)도, 전체 AI 목록(/me/ai-agents)도 읽지 않는다(WP-2823).
    test('실행 중이면 「동시 진행」 행에 「1개」(기본 표시 없음)가 보이고, 진행 중 문구는 없으며, 2개를 고르면 PUT {slotLimit:2}, 기본값을 다시 고르면 {slotLimit:null} — /me/ai-agents 는 부르지 않는다', async () => {
      const { user, calls, queryClient } = await renderDetail(works({ settings: { [id]: running() } }))
      // AI별 막대용 캐시(WP-1754) — 상세는 구독하지 않지만, 상한을 바꾸면 무효화돼 AI별 화면이 다시 읽어야 한다.
      queryClient.setQueryData(aiAgentsKeys.scope('ALL'), { agents: [], slotLimit: 5 })
      const row = await screen.findByTestId('agent-slot-limit')
      expect(row).toHaveTextContent('동시 진행')
      expect(row).not.toHaveTextContent('진행 중')
      const trigger = screen.getByRole('combobox', { name: '동시 진행' })
      // 선택값에는 「(기본)」을 붙이지 않고, 목록 항목에만 붙인다(WP-2823).
      expect(trigger).toHaveTextContent(/^1개$/)
      await user.click(trigger)
      expect(within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual(['1개 (기본)', '2개', '3개', '5개', '10개', '15개', '20개'])
      await user.click(screen.getByRole('option', { name: '2개' }))
      await waitFor(() => expect(calls.slotLimits).toEqual([{ slotLimit: 2 }]))
      await waitFor(() => expect(queryClient.getQueryState(aiAgentsKeys.scope('ALL'))?.isInvalidated).toBe(true))
      await waitFor(() => expect(screen.getByRole('combobox', { name: '동시 진행' })).toHaveTextContent('2개'))
      expect(screen.getByTestId('agent-slot-limit')).not.toHaveTextContent('진행 중')
      // 실행 요청은 가지 않는다 — 다시 띄우지 않는다.
      expect(calls.actions).toEqual([])
      await user.click(screen.getByRole('combobox', { name: '동시 진행' }))
      await user.click(await screen.findByRole('option', { name: '1개 (기본)' }))
      await waitFor(() => expect(calls.slotLimits).toEqual([{ slotLimit: 2 }, { slotLimit: null }]))
      expect(calls.rosterReads).toBe(0)
      expect(calls.slotsReads).toBe(0)
    })

    test('「새 작업 받기」와 「동시 진행」은 같은 설정 상자(agent-run-settings) 안에 있다 (WP-2823)', async () => {
      await renderDetail(works({ settings: { [id]: running() } }))
      const box = await screen.findByTestId('agent-run-settings')
      expect(within(box).getByTestId('agent-accept-new-work')).toBeInTheDocument()
      expect(within(box).getByTestId('agent-slot-limit')).toBeInTheDocument()
    })

    test('종료된 AI 에도 「동시 진행」 행이 보이고 「지금 n개」 말은 없으며 자리 조회도 부르지 않는다', async () => {
      const { calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'OFF', desired: 'STOP' }) } }))
      const row = await screen.findByTestId('agent-slot-limit')
      expect(row).toHaveTextContent('동시 진행')
      expect(row).not.toHaveTextContent('진행 중')
      expect(screen.getByRole('combobox', { name: '동시 진행' })).toHaveTextContent(/^1개$/)
      expect(calls.slotsReads).toBe(0)
      expect(calls.rosterReads).toBe(0)
    })

    test('20개를 고르면 PUT {slotLimit:20} 이고 트리거에 20개가 보인다 (WP-2239)', async () => {
      const { user, calls } = await renderDetail(works({ settings: { [id]: running() } }))
      await user.click(await screen.findByRole('combobox', { name: '동시 진행' }))
      await user.click(await screen.findByRole('option', { name: '20개' }))
      await waitFor(() => expect(calls.slotLimits).toEqual([{ slotLimit: 20 }]))
      await waitFor(() => expect(screen.getByRole('combobox', { name: '동시 진행' })).toHaveTextContent('20개'))
    })

    test('저장된 값이 선택지 밖(7)이면 목록에 끼워 보인다 (WP-2239)', async () => {
      const setting = createSetting(id, { status: 'RUNNING', desired: 'RUN', slotLimit: 7, effectiveSlotLimit: 7 })
      const { user } = await renderDetail(works({ settings: { [id]: setting } }))
      await user.click(await screen.findByRole('combobox', { name: '동시 진행' }))
      const opts = within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent)
      expect(opts).toEqual(['1개 (기본)', '2개', '3개', '5개', '7개', '10개', '15개', '20개'])
    })

    // 템플릿 기본이 선택지 밖(7)이고 AI 에 고른 값(3)이 있어도 기본을 골라 되돌릴 수 있어야 한다(WP-2239).
    test('템플릿 기본(7)이 선택지 밖이면 「7개 (기본)」이 목록에 있고 고르면 PUT {slotLimit:null} (WP-2239)', async () => {
      const setting = createSetting(id, { status: 'RUNNING', desired: 'RUN', slotLimit: 3, defaultSlotLimit: 7, effectiveSlotLimit: 3 })
      const { user, calls } = await renderDetail(works({ settings: { [id]: setting } }))
      await user.click(await screen.findByRole('combobox', { name: '동시 진행' }))
      const opts = within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent)
      expect(opts).toEqual(['1개', '2개', '3개', '5개', '7개 (기본)', '10개', '15개', '20개'])
      await user.click(screen.getByRole('option', { name: '7개 (기본)' }))
      await waitFor(() => expect(calls.slotLimits).toEqual([{ slotLimit: null }]))
    })

    test('AI 에 고른 값이 있으면 그 값을, 템플릿 기본이 다르면 기본 옆에 「(기본)」을 보인다', async () => {
      const setting = createSetting(id, { status: 'RUNNING', desired: 'RUN', slotLimit: 3, defaultSlotLimit: 2, effectiveSlotLimit: 3 })
      await renderDetail(works({ settings: { [id]: setting } }))
      expect(await screen.findByRole('combobox', { name: '동시 진행' })).toHaveTextContent('3개')
    })
  })

  test('일하는 중에 「종료」를 누르면 확인 창 — 취소면 요청 없음, 「종료」면 POST stop 한 번 (WP-1514)', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WP-1489', agentIssueKeys: ['WP-1489', 'WP-12'] })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    let dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('AI 200 을 종료할까요?')).toBeInTheDocument()
    expect(dialog).toHaveTextContent('하던 작업 WP-1489, WP-12 가 끊기고, 작업 공간의 커밋·push 하지 않은 변경은 지워집니다.')
    expect(dialog).toHaveTextContent('하던 작업을 마치게 하려면 「새 작업 받기」를 먼저 끄세요.')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(calls.actions).toEqual([])

    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '종료' }))
    await waitFor(() => expect(calls.actions).toEqual(['stop']))
  })

  test('알약 설명이 이슈 키가 아니어도(막힘) 현재 이슈 키가 있으면 종료 확인 창이 뜬다 (WP-1514)', async () => {
    const observed = createObserved({ agentState: 'BLOCKED', agentIssueKeys: ['WP-5'] })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('하던 작업 WP-5 가 끊기고')
    expect(calls.actions).toEqual([])
  })

  test('일하지 않는 중(이슈 키 없음)에 「종료」를 누르면 확인 창 없이 바로 POST stop (WP-1514)', async () => {
    const observed = createObserved({ agentState: 'IDLE' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    await waitFor(() => expect(calls.actions).toEqual(['stop']))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  // 종료 게이트의 경계(WP-2018) — 차단된 AI 는 이슈 키가 없어도 하던 일이 있으니 확인을 먼저 거친다.
  test('차단됐는데 이슈 키가 없으면 종료를 확인한다', async () => {
    const observed = createObserved({ agentState: 'BLOCKED' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('AI 200 을 종료할까요?')
    expect(dialog).toHaveTextContent('하던 일이 끊기고, 작업 공간의 커밋·push 하지 않은 변경은 지워집니다.')
    expect(calls.actions).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: '종료' }))
    await waitFor(() => expect(calls.actions).toEqual(['stop']))
  })

  // 키 전용 경로(WP-2018) — 하던 일이 없어도(IDLE) 이슈 키가 있으면 종료를 확인한다(interrupts 항을 빼면 이 테스트가 깨진다).
  test('실행 중 이슈 키가 있으면 종료를 확인한다', async () => {
    const observed = createObserved({ agentState: 'IDLE', agentIssueKeys: ['WP-1234'] })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('하던 작업 WP-1234 가 끊기고')
    expect(calls.actions).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: '종료' }))
    await waitFor(() => expect(calls.actions).toEqual(['stop']))
  })

  // 실패 축(WP-2018) — live 에 failedOn(FAILED+RUN)이 더해져 하던 일이 없어도 이슈 키가 있으면 종료를 확인한다.
  test('실패한 AI 도 이슈 키가 있으면 종료를 확인한다', async () => {
    const observed = createObserved({ agentState: 'IDLE', agentIssueKeys: ['WP-1234'] })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN', observed }) } }))
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('하던 작업 WP-1234 가 끊기고')
    expect(calls.actions).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: '종료' }))
    await waitFor(() => expect(calls.actions).toEqual(['stop']))
  })

  // 실패 축의 하던 일 쪽(WP-2018) — FAILED+RUN 도 차단됨이면 이슈 키가 없어도 interrupts 가 확인 창을 먼저 띄운다.
  test('실패하고 차단됐는데 이슈 키가 없으면 종료를 확인한다', async () => {
    const observed = createObserved({ agentState: 'BLOCKED' })
    const { user, calls } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN', observed }) } }))
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('하던 일이 끊기고')
    expect(calls.actions).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: '종료' }))
    await waitFor(() => expect(calls.actions).toEqual(['stop']))
  })

  // ⋯ 메뉴(WP-2823) — 작업 화면 보기·재시작·종료는 「실행」 카드의 메뉴 안에 있다.
  const runningSetting = (over: Parameters<typeof createSetting>[1] = {}) =>
    createSetting(id, { status: 'RUNNING', desired: 'RUN', observed: createObserved({ agentState: 'WORKING' }), ...over })

  test('머리 제목은 이름만 담고 방식 이름은 「실행 · <방식>」 제목에 있다 (WP-2823)', async () => {
    await renderDetail(works({ settings: { [id]: runningSetting() } }))
    const group = await screen.findByTestId('agent-run-group')
    expect(within(group).getByRole('heading', { name: '실행 · Claude Code' })).toBeInTheDocument()
    const frame = screen.getByTestId('agent-detail-page')
    expect(within(frame).getByRole('heading', { level: 1 })).not.toHaveTextContent('Claude Code')
  })

  test('실행 중이면 요약 카드에 사용량 한 줄(CPU 0.3/상한코어 · 메모리 · 환경)이 보이고 옛 stats 칸은 없다 (WP-2823)', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-319', cpuMillicores: 300, memoryBytes: 2.4 * 1024 ** 3 })
    await renderDetail(works({ settings: { [id]: runningSetting({ observed }) } }))
    const card = await screen.findByTestId('agent-run-card')
    const usage = within(card).getByTestId('agent-runtime-usage')
    expect(usage).toHaveTextContent('CPU 0.3/8코어 · 메모리 2.4 / 16 GiB · 운영')
    // 좁은 화면에서도 실행 환경 이름까지 보이게 자르지 않고 줄바꿈한다(WP-2823 리뷰 후속).
    expect(usage).not.toHaveClass('truncate')
    expect(screen.queryByTestId('agent-runtime-stats')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-runtime-metrics-unavailable')).not.toBeInTheDocument()
  })

  test('실행 환경이 사용량을 잴 수 없다고 알려 왔으면 사용량 줄이 「사용량 알 수 없음」으로 시작하고 이유는 줄의 화면 읽기 글로 한 번만 읽힌다 — title 없음, ⓘ 힌트는 짧은 이름만 (WP-1280·WP-2823·WP-2836)', async () => {
    const blind = runningSetting({ effectiveLocation: createLocation({ metricsAvailable: false }) })
    await renderDetail(works({ settings: { [id]: blind } }))
    const usage = await screen.findByTestId('agent-runtime-usage')
    expect(usage.textContent).toMatch(/^사용량 알 수 없음/)
    expect(usage).not.toHaveAttribute('title')
    // 줄을 차례로 읽어도 이유가 들리게 화면 읽기 글로 정확히 한 번 둔다.
    expect(usage.textContent?.split('metrics-server').length).toBe(2)
    expect(usage.querySelector('.sr-only')).toHaveTextContent('metrics-server')
    // 힌트(마우스 분기: 포커스 받는 span)는 이름 없는 자리가 아니다 — 아이콘이 짧은 이름을 준다.
    const hint = screen.getByTestId('agent-runtime-usage-reason')
    expect(hint).toHaveAttribute('tabindex', '0')
    expect(within(hint).getByRole('img')).toHaveAccessibleName('사용량을 잴 수 없는 이유')
    expect(hint).not.toHaveAttribute('title')
    // 키보드로 닿으면 툴팁이 눈에는 이유를 보이되, 화면 읽기에는 아이콘의 짧은 이름 한 번만 — 같은 글을 설명(aria-describedby)으로 다시 내지 않는다(WP-2836 리뷰 후속).
    act(() => hint.focus())
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('사용량을 잴 수 없는 이유')
    expect(tip.textContent).not.toContain('metrics-server')
    expect(hint).not.toHaveAttribute('aria-describedby')
    // 눈에 보이는 툴팁 본문에는 이유가 있다(줄의 화면 읽기 글 + 툴팁 본문 = 2).
    expect(screen.getAllByText(/metrics-server/)).toHaveLength(2)
  })

  test('실행 중이면 메뉴에 작업 화면 보기·재시작·종료 셋이 있다 (WP-2823)', async () => {
    const { user } = await renderDetail(works({ settings: { [id]: runningSetting() } }))
    await openRunMenu(user)
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['작업 화면 보기', '재시작', '종료'])
  })

  test('재시작 요청이 진행 중이면 메뉴를 다시 열어도 종료 항목이 비활성이다 (WP-2823)', async () => {
    // 응답이 오지 않는 재시작 요청 — pendingReq 동안 종료 항목은 막혀야 한다(옛 종료 단추와 같다).
    const pendingRestart = http.post(`/api/v1/admin/agents/:id/runtime-setting/restart`, () => new Promise<never>(() => {}))
    const { user } = await renderDetail(works({ settings: { [id]: runningSetting({ observed: createObserved({ agentState: 'IDLE' }) }) }, extraHandlers: [pendingRestart] }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-runtime-restart'))
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    await openRunMenu(user)
    const stop = await screen.findByTestId('agent-runtime-stop')
    await waitFor(() => expect(stop).toHaveAttribute('aria-disabled', 'true'))
  })

  test('실행 중인데 아직 보고가 없으면 둘째 줄에 실행 환경 이름이 보인다 (WP-2823)', async () => {
    await renderDetail(works({ settings: { [id]: runningSetting({ observed: null }) } }))
    const card = await screen.findByTestId('agent-run-card')
    await waitFor(() => expect(card).toHaveTextContent('실행 환경 운영'))
    expect(screen.queryByTestId('agent-runtime-usage')).not.toBeInTheDocument()
  })

  test('시작 중이면 붙을 작업 화면이 없어 메뉴에 작업 화면 보기가 없다 (WP-1277)', async () => {
    const { user } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'STARTING', desired: 'RUN' }) } }))
    expect(await screen.findByTestId('agent-runtime-status')).toBeInTheDocument()
    await openRunMenu(user)
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['재시작', '종료'])
    expect(screen.queryByTestId('agent-screen-open')).not.toBeInTheDocument()
  })

  test('쉴 때 적용 대기(APPLY_PENDING)면 작업 화면 보기가 메뉴에 있다 (WP-1277)', async () => {
    const { user } = await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'APPLY_PENDING', desired: 'RUN', pendingApply: 'AT_IDLE', observed: createObserved({ agentState: 'IDLE' }) }) } }))
    await openRunMenu(user)
    expect(await screen.findByTestId('agent-screen-open')).toHaveTextContent('작업 화면 보기')
  })

  test('종료됨(OFF)이면 ⋯ 메뉴가 없다 (WP-2823)', async () => {
    await renderDetail(works())
    expect(await screen.findByTestId('agent-runtime-status')).toHaveTextContent('종료됨')
    expect(screen.queryByTestId('agent-run-menu')).not.toBeInTheDocument()
  })

  test('실패(FAILED, 원하는 상태 RUN)면 메뉴에 재시작·종료가 없고 재시작 단추가 바로 보인다 (WP-2823)', async () => {
    await renderDetail(works({ settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN', observed: createObserved({ message: 'ImagePullBackOff' }) }) } }))
    expect(await screen.findByTestId('agent-runtime-start')).toHaveTextContent('재시작')
    expect(screen.queryByTestId('agent-runtime-restart')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-run-menu')).not.toBeInTheDocument()
  })

  test('메뉴의 「작업 화면 보기」를 누르면 작업 화면 대화상자가 열린다 (WP-1277·WP-2823)', async () => {
    // 대화상자가 여는 화면 세션은 409 로 끝내 소켓·터미널 없이 대화상자 열림만 본다(연결은 agentScreenDialog.test 가 본다).
    server.use(http.post(`/api/v1/admin/agents/${id}/screen-sessions`, () => HttpResponse.json({ message: '실행 중인 AI만 작업 화면을 볼 수 있어요' }, { status: 409 })))
    const { user } = await renderDetail(works({ settings: { [id]: runningSetting() } }))
    await openRunMenu(user)
    await user.click(await screen.findByTestId('agent-screen-open'))
    expect(await screen.findByTestId('agent-screen-dialog')).toBeInTheDocument()
  })

  test('사용량을 잴 수 있는 실행 환경이면 CPU·메모리 값이 줄에 보인다', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-319', cpuMillicores: 1200, memoryBytes: 3 * 1024 ** 3 })
    await renderDetail(works({ settings: { [id]: runningSetting({ observed }) } }))
    const usage = await screen.findByTestId('agent-runtime-usage')
    expect(usage).toHaveTextContent('CPU 1.2/8코어')
    expect(usage).toHaveTextContent('메모리 3.0 / 16 GiB')
    expect(usage).not.toHaveAttribute('title')
  })

  test('저장된 실행 환경은 꽉 찼어도 초안에서 「워크스페이스 기본」을 고르면 기본 환경 자리로 판정해 시작이 열린다', async () => {
    const locations = [
      createLocation({ id: 1, isDefault: true, capacity: 4, used: 1 }),
      createLocation({ id: 2, name: 'PoC', isDefault: false, capacity: 2, used: 2 }),
    ]
    const { user } = await renderDetail(works({ settings: { [id]: createSetting(id, { locationId: 2 }) }, locations }))
    await waitFor(() => expect(screen.getByTestId('agent-run-group')).toHaveTextContent('실행 환경에 여유가 없습니다'))
    await user.click(screen.getByTestId('agent-runtime-location'))
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: /워크스페이스 기본/ }))
    const start = await screen.findByRole('button', { name: '저장하고 시작' })
    await waitFor(() => expect(start).toBeEnabled())
  })

  test('저장된 방식이 정의 목록에서 빠졌으면 「(지원 끝남)」 카드를 지금 방식으로 보이고 다른 방식으로 바꾸면 실행 설정을 지운다', async () => {
    const { user, calls } = await renderDetail(
      works({ settings: { [id]: createSetting(id, { templateName: 'old-runner', templateMissing: true }) } }),
    )
    const old = await screen.findByTestId('agent-run-mode-old-runner')
    expect(old).toHaveAttribute('aria-checked', 'true')
    expect(old).toHaveTextContent('old-runner (지원 끝남)')
    expect(screen.getByTestId('agent-run-mode-unsupported')).toBeInTheDocument()
    await user.click(screen.getByTestId('agent-run-mode-EXTERNAL'))
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    await user.click(await screen.findByTestId('agent-run-mode-confirm-apply'))
    // 작업 공간에서 떠나는 길 — 실행 방식 PUT(EXTERNAL, 이미 그 값이라 아무것도 안 바뀜)이 아니라 실행 설정 삭제.
    await waitFor(() => expect(calls.settingDeletes).toBe(1))
    expect(calls.runtimes).toEqual([])
  })

  test('작업 공간끼리 실행 방식을 바꾸면 지금 저장된 실행 위치를 이어받아 저장한다 (WP-1751)', async () => {
    const { user, calls } = await renderDetail(
      works({ templates: [...TEMPLATES, CODEX_TEMPLATE], settings: { [id]: createSetting(id, { locationId: 5 }) } }),
    )
    await user.click(await screen.findByTestId('agent-run-mode-codex'))
    await screen.findByTestId('agent-run-mode-pending')
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    await user.click(await screen.findByTestId('agent-run-mode-confirm-apply'))
    await waitFor(() => expect(calls.saves).toHaveLength(1))
    expect(calls.saves[0].templateName).toBe('codex')
    expect(calls.saves[0].locationId).toBe(5)
  })

  test('외부 방식에서 작업 공간 방식으로 바꾸면 이어받을 위치가 없어 워크스페이스 기본(null)으로 저장한다 (WP-1751)', async () => {
    const { user, calls } = await renderDetail({
      agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'EXTERNAL' }),
      templates: [...TEMPLATES, CODEX_TEMPLATE],
      claudeFor: [id],
    })
    await user.click(await screen.findByTestId('agent-run-mode-codex'))
    await screen.findByTestId('agent-run-mode-pending')
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    await user.click(await screen.findByTestId('agent-run-mode-confirm-apply'))
    await waitFor(() => expect(calls.saves).toHaveLength(1))
    expect(calls.saves[0].templateName).toBe('codex')
    expect(calls.saves[0].locationId).toBeNull()
  })

  test('자동 발급 키가 아직 없으면 다음 교체 안내를 그리지 않는다', async () => {
    await renderDetail(works())
    await screen.findByTestId('agent-managed-keys-group')
    expect(screen.queryByTestId('agent-key-next-rotation')).not.toBeInTheDocument()
  })

  test('다음 교체 ○○ 무렵 — 가장 새로 받은 자동 발급 키의 만료 7일 전', async () => {
    const older = { ...NOW_KEY, id: 1, expiresAt: '2026-11-30T12:00:00Z' }
    const newest = { ...NOW_KEY, id: 2, expiresAt: '2026-12-20T12:00:00Z' }
    // 폐기된 더 새 키는 세지 않는다.
    const revoked = { ...NOW_KEY, id: 3, expiresAt: '2027-01-30T12:00:00Z', revokedAt: '2026-11-01T00:00:00Z' }
    await renderDetail({ ...works(), keys: [older, newest, revoked] })
    const note = await screen.findByTestId('agent-key-next-rotation')
    expect(note).toHaveTextContent(`다음 교체 ${formatDateMonthDayPadded('2026-12-13T12:00:00Z')} 무렵`)
    expect(note).not.toHaveTextContent(formatDateMonthDayPadded('2026-12-20T12:00:00Z'))
    expect(within(screen.getByTestId('agent-managed-keys-group')).queryByText('Works 가 관리')).not.toBeInTheDocument()
  })
})

describe('Works 실행 AI — 저장소 연결(WP-1268)', () => {
  const id = 200
  const projects = [
    ...PROJECTS,
    { projectKey: 'WP', name: 'Works', repositoryUrl: 'git@github.com:a/wp.git', repositoryBranch: 'main', repositoryHost: 'github.com' },
    { projectKey: 'TTP', name: 'TTP', repositoryUrl: 'https://gitlab.iacloud.kr/t/ttp.git', repositoryBranch: 'main', repositoryHost: 'gitlab.iacloud.kr' },
  ]
  const works = (over: Partial<Opts> = {}): Opts => ({
    agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' }),
    settings: { [id]: createSetting(id) },
    claudeFor: [id],
    projects,
    repoCredentials: [repoCred(1, 'github.com')],
    ...over,
  })

  test('AI 계정 아래에 「저장소 연결」 묶음 — 필요한 호스트별로 연결됨·연결 안 됨 줄과 단추를 보인다', async () => {
    await renderDetail(works())
    const group = await screen.findByTestId('agent-repo-group')
    expect(group).toHaveTextContent('저장소 연결')
    expect(group).not.toHaveTextContent('반영')
    const github = await screen.findByTestId('agent-repo-row-github.com')
    expect(github).toHaveTextContent('GitHub')
    expect(github).toHaveTextContent('WD · WP 프로젝트 저장소')
    expect(github).toHaveTextContent('최근 사용 5분 전')
    expect(within(github).getByTestId('agent-repo-reconnect-github.com')).toBeInTheDocument()
    expect(within(github).getByTestId('agent-repo-revoke-github.com')).toBeInTheDocument()
    const gitlab = screen.getByTestId('agent-repo-row-gitlab.iacloud.kr')
    expect(gitlab).toHaveTextContent('GitLab')
    expect(gitlab).toHaveTextContent('연결 안 됨')
    expect(gitlab).toHaveTextContent('TTP 프로젝트 저장소')
    expect(within(gitlab).getByTestId('agent-repo-connect-gitlab.iacloud.kr')).toBeInTheDocument()
    // 필요한 호스트 먼저, 호스트 순 — AI 계정 묶음 바로 아래.
    const order = screen.getAllByTestId(/^agent-(ai-account|repo|work-settings)-group$/).map((e) => e.dataset.testid)
    expect(order).toEqual(['agent-ai-account-group', 'agent-repo-group', 'agent-work-settings-group'])
  })

  test('최근 사용이 없으면 「없음」, 필요 없는데 등록된 호스트는 프로젝트 줄 없이 같은 모양으로 붙는다', async () => {
    await renderDetail(works({ repoCredentials: [repoCred(1, 'github.com', { lastUsedAt: null }), repoCred(2, 'ghe.example.com')] }))
    expect(await screen.findByTestId('agent-repo-row-github.com')).toHaveTextContent('최근 사용 없음')
    const extra = screen.getByTestId('agent-repo-row-ghe.example.com')
    expect(extra).not.toHaveTextContent('프로젝트 저장소')
    expect(within(extra).getByTestId('agent-repo-revoke-ghe.example.com')).toBeInTheDocument()
  })

  test('저장소 토큰이 필요 없는 방식(요구에 repo 없음)이면 묶음도 켜기 전 확인 항목도 없다', async () => {
    const template = { ...TEMPLATES[1], requires: ['claude'] }
    await renderDetail(works({ templates: [TEMPLATES[0], template] }))
    await screen.findByTestId('agent-ai-account-group')
    expect(screen.queryByTestId('agent-repo-group')).not.toBeInTheDocument()
    await screen.findByTestId('agent-runtime-checks')
    expect(screen.queryByTestId('agent-runtime-check-repos')).not.toBeInTheDocument()
  })

  test('연결하기 — 호스트는 고정, 토큰이 짧으면 저장이 닫혀 있고 저장하면 POST {kind, host, token}(공백 제거) 후 닫힌다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    expect(within(dialog).getByTestId('agent-repo-host')).toHaveValue('gitlab.iacloud.kr')
    expect(within(dialog).getByTestId('agent-repo-host')).toHaveAttribute('readonly')
    expect(within(dialog).getByTestId('agent-repo-kind-gitlab')).toBeChecked()
    expect(dialog).toHaveTextContent('api·write_repository 범위 토큰')
    const save = within(dialog).getByTestId('agent-repo-save')
    await user.type(within(dialog).getByTestId('agent-repo-token'), 'short')
    expect(save).toBeDisabled()
    await user.clear(within(dialog).getByTestId('agent-repo-token'))
    await user.type(within(dialog).getByTestId('agent-repo-token'), '  glpat-0123456789abcdefghij  ')
    await user.click(save)
    await waitFor(() => expect(calls.repoRegisters).toEqual([{ kind: 'GITLAB', host: 'gitlab.iacloud.kr', token: 'glpat-0123456789abcdefghij' }]))
    await waitFor(() => expect(screen.queryByTestId('agent-repo-dialog')).not.toBeInTheDocument())
    // 목록을 다시 읽어 그 호스트가 연결됨으로 바뀐다.
    await waitFor(() => expect(screen.getByTestId('agent-repo-row-gitlab.iacloud.kr')).toHaveTextContent('최근 사용 없음'))
  })

  test('다시 연결 — 대화상자를 열어 같은 호스트로 POST 하고 원문은 다시 열어도 비어 있다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-reconnect-github.com'))
    let dialog = await screen.findByTestId('agent-repo-dialog')
    expect(dialog).toHaveTextContent('Contents·Pull requests 쓰기 권한 토큰')
    await user.type(within(dialog).getByTestId('agent-repo-token'), 'github_pat_0123456789abcdef')
    await user.click(within(dialog).getByTestId('agent-repo-save'))
    await waitFor(() => expect(calls.repoRegisters).toEqual([{ kind: 'GITHUB', host: 'github.com', token: 'github_pat_0123456789abcdef' }]))
    await waitFor(() => expect(screen.queryByTestId('agent-repo-dialog')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('agent-repo-reconnect-github.com'))
    dialog = await screen.findByTestId('agent-repo-dialog')
    expect(within(dialog).getByTestId('agent-repo-token')).toHaveValue('')
  })

  test('+ 다른 호스트 추가 — 호스트를 적으면 종류를 짐작하고(직접 고른 종류는 존중), 형식이 틀리면 저장이 닫힌다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-add'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    const host = within(dialog).getByTestId('agent-repo-host')
    await user.type(host, 'https://git.example.com')
    expect(within(dialog).getByTestId('agent-repo-save')).toBeDisabled()
    expect(dialog).toHaveTextContent('호스트 이름만 입력')
    // WP-1901 리뷰 반려 — 형식 검증은 입력하는 도중의 안내라 polite(status) 이고 호스트 칸이 가리킨다.
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(within(dialog).getByText(/호스트 이름만 입력/)).toHaveAttribute('role', 'status')
    expect(host).toHaveAttribute('aria-invalid', 'true')
    expect(host.getAttribute('aria-describedby')).toBe(within(dialog).getByText(/호스트 이름만 입력/).id)
    await user.clear(host)
    await user.type(host, ' GHE.GitHub.example.com ')
    expect(within(dialog).getByTestId('agent-repo-kind-github')).toBeChecked()
    await user.click(within(dialog).getByTestId('agent-repo-kind-gitlab'))
    await user.clear(host)
    await user.type(host, 'github.acme.io')
    expect(within(dialog).getByTestId('agent-repo-kind-gitlab')).toBeChecked()
    await user.type(within(dialog).getByTestId('agent-repo-token'), 'tok_0123456789abcdef')
    await user.click(within(dialog).getByTestId('agent-repo-save'))
    await waitFor(() => expect(calls.repoRegisters).toEqual([{ kind: 'GITLAB', host: 'github.acme.io', token: 'tok_0123456789abcdef' }]))
  })

  test('연결 끊기 — 확인 창에서 취소하면 보내지 않고, 확인하면 DELETE 후 「연결 안 됨」이 된다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-revoke-github.com'))
    const dialog = await screen.findByTestId('agent-repo-revoke-dialog')
    expect(dialog).toHaveTextContent('github.com 연결을 끊을까요?')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(calls.repoRevokes).toEqual([])
    await user.click(screen.getByTestId('agent-repo-revoke-github.com'))
    await user.click(await screen.findByTestId('agent-repo-revoke-confirm'))
    await waitFor(() => expect(calls.repoRevokes).toEqual([1]))
    await waitFor(() => expect(screen.getByTestId('agent-repo-row-github.com')).toHaveTextContent('연결 안 됨'))
  })

  test('등록이 실패하면 오류 알림을 띄우고 대화상자와 입력을 그대로 둔다', async () => {
    const { user } = await renderDetail(works({ failRepoRegister: { status: 400, message: '토큰 형식이 올바르지 않아요' } }))
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    await user.type(within(dialog).getByTestId('agent-repo-token'), 'glpat-0123456789abcdefghij')
    await user.click(within(dialog).getByTestId('agent-repo-save'))
    expect(await screen.findByText('토큰 형식이 올바르지 않아요')).toBeInTheDocument()
    expect(screen.getByTestId('agent-repo-dialog')).toBeInTheDocument()
    expect(within(screen.getByTestId('agent-repo-dialog')).getByTestId('agent-repo-token')).toHaveValue('glpat-0123456789abcdefghij')
  })

  // ── 호스트·토큰 칸 Enter = 「연결하기」/「변경」 단추(WP-1627) ──
  // 단추와 같은 조건(호스트·토큰 길이·처리 중)일 때만 보내고, 한글 조합 Enter·같은 틱 연타는 보내지 않는다.

  test('연결하기 — 토큰 칸에서 Enter 를 누르면 단추를 누른 것처럼 POST 하고 닫힌다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.paste('glpat-0123456789abcdefghij')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls.repoRegisters).toEqual([{ kind: 'GITLAB', host: 'gitlab.iacloud.kr', token: 'glpat-0123456789abcdefghij' }]))
    await waitFor(() => expect(screen.queryByTestId('agent-repo-dialog')).not.toBeInTheDocument())
  })

  test('다시 연결(변경) — 읽기 전용 호스트 칸에서 Enter 를 눌러도 같은 호스트로 저장한다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-reconnect-github.com'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.paste('github_pat_0123456789abcdef')
    await user.click(within(dialog).getByTestId('agent-repo-host'))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls.repoRegisters).toEqual([{ kind: 'GITHUB', host: 'github.com', token: 'github_pat_0123456789abcdef' }]))
  })

  test('+ 다른 호스트 추가 — 토큰이 짧거나 호스트 형식이 틀리면 Enter 로 보내지 않고, 다 채우면 호스트 칸 Enter 로 보낸다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-add'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    const host = within(dialog).getByTestId('agent-repo-host')
    await user.click(host)
    await user.paste('git.example.com')
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.paste('short')
    await user.keyboard('{Enter}')
    await user.clear(host)
    await user.click(host)
    await user.paste('https://git.example.com')
    await user.clear(within(dialog).getByTestId('agent-repo-token'))
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.paste('tok_0123456789abcdef')
    await user.keyboard('{Enter}')
    await new Promise((r) => setTimeout(r, 50))
    expect(calls.repoRegisters).toEqual([])
    await user.clear(host)
    await user.click(host)
    await user.paste('git.example.com')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls.repoRegisters).toEqual([{ kind: 'GITLAB', host: 'git.example.com', token: 'tok_0123456789abcdef' }]))
  })

  test.each([
    ['조합 중(isComposing)', { isComposing: true }],
    ['keyCode 229(Safari 조합 확정)', { keyCode: 229 }],
  ])('%s Enter 는 보내지 않는다', async (_label, init) => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    const token = within(dialog).getByTestId('agent-repo-token')
    await user.click(token)
    await user.paste('glpat-0123456789abcdefghij')
    fireEvent.keyDown(token, { key: 'Enter', ...init })
    await new Promise((r) => setTimeout(r, 50))
    expect(calls.repoRegisters).toEqual([])
    expect(screen.getByTestId('agent-repo-dialog')).toBeInTheDocument()
  })

  // isPending 은 다시 그린 뒤에야 켜진다 — 같은 틱 Enter 두 번에도 한 번만 보내야 토큰이 두 번 등록(이전 것 폐기)되지 않는다.
  test('같은 틱에 Enter 를 두 번 눌러도 한 번만 보낸다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    const token = within(dialog).getByTestId('agent-repo-token')
    await user.click(token)
    await user.paste('glpat-0123456789abcdefghij')
    act(() => {
      token.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      token.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await waitFor(() => expect(screen.queryByTestId('agent-repo-dialog')).not.toBeInTheDocument())
    expect(calls.repoRegisters).toHaveLength(1)
  })

  test('Enter 뒤 같은 틱에 「연결하기」를 눌러도 한 번만 보낸다', async () => {
    const { user, calls } = await renderDetail(works())
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    const token = within(dialog).getByTestId('agent-repo-token')
    await user.click(token)
    await user.paste('glpat-0123456789abcdefghij')
    const save = within(dialog).getByTestId('agent-repo-save')
    act(() => {
      token.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      save.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await waitFor(() => expect(screen.queryByTestId('agent-repo-dialog')).not.toBeInTheDocument())
    expect(calls.repoRegisters).toHaveLength(1)
  })

  // 요청 중에 창을 닫고 다른 호스트 창을 열었으면, 늦게 끝난 앞 요청이 새 창을 닫지 않는다(입력 중이던 토큰을 잃지 않게).
  test('보낸 뒤 취소하고 다른 창을 열면, 앞 요청이 끝나도 새 창은 열려 있다', async () => {
    const { user, calls } = await renderDetail(works())
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    server.use(
      http.post('/api/v1/admin/agents/:id/repo-credentials', async ({ request }) => {
        calls.repoRegisters.push((await request.json()) as { kind: string; host: string; token: string })
        await held
        return HttpResponse.json({ id: 300, kind: 'GITLAB', host: 'gitlab.iacloud.kr', createdAt: new Date().toISOString(), lastUsedAt: null }, { status: 201 })
      }),
    )
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    let dialog = await screen.findByTestId('agent-repo-dialog')
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.paste('glpat-0123456789abcdefghij')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls.repoRegisters).toHaveLength(1))
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await user.click(screen.getByTestId('agent-repo-add'))
    dialog = await screen.findByTestId('agent-repo-dialog')
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.paste('tok_typing')
    await act(async () => release())
    expect(await screen.findByText('gitlab.iacloud.kr 저장소를 연결했어요')).toBeInTheDocument()
    expect(screen.getByTestId('agent-repo-dialog')).toBeInTheDocument()
    expect(within(screen.getByTestId('agent-repo-dialog')).getByTestId('agent-repo-token')).toHaveValue('tok_typing')
  })

  test('등록이 실패해 창이 남으면 다시 Enter 로 보낼 수 있다', async () => {
    const { user, calls } = await renderDetail(works({ failRepoRegister: { status: 400, message: '토큰 형식이 올바르지 않아요' } }))
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    const dialog = await screen.findByTestId('agent-repo-dialog')
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.paste('glpat-0123456789abcdefghij')
    await user.keyboard('{Enter}')
    expect(await screen.findByText('토큰 형식이 올바르지 않아요')).toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByTestId('agent-repo-save')).toBeEnabled())
    await user.click(within(dialog).getByTestId('agent-repo-token'))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls.repoRegisters).toHaveLength(2))
  })

  test('켜기 전 확인 — 연결 안 된 호스트를 알리고 시작을 「저장소를 먼저 연결해 주세요」로 막는다(Claude 다음·프로젝트 앞)', async () => {
    await renderDetail(works())
    const item = await screen.findByTestId('agent-runtime-check-repos')
    await waitFor(() => expect(item).toHaveTextContent('gitlab.iacloud.kr 연결 필요'))
    expect(screen.getByTestId('agent-runtime-start')).toBeDisabled()
    expect(screen.getByTestId('agent-run-group')).toHaveTextContent('저장소를 먼저 연결해 주세요')
    const checks = screen.getByTestId('agent-runtime-checks')
    const text = checks.textContent ?? ''
    expect(text.indexOf('Claude 연결')).toBeLessThan(text.indexOf('저장소 연결'))
    expect(text.indexOf('저장소 연결')).toBeLessThan(text.indexOf('맡는 프로젝트'))
  })

  test('호스트를 모두 연결하면 ✓ 로 바뀌고 시작이 열린다', async () => {
    await renderDetail(works({ repoCredentials: [repoCred(1, 'github.com'), repoCred(2, 'gitlab.iacloud.kr')] }))
    const item = await screen.findByTestId('agent-runtime-check-repos')
    await waitFor(() => expect(within(item).getByLabelText('통과')).toBeInTheDocument())
    expect(item).not.toHaveTextContent('연결돼 있지 않아요')
    await waitFor(() => expect(screen.getByTestId('agent-runtime-start')).toBeEnabled())
  })
})

describe('작업 설정 「모델」 — 연결된 계정의 모델 목록(WP-1405)', () => {
  const id = 700
  const works = (over: Partial<Opts> = {}): Opts => ({
    agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' }),
    settings: { [id]: createSetting(id) },
    claudeFor: [id],
    ...over,
  })
  const live = () =>
    HttpResponse.json({
      provider: 'anthropic',
      models: [
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
        { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
      ],
    })
  const hint = () => screen.queryByTestId('agent-runtime-config-model-hint')

  test('묶인 계정이 옛 연결보다 먼저 — 옛 연결이 없어도 묶인 계정으로 목록을 부른다(WP-1458)', async () => {
    const { user, modelCalls } = await renderDetail(
      works({
        claudeFor: [],
        accounts: [createAccount({ id: 5, provider: 'anthropic', label: '팀 구독' })],
        boundAccounts: { [id]: 5 },
        models: live,
      }),
    )
    await screen.findByTestId('agent-work-settings-group')
    // 옛 연결이 없으므로 옛 경로였다면 목록 조회가 비활성이었을 것이다 — 묶인 계정 기준 조회.
    await user.click(await screen.findByTestId('agent-runtime-config-model'))
    const listbox = await screen.findByRole('listbox')
    await waitFor(() => expect(modelCalls.count).toBe(1))
    await waitFor(() =>
      expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual([
        'Opus(최신)',
        'Sonnet(최신)',
        'Claude Opus 5.5',
        'Claude Sonnet 5',
      ]),
    )
    expect(hint()).not.toBeInTheDocument()
  })

  test('계정 목록을 받으면 별칭(최신) 뒤에 계정 모델이 보이고, 골라 저장하면 그 id 를 보낸다', async () => {
    const { user, calls } = await renderDetail(works({ models: live }))
    await user.click(await screen.findByTestId('agent-runtime-config-model'))
    const listbox = await screen.findByRole('listbox')
    await waitFor(() =>
      expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual([
        'Opus(최신)',
        'Sonnet(최신)',
        'Claude Opus 5.5',
        'Claude Sonnet 5',
      ]),
    )
    expect(hint()).not.toBeInTheDocument()
    await user.click(within(listbox).getByRole('option', { name: 'Claude Sonnet 5' }))
    await user.click(screen.getByTestId('agent-runtime-save'))

    await waitFor(() => expect(calls.saves).toHaveLength(1))
    expect(calls.saves[0].config.model).toBe('claude-sonnet-5')
  })

  test('추론 강도는 저장값이 없으면 high 로 보이고, max 로 바꿔 저장하면 그 값을 보낸다(WP-1542)', async () => {
    const { user, calls } = await renderDetail(works())
    const effort = await screen.findByTestId('agent-runtime-config-effort')
    expect(effort).toHaveTextContent('high')
    await user.click(effort)
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'max' }))
    await user.click(screen.getByTestId('agent-runtime-save'))

    await waitFor(() => expect(calls.saves).toHaveLength(1))
    expect(calls.saves[0].config.effort).toBe('max')
  })

  test('AI 계정이 연결돼 있지 않으면 「고른 계정」 안내를 보이고 모델 목록을 부르지 않는다', async () => {
    const { modelCalls } = await renderDetail(works({ claudeFor: [], models: live }))
    await waitFor(() => expect(hint()).toHaveTextContent('고른 계정이 쓸 수 있는 모델이 보입니다.'))
    expect(modelCalls.count).toBe(0)
  })

  test('연결된 계정 종류가 이 방식과 다르면(OpenAI 호환) 모델 목록을 부르지 않는다', async () => {
    const { modelCalls } = await renderDetail(works({ claudeFor: [], credentials: { [id]: 'opencode' }, models: live }))
    // 안내 문구는 순수 함수 테스트가 본다 — 여기서는 연결 종류로 조회를 막는 배선만 본다.
    await waitFor(() => expect(hint()).toHaveTextContent('맞지 않아'))
    expect(modelCalls.count).toBe(0)
  })

  test('계정 모델 칸이 없는 방식(정적 선택지만)은 모델 목록을 부르지 않는다', async () => {
    const staticTemplate = {
      ...CLAUDE_TEMPLATE,
      config: CLAUDE_TEMPLATE.config.map((f) => ({ ...f, optionsFrom: null })),
    }
    const { modelCalls } = await renderDetail(works({ templates: [DEFAULT_TEMPLATE, staticTemplate], models: live }))
    expect(await screen.findByTestId('agent-runtime-config-model')).toHaveTextContent('Opus(최신)')
    expect(hint()).not.toBeInTheDocument()
    expect(modelCalls.count).toBe(0)
  })

  test('정적 선택지 칸의 저장값이 템플릿에서 빠졌어도 트리거가 빈칸이 아니라 그 값으로 보인다', async () => {
    const staticTemplate = {
      ...CLAUDE_TEMPLATE,
      config: CLAUDE_TEMPLATE.config.map((f) => ({ ...f, optionsFrom: null })),
    }
    await renderDetail(
      works({
        templates: [DEFAULT_TEMPLATE, staticTemplate],
        settings: { [id]: createSetting(id, { config: { model: 'retired-model', queue: 'AI 개발팀' } }) },
      }),
    )
    expect(await screen.findByTestId('agent-runtime-config-model')).toHaveTextContent('retired-model')
    // 선택지만 늘었고 초안 값은 그대로라 저장하지 않은 변경이 생기지 않는다
    expect(screen.getByTestId('agent-runtime-save')).toBeDisabled()
  })
})

// WP-3014 — Gemini(Antigravity) 계정의 모델 목록 받기: 서버가 계정을 넣거나 로그인 정보를 바꾸면 켜지 않아도 목록을 받는다.
// 받는 중에는 돌아가는 표시, 못 받으면 실패 문구와 「다시 받기」, 다시 받으면 받는 중으로 돌아간다. 다시 받기는 못 받았을 때(= Gemini 계정)만 보인다.
describe('작업 설정 「모델」 — Gemini 계정 목록 받기(WP-3014)', () => {
  const id = 710
  const ANTIGRAVITY_TEMPLATE = {
    ...CLAUDE_TEMPLATE,
    name: 'antigravity',
    card: { ...CLAUDE_TEMPLATE.card, title: 'Antigravity' },
    requires: ['gemini', 'repo'],
    account: 'gemini' as const,
    config: CLAUDE_TEMPLATE.config.map((f) =>
      f.key === 'model'
        ? { ...f, options: [{ value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }], default: 'gemini-4-neon-high' }
        : f,
    ),
  }
  const gemini = (over: Partial<Opts> = {}): Opts => ({
    agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' }),
    settings: { [id]: createSetting(id, { templateName: 'antigravity', config: { model: 'gemini-4-neon-high', queue: 'AI 개발팀' } }) },
    templates: [...TEMPLATES, ANTIGRAVITY_TEMPLATE],
    accounts: [createAccount({ id: 5, provider: 'gemini', label: 'Gemini 계정' })],
    boundAccounts: { [id]: 5 },
    ...over,
  })
  const hint = () => screen.queryByTestId('agent-runtime-config-model-hint')
  const refreshButton = () => screen.queryByTestId('agent-runtime-config-model-refresh')
  // 묶인 Gemini 계정 응답 — 서버가 받기를 걸 수 있다고 알린다(canProbe)
  const body = (probe: 'PENDING' | 'FAILED' | null) => ({ provider: 'gemini', models: [], probe, canProbe: true })
  /** 받기 상태를 서버처럼 기억하는 목록·다시 받기 핸들러 — 다시 받기가 PENDING 으로 바꾼다. refreshes 는 POST 횟수. */
  const probeApi = (state: { probe: 'PENDING' | 'FAILED' | null }, refresh?: () => Response) => {
    const refreshes = { count: 0 }
    const extra = http.post('/api/v1/admin/agents/:id/models/refresh', () => {
      refreshes.count += 1
      if (refresh) return refresh()
      state.probe = 'PENDING'
      return HttpResponse.json(body('PENDING'), { status: 202 })
    })
    return { refreshes, extra, models: () => HttpResponse.json(body(state.probe)) }
  }

  test('받는 중이면 받는 중 문구와 돌아가는 표시, 다시 받기는 없고 기본 목록에서 고를 수 있다', async () => {
    const api = probeApi({ probe: 'PENDING' })
    const { user } = await renderDetail(gemini({ models: api.models }))

    await waitFor(() => expect(hint()).toHaveTextContent('이 계정의 모델 목록을 받는 중입니다…'))
    expect(hint()?.querySelector('svg.animate-spin')).not.toBeNull()
    expect(refreshButton()).not.toBeInTheDocument()
    await user.click(screen.getByTestId('agent-runtime-config-model'))
    expect(within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Gemini 4 Neon (High)'])
  })

  test('실패 상태에서 다시 받기를 누르면 POST refresh 가 가고 받는 중 문구로 바뀐다', async () => {
    const state = { probe: 'FAILED' as 'PENDING' | 'FAILED' | null }
    const api = probeApi(state)
    const { user } = await renderDetail(gemini({ models: api.models, extraHandlers: [api.extra] }))

    await waitFor(() =>
      expect(hint()).toHaveTextContent('이 계정의 모델 목록을 받지 못해 기본 목록을 보여 줍니다. AI를 켜면 실제 목록으로 바뀝니다.'),
    )
    expect(hint()?.querySelector('svg.animate-spin')).toBeNull()
    await user.click(await screen.findByTestId('agent-runtime-config-model-refresh'))

    await waitFor(() => expect(hint()).toHaveTextContent('이 계정의 모델 목록을 받는 중입니다…'))
    expect(api.refreshes.count).toBe(1)
    expect(refreshButton()).not.toBeInTheDocument()
  })

  test('받기 기록이 없는 Gemini 계정(이 기능 전에 넣은 계정)은 「목록 받기」로 받기를 걸 수 있다', async () => {
    const state = { probe: null as 'PENDING' | 'FAILED' | null }
    const api = probeApi(state)
    const { user } = await renderDetail(gemini({ models: api.models, extraHandlers: [api.extra] }))

    await waitFor(() =>
      expect(hint()).toHaveTextContent('이 계정의 모델 목록을 아직 받지 않아 기본 목록을 보여 줍니다. 목록을 받거나 AI를 켜면 실제 목록으로 바뀝니다.'),
    )
    const button = await screen.findByTestId('agent-runtime-config-model-refresh')
    expect(button).toHaveTextContent('목록 받기')
    await user.click(button)

    await waitFor(() => expect(hint()).toHaveTextContent('이 계정의 모델 목록을 받는 중입니다…'))
    expect(api.refreshes.count).toBe(1)
  })

  // 리뷰 후속: 이관 전 옛 Gemini 연결(묶인 계정 없음)은 서버가 받기를 걸 수 없어(canProbe false) 다시 받기가 늘 400 — 단추 대신 켜면 바뀐다고 안내
  test('받기를 걸 수 없는 옛 Gemini 연결은 「목록 받기」 없이 AI를 켜면 바뀐다고 안내한다', async () => {
    const models = () => HttpResponse.json({ provider: 'gemini', models: [], probe: null, canProbe: false })
    await renderDetail(gemini({ models }))

    await waitFor(() =>
      expect(hint()).toHaveTextContent('기본 모델 목록을 보여 줍니다. AI를 켜면 이 계정이 실제로 쓸 수 있는 목록으로 바뀝니다.'),
    )
    expect(refreshButton()).not.toBeInTheDocument()
  })

  test('다시 받기 요청 중에는 버튼이 비활성이라 한 번만 간다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const api = probeApi({ probe: 'FAILED' }, () => HttpResponse.json(body('PENDING'), { status: 202 }))
    const slow = http.post('/api/v1/admin/agents/:id/models/refresh', async () => {
      api.refreshes.count += 1
      await gate
      return HttpResponse.json(body('PENDING'), { status: 202 })
    })
    const { user } = await renderDetail(gemini({ models: api.models, extraHandlers: [slow] }))

    const button = await screen.findByTestId('agent-runtime-config-model-refresh')
    await user.click(button)
    await waitFor(() => expect(button).toBeDisabled())
    await user.click(button)
    await act(async () => release())

    await waitFor(() => expect(hint()).toHaveTextContent('받는 중입니다'))
    expect(api.refreshes.count).toBe(1)
  })

  test('이미 받는 중이라 409 면 토스트 없이 다시 조회해 받는 중으로 보인다', async () => {
    const state = { probe: 'FAILED' as 'PENDING' | 'FAILED' | null }
    const api = probeApi(state, () => {
      state.probe = 'PENDING'
      return HttpResponse.json({ code: 'MODEL_PROBE_IN_PROGRESS', message: '이미 모델 목록을 받는 중입니다.' }, { status: 409 })
    })
    const { user } = await renderDetail(gemini({ models: api.models, extraHandlers: [api.extra] }))

    await user.click(await screen.findByTestId('agent-runtime-config-model-refresh'))

    await waitFor(() => expect(hint()).toHaveTextContent('받는 중입니다'))
    expect(screen.queryByText('이미 모델 목록을 받는 중입니다.')).not.toBeInTheDocument()
  })

  test('다시 받기가 그 밖의 오류로 실패하면 오류 토스트를 띄우고 실패 문구가 그대로다', async () => {
    const api = probeApi({ probe: 'FAILED' }, () => HttpResponse.json({ message: '모델 목록을 받을 수 없습니다.' }, { status: 500 }))
    const { user } = await renderDetail(gemini({ models: api.models, extraHandlers: [api.extra] }))

    await user.click(await screen.findByTestId('agent-runtime-config-model-refresh'))

    expect(await screen.findByText('모델 목록을 받을 수 없습니다.')).toBeInTheDocument()
    expect(hint()).toHaveTextContent('받지 못해')
    await waitFor(() => expect(refreshButton()).toBeEnabled())
  })

  test('받은 목록이 오면 받기 안내와 다시 받기가 사라지고 그 목록으로 바뀐다', async () => {
    const live = () => HttpResponse.json({ provider: 'gemini', models: [{ id: 'gemini-5-test', label: 'Gemini 5 Test' }], probe: null })
    const { user } = await renderDetail(gemini({ models: live }))

    await user.click(await screen.findByTestId('agent-runtime-config-model'))
    await waitFor(() => expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Gemini 4 Neon (High)', 'Gemini 5 Test']))
    // 받은 목록이 오면 정적 선택지는 빠지고, 저장값(정적 기본 모델)이 목록에 없다는 안내만 남는다
    expect(refreshButton()).not.toBeInTheDocument()
    expect(hint()).toHaveTextContent('선택한 모델이 이 계정 목록에 없습니다')
  })

  test('Gemini 계정이 아니면(Claude) 목록이 비어도 다시 받기 버튼이 없다', async () => {
    await renderDetail({
      agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' }),
      settings: { [id]: createSetting(id) },
      claudeFor: [id],
      models: () => HttpResponse.json({ provider: 'anthropic', models: [] }),
    })

    await waitFor(() => expect(hint()).toHaveTextContent('불러오지 못해'))
    expect(refreshButton()).not.toBeInTheDocument()
  })
})

describe('찾을 수 없음·로딩', () => {
  test('없는 에이전트(404)는 찾을 수 없음 안내와 목록으로 돌아가기만 보이고 섹션이 없다', async () => {
    const runtime = agentRuntimeApi()
    renderScreen(
      <AIAssistantProvider hotkeysEnabled={false}>
        <Routes>
          <Route path="/settings/agents/:id" element={<AgentDetailPage />} />
        </Routes>
      </AIAssistantProvider>,
      {
        path: '/settings/agents/999',
        handlers: [http.get('/api/v1/admin/agents/:id', () => HttpResponse.json({ message: '없음' }, { status: 404 })), ...runtime.handlers],
      },
    )
    expect(await screen.findByTestId('agent-detail-notfound')).toHaveTextContent('에이전트를 찾을 수 없습니다. 삭제됐거나 주소가 잘못됐습니다.')
    expect(screen.getByRole('button', { name: '목록으로 돌아가기' })).toBeInTheDocument()
    expect(presentSections()).toEqual([])
    expect(screen.queryByTestId('agent-detail-page')).not.toBeInTheDocument()
  })

  test('404 가 아닌 실패(5xx)는 지워졌다고 하지 않고 불러오지 못함과 다시 시도를 보인다', async () => {
    let fail = true
    const agent = createAgent(100)
    const { user } = await renderDetail({
      agent,
      agentResponse: () => (fail ? HttpResponse.json({ message: '오류' }, { status: 500 }) : HttpResponse.json(agent)),
      readyTestId: 'agent-detail-error',
    })
    expect(screen.getByTestId('agent-detail-error')).toHaveTextContent('에이전트를 불러오지 못했습니다')
    expect(screen.queryByTestId('agent-detail-notfound')).not.toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByTestId('agent-detail-page')).toBeInTheDocument()
  })

  test('숫자가 아닌 id 주소도 요청 없이 찾을 수 없음이다', async () => {
    renderScreen(
      <AIAssistantProvider hotkeysEnabled={false}>
        <Routes>
          <Route path="/settings/agents/:id" element={<AgentDetailPage />} />
        </Routes>
      </AIAssistantProvider>,
      { path: '/settings/agents/abc', handlers: [] },
    )
    expect(await screen.findByTestId('agent-detail-notfound')).toBeInTheDocument()
  })
})

describe('작업 공간 AI 의 계정 고르기(WP-1451)', () => {
  // 작업 공간 AI 는 AI 마다 연결하지 않고 계정 목록(설정 › 에이전트 › 계정)에서 이 방식에 맞는 종류의 계정 하나를 고른다.
  const id = 600
  const SELF = { userId: id, username: 'agent600', name: 'AI 600' }
  const DEV_AI = { userId: 11, username: 'dev-ai', name: '개발 AI' }
  /** 종류가 섞인 계정 목록 — Claude 구독 둘(정상·한도 도달), ChatGPT·OpenAI 호환·Gen:iA 하나씩. */
  const ACCOUNTS = [
    createAccount({
      id: 1,
      label: 'Claude 팀 A',
      agents: [DEV_AI, SELF],
      usage: createUsage({
        status: 'OK',
        fiveHour: { usedPercent: 42.5, resetsAt: null, observedAt: null },
        weekly: { usedPercent: 80, resetsAt: null, observedAt: null },
      }),
    }),
    createAccount({ id: 2, provider: 'chatgpt', label: 'ChatGPT 개발', agents: [], usage: createUsage({ status: 'OK', fiveHour: { usedPercent: 10, resetsAt: null, observedAt: null } }) }),
    createAccount({
      id: 3,
      label: 'Claude 팀 B',
      agents: [DEV_AI],
      usage: createUsage({ status: 'LIMIT_REACHED', fiveHour: { usedPercent: 104.2, resetsAt: null, observedAt: null }, weekly: { usedPercent: 12, resetsAt: null, observedAt: null } }),
    }),
    createAccount({ id: 4, provider: 'opencode', label: '사내 모델', agents: [], usage: createUsage({ status: 'UNLIMITED' }) }),
    createAccount({ id: 5, provider: 'genia', label: 'Gen:iA 예비', agents: [], usage: createUsage({ status: 'UNLIMITED' }) }),
  ]
  /** Claude Code(Claude 구독) 작업 공간 AI — 옛 연결은 없다(계정 목록만으로 일하는지 본다). */
  const claude = (over: Partial<Opts> = {}): Opts => ({
    agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' }),
    settings: { [id]: createSetting(id) },
    repoCredentials: [repoCred(1, 'github.com')],
    projects: PROJECTS,
    accounts: ACCOUNTS,
    ...over,
  })
  /** Codex(ChatGPT 로그인) 작업 공간 AI. */
  const codex = (over: Partial<Opts> = {}): Opts =>
    claude({ settings: { [id]: createSetting(id, { templateName: 'codex' }) }, templates: [...TEMPLATES, CODEX_TEMPLATE], ...over })

  const openChooser = async (user: ScreenUser) => {
    await user.click(await screen.findByTestId('agent-account-pick'))
    return screen.findByTestId('agent-account-choose-dialog')
  }

  test('고른 계정이 없으면(묶인 계정 404) 오류가 아니라 「아직 고른 계정이 없습니다」와 「계정 고르기」, 시작은 막힌다', async () => {
    await renderDetail(claude())
    const group = await screen.findByTestId('agent-ai-account-group')
    expect(await within(group).findByTestId('agent-account-picker-empty')).toHaveTextContent(
      'Claude 구독 계정 필요 — 고른 계정 없음',
    )
    expect(within(group).getByTestId('agent-account-pick')).toHaveTextContent('계정 고르기')
    expect(screen.queryByTestId('agent-account-picker-error')).not.toBeInTheDocument()
    // 옛 연결 칸(AI 별 연결 등록)은 작업 공간 AI 에 더는 없다
    expect(screen.queryByTestId('oauth-token-register')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-run-group')).toHaveTextContent('Claude 구독을 먼저 연결해 주세요'))
    expect(screen.getByTestId('agent-runtime-check-account')).toHaveTextContent('실행 › AI 계정에서 선택')
  })

  test('고른 계정 — 라벨·종류·상태와 5시간·주간 사용률(계정 탭과 같은 막대 색), 옛 연결이 없어도 시작이 열린다', async () => {
    await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    const bound = await screen.findByTestId('agent-account-bound')
    expect(within(bound).getByTestId('agent-account-bound-label')).toHaveTextContent('Claude 팀 A')
    expect(bound).toHaveTextContent('Claude 구독')
    expect(bound).toHaveTextContent('정상')
    const five = within(bound).getByTestId('agent-account-bound-five-hour')
    expect(five).toHaveTextContent('42%')
    expect(within(five).getByRole('progressbar')).toHaveAttribute('data-tone', 'primary')
    const week = within(bound).getByTestId('agent-account-bound-weekly')
    expect(week).toHaveTextContent('80%')
    expect(within(week).getByRole('progressbar')).toHaveAttribute('data-tone', 'warning')
    expect(screen.getByTestId('agent-account-pick')).toHaveTextContent('바꾸기')
    // 묶인 계정이 이 방식에 맞으면 실행 전 확인을 통과한다(서버도 묶인 계정을 먼저 본다)
    await waitFor(() => expect(screen.getByTestId('agent-runtime-start')).toBeEnabled())
  })

  test('바꾸기 — 이 방식에 맞는 종류만, 줄마다 사용률·상태·다른 AI 수와 다음에 시작할 때 안내, 고르면 PUT {accountId} 후 새 계정을 보인다', async () => {
    const { user, calls } = await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    await screen.findByTestId('agent-account-bound')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(STOPPED_NOTICE)
    // Claude 구독 둘만 — ChatGPT·OpenAI 호환·Gen:iA 는 고를 수 없다
    const radios = await within(dialog).findAllByRole('radio')
    expect(radios.map((r) => r.dataset.testid)).toEqual(['agent-account-option-1', 'agent-account-option-3'])
    expect(dialog).not.toHaveTextContent('ChatGPT 개발')
    expect(dialog).not.toHaveTextContent('사내 모델')
    expect(dialog).not.toHaveTextContent('Gen:iA 예비')
    // 지금 계정이 골라져 있고, 같은 계정이면 바꾸기가 닫혀 있다
    expect(within(dialog).getByTestId('agent-account-option-1')).toBeChecked()
    expect(within(dialog).getByTestId('agent-account-option-row-1')).toHaveTextContent('지금')
    expect(within(dialog).getByTestId('agent-account-choose-confirm')).toBeDisabled()
    // 다른 AI 수는 이 AI 를 빼고 센다
    expect(within(dialog).getByTestId('agent-account-option-others-1')).toHaveTextContent('다른 AI 1명이 씁니다')
    expect(within(dialog).getByTestId('agent-account-option-others-3')).toHaveTextContent('다른 AI 1명이 씁니다')
    const row3 = within(dialog).getByTestId('agent-account-option-row-3')
    expect(row3).toHaveTextContent('한도 도달')
    expect(within(dialog).getByTestId('agent-account-option-five-hour-3')).toHaveTextContent('104%')
    expect(within(within(dialog).getByTestId('agent-account-option-five-hour-3')).getByRole('progressbar')).toHaveAttribute('data-tone', 'destructive')
    expect(within(dialog).getByTestId('agent-account-option-weekly-3')).toHaveTextContent('12%')

    await user.click(within(dialog).getByTestId('agent-account-option-3'))
    await user.click(within(dialog).getByTestId('agent-account-choose-confirm'))
    await waitFor(() => expect(calls.binds).toEqual([{ accountId: 3 }]))
    expect(await screen.findByText('「Claude 팀 B」 계정으로 바꿨습니다. 다음에 시작할 때 적용됩니다.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('agent-account-choose-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('agent-account-bound-label')).toHaveTextContent('Claude 팀 B'))
  })

  test('한도 없는 계정 줄은 5시간·주간 대신 「한도 없음」 한 번 — Gen:iA 방식이면 Gen:iA 계정만 보인다', async () => {
    const genia = { ...CODEX_TEMPLATE, name: 'genia-code', card: { ...CODEX_TEMPLATE.card, title: 'Gen:iA Code' }, requires: ['genia', 'repo'], account: 'genia' as const }
    const { user } = await renderDetail(
      claude({ settings: { [id]: createSetting(id, { templateName: 'genia-code' }) }, templates: [...TEMPLATES, genia] }),
    )
    const dialog = await openChooser(user)
    const radios = await within(dialog).findAllByRole('radio')
    expect(radios.map((r) => r.dataset.testid)).toEqual(['agent-account-option-5'])
    // 두 칸에 되풀이하지 않고 쌍 전체를 한 줄로(WP-1465)
    expect(within(dialog).getByTestId('agent-account-option-unlimited-5')).toHaveTextContent('한도 없음')
    expect(within(within(dialog).getByTestId('agent-account-option-row-5')).getAllByText('한도 없음')).toHaveLength(1)
    expect(within(dialog).queryByTestId('agent-account-option-five-hour-5')).toBeNull()
    expect(within(dialog).queryByTestId('agent-account-option-weekly-5')).toBeNull()
    expect(within(dialog).getByTestId('agent-account-option-others-5')).toHaveTextContent('다른 AI는 쓰지 않습니다')
    // 고르기 전에는 바꾸기가 닫혀 있다
    expect(within(dialog).getByTestId('agent-account-choose-confirm')).toBeDisabled()
  })

  test('chooseDialog_showsGroupHeadings_inTabOrder — 그룹이 있으면 탭과 같은 순서의 소제목, 이 방식에 맞는 계정만, 그룹 없음은 맨 끝', async () => {
    // 계정 2(ChatGPT)는 이 방식에 맞지 않아 걸러지고, 그 계정만 있는 그룹(보안)은 소제목도 없다.
    const grouped = ACCOUNTS.map((a) => ({ ...a, groupId: ({ 1: 20, 3: 10, 2: 30 } as Record<number, number>)[a.id] ?? null }))
    const accountGroups = [
      { id: 10, name: '개발', sortOrder: 0 },
      { id: 20, name: '운영', sortOrder: 1 },
      { id: 30, name: '보안', sortOrder: 2 },
    ]
    const { user } = await renderDetail(claude({ accounts: grouped, accountGroups }))
    const dialog = await openChooser(user)
    await within(dialog).findAllByRole('radio')
    const order = within(dialog)
      .getAllByTestId(/^agent-account-choose-group-|^agent-account-option-row-/)
      .map((e) => e.dataset.testid)
    expect(order).toEqual(['agent-account-choose-group-10', 'agent-account-option-row-3', 'agent-account-choose-group-20', 'agent-account-option-row-1'])
    expect(within(dialog).getByTestId('agent-account-choose-group-10')).toHaveTextContent('개발')
    expect(within(dialog).queryByTestId('agent-account-choose-group-30')).toBeNull()
    expect(within(dialog).queryByTestId('agent-account-choose-group-none')).toBeNull()
  })

  test('chooseDialog_ungroupedAccounts_underNamedLastHeading — 그룹이 있고 그룹 없는 계정이 있으면 「그룹 없음」 소제목이 맨 끝', async () => {
    const grouped = ACCOUNTS.map((a) => ({ ...a, groupId: a.id === 3 ? 10 : null }))
    const { user } = await renderDetail(claude({ accounts: grouped, accountGroups: [{ id: 10, name: '개발', sortOrder: 0 }] }))
    const dialog = await openChooser(user)
    await within(dialog).findAllByRole('radio')
    const order = within(dialog)
      .getAllByTestId(/^agent-account-choose-group-|^agent-account-option-row-/)
      .map((e) => e.dataset.testid)
    expect(order).toEqual(['agent-account-choose-group-10', 'agent-account-option-row-3', 'agent-account-choose-group-none', 'agent-account-option-row-1'])
    expect(within(dialog).getByTestId('agent-account-choose-group-none')).toHaveTextContent('그룹 없음')
  })

  test('chooseDialog_noGroups_noHeadings — 그룹이 하나도 없으면 소제목 없이 옛 목록 그대로', async () => {
    const { user } = await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    const dialog = await openChooser(user)
    await within(dialog).findAllByRole('radio')
    expect(within(dialog).queryByTestId(/^agent-account-choose-group-/)).toBeNull()
  })

  test('맞는 계정이 없으면 고를 줄 대신 안내와 계정 탭으로 가는 링크', async () => {
    const { user } = await renderDetail(codex({ accounts: ACCOUNTS.filter((a) => a.provider !== 'chatgpt') }))
    const dialog = await openChooser(user)
    expect(await within(dialog).findByTestId('agent-account-choose-empty')).toHaveTextContent('고를 수 있는 ChatGPT 로그인 계정 없음')
    expect(within(dialog).queryAllByRole('radio')).toHaveLength(0)
    expect(within(dialog).getByRole('link', { name: '계정 탭에서 먼저 추가' })).toHaveAttribute('href', '/settings/agents/accounts')
    expect(within(dialog).getByTestId('agent-account-choose-confirm')).toBeDisabled()
  })

  test.each([
    { status: 409, code: 'AGENT_ACCOUNT_NOT_POD', message: '작업 공간 실행 방식 AI만 계정을 고를 수 있습니다' },
    { status: 400, code: 'AGENT_ACCOUNT_UNFIT', message: '이 실행 방식은 「Claude 구독」 계정으로만 일해요' },
  ])('고르기가 거절되면($status) 서버 문구를 알리고 창은 남는다', async ({ status, code, message }) => {
    const { user, calls } = await renderDetail(claude({ failBind: { status, code, message } }))
    const dialog = await openChooser(user)
    await user.click(await within(dialog).findByTestId('agent-account-option-1'))
    await user.click(within(dialog).getByTestId('agent-account-choose-confirm'))
    await waitFor(() => expect(calls.binds).toEqual([{ accountId: 1 }]))
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.getByTestId('agent-account-choose-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('agent-account-picker-empty')).toBeInTheDocument()
  })

  test('묶인 계정을 불러오지 못하면(404 가 아닌 실패) 오류 문구 — 빈 상태로 보이지 않는다', async () => {
    await renderDetail(claude({ failBoundGet: 500 }))
    expect(await screen.findByTestId('agent-account-picker-error')).toHaveTextContent('고른 계정을 불러오지 못했습니다')
    expect(screen.queryByTestId('agent-account-picker-empty')).not.toBeInTheDocument()
  })

  test('로그인 계정 방식(Codex)에 맞지 않는 계정이 묶여 있으면 바꾸라고 알리고 시작은 「ChatGPT 로그인」으로 막힌다', async () => {
    // 옛 연결이 ChatGPT 여도 묶인 계정이 먼저다(서버 runner 계약과 같다)
    await renderDetail(codex({ boundAccounts: { [id]: 1 }, credentials: { [id]: 'chatgpt' } }))
    expect(await screen.findByTestId('agent-account-picker-mismatch')).toHaveTextContent('ChatGPT 로그인 계정으로 바꿔야 함')
    await waitFor(() => expect(screen.getByTestId('agent-run-group')).toHaveTextContent('ChatGPT 로그인을 먼저 연결해 주세요'))
    expect(screen.getByTestId('agent-runtime-check-account')).toHaveTextContent('Claude 구독 연결됨')
  })

  test('고른 계정이 있는 AI 의 실행 방식을 바꾸면 확인 창에 그 계정의 연결이 풀린다고 알린다(서버가 묶음을 푼다)', async () => {
    const { user } = await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    await screen.findByTestId('agent-account-bound')
    await user.click(screen.getByTestId('agent-run-mode-EXTERNAL'))
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    const confirm = await screen.findByTestId('agent-run-mode-confirm')
    expect(confirm).toHaveTextContent('고른 계정 「Claude 팀 A」(Claude 구독) 연결이 풀립니다.')
  })

  test('고른 계정이 없으면 확인 창에 계정 연결이 풀린다는 줄이 없다', async () => {
    const { user } = await renderDetail(claude())
    await screen.findByTestId('agent-account-picker-empty')
    await user.click(screen.getByTestId('agent-run-mode-EXTERNAL'))
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    const confirm = await screen.findByTestId('agent-run-mode-confirm')
    expect(confirm).toHaveTextContent('작업 설정')
    expect(confirm).not.toHaveTextContent('연결이 풀립니다')
  })

  test('묶인 계정이 없으면 예전처럼 옛 연결로 실행 전 확인을 본다', async () => {
    await renderDetail(codex({ credentials: { [id]: 'chatgpt' } }))
    await screen.findByTestId('agent-account-picker-legacy')
    await waitFor(() => expect(screen.getByTestId('agent-runtime-start')).toBeEnabled())
  })

  test('고른 계정이 없고 예전 방식의 키가 남아 있으면 그 키를 알리고 「계정 고르기」는 그대로 둔다', async () => {
    await renderDetail(claude({ credentials: { [id]: 'anthropic' } }))
    const group = await screen.findByTestId('agent-ai-account-group')
    expect(await within(group).findByTestId('agent-account-picker-legacy')).toHaveTextContent(
      '예전 방식 Claude 구독 키 연결됨',
    )
    expect(within(group).queryByTestId('agent-account-picker-empty')).not.toBeInTheDocument()
    expect(within(group).getByTestId('agent-account-pick')).toHaveTextContent('계정 고르기')
    // 예전 키를 다시 넣는 칸은 없다
    expect(screen.queryByTestId('oauth-token-register')).not.toBeInTheDocument()
  })

  test('고른 계정을 받는 중이면 옛 연결로 어긋남을 판정하지 않고 「확인하고 있어요」, 없음(404)으로 끝나면 옛 연결로 본다', async () => {
    let release = () => {}
    const hold = new Promise<void>((r) => (release = r))
    // Claude Code 방식인데 옛 연결은 ChatGPT — 받는 중에 이걸로 판정하면 「ChatGPT 로그인이 연결돼 있어요」가 잘못 뜬다
    await renderDetail(claude({ credentials: { [id]: 'chatgpt' }, holdBoundGet: hold }))
    const check = await screen.findByTestId('agent-runtime-check-account')
    await waitFor(() => expect(check).toHaveTextContent('확인 중'))
    expect(check).not.toHaveTextContent('연결돼 있어요')
    expect(screen.getByTestId('agent-run-group')).toHaveTextContent('확인 중')
    release()
    await waitFor(() => expect(screen.getByTestId('agent-runtime-check-account')).toHaveTextContent('ChatGPT 로그인 연결됨'))
  })

  test('고른 계정을 불러오지 못하면(404 가 아닌 실패) 옛 연결로 판정하지 않고 「계정 정보를 불러오지 못했습니다」만', async () => {
    await renderDetail(claude({ credentials: { [id]: 'chatgpt' }, failBoundGet: 500 }))
    expect(await screen.findByTestId('agent-runtime-check-account-error')).toHaveTextContent('계정 정보를 불러오지 못함')
    expect(screen.getByTestId('agent-runtime-check-account')).not.toHaveTextContent('연결돼 있어요')
    expect(screen.getByTestId('agent-run-group')).not.toHaveTextContent('먼저 연결해 주세요')
    expect(screen.getByTestId('agent-runtime-start')).toBeDisabled()
  })

  test('작업 공간에서 방식을 바꾸는 확인 창은 고른 계정을 다 받기 전엔 「바꾸기」를 막는다(풀리는 계정 줄이 빠지지 않게)', async () => {
    let release = () => {}
    const hold = new Promise<void>((r) => (release = r))
    const { user, calls } = await renderDetail(claude({ boundAccounts: { [id]: 1 }, holdBoundGet: hold }))
    await user.click(await screen.findByTestId('agent-run-mode-EXTERNAL'))
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    const confirm = await screen.findByTestId('agent-run-mode-confirm')
    const apply = within(confirm).getByTestId('agent-run-mode-confirm-apply')
    expect(apply).toBeDisabled()
    expect(apply).toHaveTextContent('확인하는 중…')
    expect(confirm).not.toHaveTextContent('연결이 풀립니다')
    release()
    await waitFor(() => expect(confirm).toHaveTextContent('고른 계정 「Claude 팀 A」(Claude 구독) 연결이 풀립니다.'))
    expect(apply).toBeEnabled()
    await user.click(apply)
    await waitFor(() => expect(calls.settingDeletes).toBe(1))
  })

  test('사용 중지된 작업 공간 AI — 고른 계정을 보기 전용으로 보인다(옛 연결 문구 「아직 연결하지 않았어요」가 아니다), 바꾸기 단추는 없다', async () => {
    await renderDetail(claude({ agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE', isActive: false }), boundAccounts: { [id]: 1 } }))
    const group = await screen.findByTestId('agent-ai-account-group')
    expect(await within(group).findByTestId('agent-account-bound-label')).toHaveTextContent('Claude 팀 A')
    expect(within(group).getByTestId('agent-account-bound')).toHaveTextContent('Claude 구독')
    expect(within(group).getByTestId('agent-account-bound-five-hour')).toHaveTextContent('42%')
    expect(group).not.toHaveTextContent('AI 계정 연결 없음')
    expect(within(group).queryByTestId('agent-account-pick')).not.toBeInTheDocument()
  })

  test('사용 중지된 작업 공간 AI 에 고른 계정이 없으면 빈 줄만 — 고르기 단추는 없다', async () => {
    await renderDetail(claude({ agent: createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE', isActive: false }) }))
    const group = await screen.findByTestId('agent-ai-account-group')
    expect(await within(group).findByTestId('agent-account-picker-empty')).toHaveTextContent('고른 계정 없음')
    expect(group).not.toHaveTextContent('AI 계정 연결 없음')
    expect(within(group).queryByTestId('agent-account-pick')).not.toBeInTheDocument()
  })

  test('고른 계정을 다시 받다 실패해도 앞서 받은 계정으로 판정해 시작을 막지 않는다', async () => {
    const { queryClient } = await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    await waitFor(() => expect(screen.getByTestId('agent-runtime-start')).toBeEnabled())
    // 이제부터 묶인 계정 조회는 실패한다 — 다시 받으면 isError 지만 앞서 받은 값은 남는다
    server.use(http.get('/api/v1/admin/agents/:id/agent-account', () => HttpResponse.json({ message: '실패' }, { status: 500 })))
    await queryClient.refetchQueries({ queryKey: agentAccountKeys.forAgent(id) }).catch(() => {})
    await waitFor(() => expect(queryClient.getQueryState(agentAccountKeys.forAgent(id))?.status).toBe('error'))
    expect(screen.getByTestId('agent-runtime-start')).toBeEnabled()
    expect(screen.queryByTestId('agent-runtime-check-account-error')).not.toBeInTheDocument()
  })

  test('AI 계정 묶음에 꼬리표 없음 — 꺼져 있으면 고르기 창 안내가 「다음에 시작할 때」 갈래다 (WP-2020)', async () => {
    await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    const off = await screen.findByTestId('agent-ai-account-group')
    expect(off).not.toHaveTextContent('반영')
    expect(off).not.toHaveTextContent('쉴 때 적용')
  })

  test('AI 계정 묶음에 꼬리표 없음 — 저장한 실행 설정이 없을 때(saved 없음)에도 고르기 창 안내는 「다음에 시작할 때」 (WP-2020 리뷰 후속)', async () => {
    // 저장 설정이 없으면 페이지는 실행 묶음 자체를 그리지 않아, worksRun 을 직접 줘 saved 없음을 재현한다 —
    // AgentRunSection 의 계산(appliesAtIdle=false·stopped=true)이 「다음에 시작할 때」로 떨어지는지 지킨다.
    const runtime = agentRuntimeApi({ accounts: ACCOUNTS, projects: PROJECTS, repoCredentials: [repoCred(1, 'github.com')] })
    const { user } = renderScreen(
      <AgentRunSection
        agent={createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE' })}
        templates={TEMPLATES}
        worksRun={{ template: CLAUDE_TEMPLATE, saved: null, draft: null }}
        savedTemplateName="claude-code"
        savedLocationId={null}
      />,
      {
        path: `/settings/agents/${id}`,
        handlers: [...runtime.handlers, http.get('/api/v1/admin/agents/:id/keys', () => HttpResponse.json([]))],
      },
    )
    const group = await screen.findByTestId('agent-ai-account-group')
    expect(group).not.toHaveTextContent('반영')
    expect(group).not.toHaveTextContent('쉴 때 적용')
    // 고르기 창 안내도 같은 갈래인지 한 테스트에서 같이 본다(WP-2020).
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(STOPPED_NOTICE)
  })

  test('AI 계정 묶음에 꼬리표 없음 — 실행 중이고 쉬는 중이 아닐 때는 고르기 창에 「쉴 때」 안내 (WP-1515)', async () => {
    const observed = createObserved({ agentState: 'WORKING' })
    // 서버 RolloutPolicy 는 일하는 중에 accountChangeAppliesNow=false 를 준다 — 화면은 이 값만 읽는다(WP-2000).
    const { user } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', accountChangeAppliesNow: false, observed }) } }),
    )
    const on = await screen.findByTestId('agent-ai-account-group')
    expect(on).not.toHaveTextContent('반영')
    // 꼬리표와 고르는 창이 같은 갈래인지 한 테스트에서 같이 본다(WP-2020).
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(AT_IDLE_NOTICE)
  })

  test('AI 계정 묶음에 꼬리표 없음 — 쉬는 중(IDLE)이라 바로 다시 뜨는 실행 중 AI 는 고르기 창에 「다시 시작돼요」 (WP-2020)', async () => {
    const observed = createObserved({ agentState: 'IDLE' })
    // 서버는 쉬는 중에 accountChangeAppliesNow=true 를 준다 — 화면은 observed 가 아니라 이 값만 읽는다(WP-2000).
    const { user } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', accountChangeAppliesNow: true, observed }) } }),
    )
    const on = await screen.findByTestId('agent-ai-account-group')
    expect(on).not.toHaveTextContent('반영')
    expect(on).not.toHaveTextContent('쉴 때 적용')
    expect(on).not.toHaveTextContent('다음에 시작할 때')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(NOW_NOTICE)
  })

  // 쉴 때 적용 안내 — 서버 RolloutPolicy 처럼 실행 중이고 IDLE 보고가 아니면(일하는 중·차단됨·보고 전) 쉴 때 새 계정으로 바뀐다(WP-1515).
  const AT_IDLE_NOTICE = '하던 작업이 있으면 마치고 쉴 때 새 계정으로 바뀝니다. 바로 바꾸려면 바꾼 뒤 「지금 적용」을 누르세요'
  const NOW_NOTICE = '바꾸면 이 AI의 작업 공간이 새 계정으로 다시 시작됩니다'
  // 꺼진 AI 는 작업 공간이 지금 뜨지 않는다 — 다음에 시작할 때 새 계정으로 다시 뜬다(WP-2020).
  const STOPPED_NOTICE = '바꾸면 다음에 시작할 때 새 계정이 적용됩니다'

  /** 실행 중인 AI 의 고르기 창에서 3번 계정으로 바꾸고, 창 안내 문구를 돌려준다. */
  async function switchWhileRunning(agentState: 'WORKING' | 'BLOCKED' | 'IDLE' | null) {
    const observed = createObserved({ agentState, agentIssueKey: agentState === 'IDLE' || agentState == null ? null : 'WD-1' })
    const { user, calls } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', accountChangeAppliesNow: agentState === 'IDLE', observed }) } }),
    )
    await screen.findByTestId('agent-account-bound')
    const dialog = await openChooser(user)
    const notice = within(dialog).getByTestId('agent-account-switch-notice').textContent
    await user.click(await within(dialog).findByTestId('agent-account-option-3'))
    await user.click(within(dialog).getByTestId('agent-account-choose-confirm'))
    await waitFor(() => expect(calls.binds).toEqual([{ accountId: 3 }]))
    return notice
  }

  test.each([
    ['일하는 중(WORKING)', 'WORKING'],
    ['차단됨(BLOCKED)', 'BLOCKED'],
    ['아직 보고 전(null)', null],
  ] as const)('실행 중이고 %s 이면 고르기 창이 「쉴 때 새 계정으로 바뀌어요 · 지금 적용」을, 토스트도 쉴 때 적용을 알린다 (WP-1515)', async (_label, agentState) => {
    const notice = await switchWhileRunning(agentState)
    expect(notice).toBe(AT_IDLE_NOTICE)
    expect(await screen.findByText('「Claude 팀 B」 계정으로 바꿨습니다. 쉴 때 적용됩니다.')).toBeInTheDocument()
  })

  test('실행 중이어도 쉬는 중(IDLE)이면 바로 다시 시작 안내, 토스트에 쉴 때 적용을 붙이지 않는다 (WP-1515)', async () => {
    const notice = await switchWhileRunning('IDLE')
    expect(notice).toBe(NOW_NOTICE)
    expect(await screen.findByText('「Claude 팀 B」 계정으로 바꿨습니다.')).toBeInTheDocument()
  })

  test('계정 고르기 안내는 서버 accountChangeAppliesNow 만 따른다 — 꺼진 AI 라도 false 면 쉴 때 안내 (WP-2000)', async () => {
    const { user } = await renderDetail(claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { accountChangeAppliesNow: false }) } }))
    await screen.findByTestId('agent-account-bound')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(AT_IDLE_NOTICE)
  })

  test('일하는 중이어도 서버가 바로 적용(true)이라 하면 바로 다시 시작 안내 (WP-2000)', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKey: 'WD-1' })
    const { user } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', accountChangeAppliesNow: true, observed }) } }),
    )
    await screen.findByTestId('agent-account-bound')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(NOW_NOTICE)
  })

  test('꺼진AI(종료됨)는 고르기 창이 「다음에 시작할 때」 안내를, 토스트도 같은 말을 한다 (WP-2020)', async () => {
    // createSetting 기본이 status: 'OFF' — 작업 공간은 지금 뜨지 않고 다음에 시작할 때 새 계정으로 뜬다.
    const { user, calls } = await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    await screen.findByTestId('agent-account-bound')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(STOPPED_NOTICE)
    await user.click(await within(dialog).findByTestId('agent-account-option-3'))
    await user.click(within(dialog).getByTestId('agent-account-choose-confirm'))
    await waitFor(() => expect(calls.binds).toEqual([{ accountId: 3 }]))
    expect(await screen.findByText('「Claude 팀 B」 계정으로 바꿨습니다. 다음에 시작할 때 적용됩니다.')).toBeInTheDocument()
  })

  test('꺼진 AI(OFF)에 observed 보고가 남아 있어도 고르기 창은 「다음에 시작할 때」 안내를 쓴다 (WP-2020)', async () => {
    // 상태는 꺼짐인데 이전 실행의 observed(WORKING)가 남아 있는 경우 — 보고(observed)·상태(status)는 안 보고 desired 만 본다.
    const { user } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'OFF', observed: createObserved({ agentState: 'WORKING' }) }) } }),
    )
    await screen.findByTestId('agent-account-bound')
    expect(await screen.findByTestId('agent-ai-account-group')).not.toHaveTextContent('반영')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(STOPPED_NOTICE)
  })

  test('오류(FAILED)이지만 다시 뜨려는 AI(desired RUN)는 고르기 창이 「다시 시작돼요」 안내 — 꺼짐 갈래로 가지 않는다 (WP-2020)', async () => {
    // 서버 AgentAccountRuntimeNotifier 는 desired=RUN 이면 generation 을 올려 다시 띄운다 — 오류 상태라 「다음에 시작할 때」는 틀린 안내다.
    const { user, calls } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN' }) } }),
    )
    await screen.findByTestId('agent-account-bound')
    // 묶음 꼬리표도 같은 판정 조건 — 창·토스트와 어긋나지 않는다.
    expect(await screen.findByTestId('agent-ai-account-group')).not.toHaveTextContent('반영')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(NOW_NOTICE)
    await user.click(await within(dialog).findByTestId('agent-account-option-3'))
    await user.click(within(dialog).getByTestId('agent-account-choose-confirm'))
    await waitFor(() => expect(calls.binds).toEqual([{ accountId: 3 }]))
    expect(await screen.findByText('「Claude 팀 B」 계정으로 바꿨습니다.')).toBeInTheDocument()
  })

  test('정말 꺼진 오류 AI(FAILED + desired STOP)는 고르기 창·토스트·꼬리표가 모두 「다음에 시작할 때」 (WP-2020)', async () => {
    // desired 가 RUN 이 아니면 서버가 generation 을 올리지 않는다 — 오류로 멈춘 채 다음 시작에 새 계정으로 뜬다.
    const { user, calls } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'STOP' }) } }),
    )
    await screen.findByTestId('agent-account-bound')
    expect(await screen.findByTestId('agent-ai-account-group')).not.toHaveTextContent('반영')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(STOPPED_NOTICE)
    await user.click(await within(dialog).findByTestId('agent-account-option-3'))
    await user.click(within(dialog).getByTestId('agent-account-choose-confirm'))
    await waitFor(() => expect(calls.binds).toEqual([{ accountId: 3 }]))
    expect(await screen.findByText('「Claude 팀 B」 계정으로 바꿨습니다. 다음에 시작할 때 적용됩니다.')).toBeInTheDocument()
  })

  test('꺼지는 중(STOPPING)인 AI도 고르기 창 안내는 「다음에 시작할 때」 — 실행 중 갈래로 새지 않는다 (WP-2020)', async () => {
    // STOPPING 은 종료 진행 상태(desired 도 STOP) — 작업 공간은 지금 뜨지 않는다.
    const { user } = await renderDetail(
      claude({ boundAccounts: { [id]: 1 }, settings: { [id]: createSetting(id, { status: 'STOPPING' }) } }),
    )
    await screen.findByTestId('agent-account-bound')
    expect(await screen.findByTestId('agent-ai-account-group')).not.toHaveTextContent('반영')
    const dialog = await openChooser(user)
    expect(within(dialog).getByTestId('agent-account-switch-notice')).toHaveTextContent(STOPPED_NOTICE)
  })

  test('계정을 바꾸면 다시 시작되거나 쉴 때 적용 대기가 되니 이 AI 의 실행 상태도 다시 받게 한다', async () => {
    const { user, queryClient } = await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    await screen.findByTestId('agent-account-bound')
    const before = queryClient.getQueryState(agentRuntimeKeys.setting(id))?.dataUpdatedAt ?? 0
    const dialog = await openChooser(user)
    await user.click(within(dialog).getByTestId('agent-account-option-3'))
    await user.click(within(dialog).getByTestId('agent-account-choose-confirm'))
    await waitFor(() => {
      const st = queryClient.getQueryState(agentRuntimeKeys.setting(id))
      expect(st?.isInvalidated || (st?.dataUpdatedAt ?? 0) > before).toBe(true)
    })
  })

  test('실행 방식을 바꾸면 계정 목록과 이 AI 의 고른 계정 캐시를 다시 받게 한다(서버가 묶음을 풀 수 있다)', async () => {
    const { user, queryClient } = await renderDetail(claude({ boundAccounts: { [id]: 1 } }))
    await screen.findByTestId('agent-account-bound')
    // 계정 탭에서 받아 둔 목록이 캐시에 있다고 둔다
    queryClient.setQueryData(agentAccountKeys.list(), ACCOUNTS)
    const boundBefore = queryClient.getQueryState(agentAccountKeys.forAgent(id))?.dataUpdatedAt ?? 0
    await user.click(screen.getByTestId('agent-run-mode-EXTERNAL'))
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    await user.click(within(await screen.findByTestId('agent-run-mode-confirm')).getByTestId('agent-run-mode-confirm-apply'))
    await waitFor(() => expect(queryClient.getQueryState(agentAccountKeys.list())?.isInvalidated).toBe(true))
    await waitFor(() => {
      const st = queryClient.getQueryState(agentAccountKeys.forAgent(id))
      expect(st?.isInvalidated || (st?.dataUpdatedAt ?? 0) > boundBefore).toBe(true)
    })
  })
})

describe('도움말 문맥 — 실행 방식·유형마다 섹션·묶음·대화상자가 맞는 도움말 절로 이어진다 (WP-1507)', () => {
  const id = 200
  /** 화면 칸 testid → 도움말 id 표를 한꺼번에 단언한다. */
  const expectTargets = (map: Record<string, string>) => {
    for (const [testId, helpId] of Object.entries(map)) expectHelpTarget(screen.getByTestId(testId), helpId)
  }
  /** 모든 변형에 있는 섹션. */
  const common = {
    'agent-status-section': 'agent.status',
    'agent-use-toggle': 'agent.status.use',
    'agent-basic-section': 'agent.profile',
    'agent-duty-section': 'agent.work',
    'agent-run-section': 'agent.run',
  }
  const workspace = (over: Partial<AgentResponse> = {}) => createAgent(id, { runtime: 'EXTERNAL', runMode: 'WORKSPACE', ...over })
  const running = createSetting(id, { status: 'RUNNING', desired: 'RUN', observed: createObserved({ agentState: 'WORKING' }) })

  test.each<{ name: string; opts: () => Opts; ready: string; map: Record<string, string>; roles: boolean }>([
    {
      name: 'SERVER(기본)',
      opts: () => ({ agent: createAgent(100) }),
      ready: 'agent-assistant-group',
      roles: true,
      map: {
        'agent-ai-account-group': 'agent.run.account',
        'agent-assistant-group': 'agent.run.assistant',
        'key-issue-form': 'agent.run.keys',
        'agent-danger-section': 'agent.danger',
      },
    },
    {
      name: 'WORKSPACE(Claude Code, 실행 중)',
      opts: () => ({ agent: workspace(), settings: { [id]: running }, claudeFor: [id], repoCredentials: [repoCred(1, 'github.com')], projects: PROJECTS }),
      ready: 'agent-run-menu',
      roles: true,
      map: {
        'agent-run-group': 'agent.status.run',
        'agent-accept-new-work': 'agent.status.new-work',
        'agent-ai-account-group': 'agent.run.account.pick',
        'agent-repo-group': 'agent.run.repo',
        'agent-work-settings-group': 'agent.run.settings',
        'agent-managed-keys-group': 'agent.run.keys',
        'agent-repo-section': 'agent.repos',
        'agent-danger-section': 'agent.danger',
      },
    },
    {
      name: 'EXTERNAL',
      opts: () => ({ agent: createAgent(300, { runtime: 'EXTERNAL', runMode: 'EXTERNAL' }) }),
      ready: 'external-connect-help-open',
      roles: true,
      map: {
        'agent-last-access': 'agent.status',
        'external-connect-card': 'agent.run.keys',
        'key-issue-form': 'agent.run.keys',
        'external-connect-help-open': 'agent.run.keys.connect',
        'agent-repo-section': 'agent.repos',
      },
    },
    {
      name: '개인 비서',
      opts: () => ({ agent: createAgent(400, { type: 'PERSONAL', ownerName: '홍길동' }) }),
      ready: 'key-issue-blocked',
      roles: false,
      map: { 'agent-ai-account-group': 'agent.run.account', 'key-issue-blocked': 'agent.run.keys', 'agent-run-mode-lock': 'agent.run.mode' },
    },
    {
      name: '공통 비서',
      opts: () => ({ agent: createAgent(500, { type: 'WORKSPACE' }) }),
      ready: 'workspace-assistant-current',
      roles: true,
      map: { 'agent-assistant-group': 'agent.run.assistant', 'agent-run-mode-lock': 'agent.run.mode', 'agent-danger-section': 'agent.danger' },
    },
    {
      name: '사용 중지(기본)',
      opts: () => ({ agent: createAgent(600, { isActive: false }) }),
      ready: 'key-issue-blocked',
      roles: true,
      map: { 'agent-ai-account-group': 'agent.run.account', 'key-issue-blocked': 'agent.run.keys' },
    },
    {
      name: '사용 중지(작업 공간)',
      opts: () => ({ agent: workspace({ isActive: false }), settings: { [id]: createSetting(id) }, claudeFor: [id] }),
      ready: 'key-issue-blocked',
      roles: true,
      map: { 'agent-ai-account-group': 'agent.run.account.pick', 'key-issue-blocked': 'agent.run.keys' },
    },
    {
      name: '지원이 끝난 방식',
      opts: () => ({ agent: workspace(), settings: { [id]: createSetting(id, { templateName: 'old-runner', templateMissing: true }) }, claudeFor: [id] }),
      ready: 'agent-run-mode-unsupported',
      roles: true,
      map: { 'agent-run-mode-unsupported': 'agent.run', 'agent-run-mode-old-runner': 'agent.run.mode' },
    },
  ])('$name', async ({ opts, ready, map, roles }) => {
    await renderDetail(opts())
    await screen.findByTestId(ready)
    expectTargets({ ...common, ...map })
    expectHelpTarget(screen.getByRole('radiogroup', { name: '실행 방식' }), 'agent.run.mode')
    if (roles) expectHelpTarget(await screen.findByRole('heading', { name: '역할 할당' }), 'agent.roles')
  })

  test('사용 중지·종료·작업 화면·입력 허용 확인 창은 상태 하위 절로 이어진다', async () => {
    const observed = createObserved({ agentState: 'WORKING', agentIssueKeys: ['WP-1'] })
    const { user } = await renderDetail({
      agent: workspace(),
      settings: { [id]: createSetting(id, { status: 'RUNNING', desired: 'RUN', observed }) },
      claudeFor: [id],
      repoCredentials: [repoCred(1, 'github.com')],
    })
    await openRunMenu(user)
    expectHelpTarget(await screen.findByTestId('agent-screen-open'), 'agent.status.screen')
    // 메뉴는 포털이라 실행 묶음의 도움말을 물려받지 못한다 — 메뉴 본문에 단 값을 재시작·종료가 따르는지 본다(WP-2823 리뷰 후속).
    expectHelpTarget(screen.getByTestId('agent-runtime-restart'), 'agent.status.run')
    expectHelpTarget(screen.getByTestId('agent-runtime-stop'), 'agent.status.run')
    await user.click(await screen.findByTestId('agent-runtime-stop'))
    expectHelpTarget(await screen.findByRole('alertdialog'), 'agent.status.run')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('switch', { name: '사용' }))
    expectHelpTarget(await screen.findByRole('alertdialog'), 'agent.status.use')
  })

  test('방식 바꾸기 묶음·확인 창은 실행 방식 절, 키 폐기 확인 창은 접속 키 절로 이어진다', async () => {
    const key: AgentApiKey = { ...NOW_KEY, id: 9, managed: false, expiresAt: null }
    const { user } = await renderDetail({ agent: createAgent(100), keys: [key] })
    await user.click(await screen.findByTestId('key-revoke-9'))
    expectHelpTarget(await screen.findByRole('alertdialog'), 'agent.run.keys')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('agent-run-mode-EXTERNAL'))
    expectHelpTarget(await screen.findByTestId('agent-run-mode-pending'), 'agent.run.mode')
    await user.click(screen.getByTestId('agent-run-mode-apply'))
    expectHelpTarget(await screen.findByTestId('agent-run-mode-confirm'), 'agent.run.mode')
  })

  test('저장소 연결하기·다시 연결·호스트 추가 대화상자는 토큰 절, 연결 끊기 확인 창은 저장소 연결 절로 이어진다', async () => {
    const projects = [
      ...PROJECTS,
      { projectKey: 'TTP', name: 'TTP', repositoryUrl: 'https://gitlab.iacloud.kr/t/ttp.git', repositoryBranch: 'main', repositoryHost: 'gitlab.iacloud.kr' },
    ]
    const { user } = await renderDetail({ agent: workspace(), settings: { [id]: createSetting(id) }, claudeFor: [id], projects, repoCredentials: [repoCred(1, 'github.com')] })
    const close = async (testId: string) => {
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByTestId(testId)).not.toBeInTheDocument())
    }
    await user.click(await screen.findByTestId('agent-repo-connect-gitlab.iacloud.kr'))
    expectHelpTarget(await screen.findByTestId('agent-repo-dialog'), 'agent.run.repo.token')
    await close('agent-repo-dialog')
    await user.click(screen.getByTestId('agent-repo-reconnect-github.com'))
    expectHelpTarget(await screen.findByTestId('agent-repo-dialog'), 'agent.run.repo.token')
    await close('agent-repo-dialog')
    await user.click(screen.getByTestId('agent-repo-add'))
    expectHelpTarget(await screen.findByTestId('agent-repo-dialog'), 'agent.run.repo.token')
    await close('agent-repo-dialog')
    await user.click(screen.getByTestId('agent-repo-revoke-github.com'))
    expectHelpTarget(await screen.findByTestId('agent-repo-revoke-dialog'), 'agent.run.repo')
  })

  test('계정 고르기 대화상자는 계정 고르기 절로 이어진다', async () => {
    const { user } = await renderDetail({ agent: workspace(), settings: { [id]: createSetting(id) }, claudeFor: [id], accounts: [createAccount({ id: 1, label: 'Claude 팀 A' })] })
    await user.click(await screen.findByTestId('agent-account-pick'))
    expectHelpTarget(await screen.findByTestId('agent-account-choose-dialog'), 'agent.run.account.pick')
  })

  test('기본 방식 AI 연결하기 대화상자는 AI 계정 절로 이어진다', async () => {
    const { user } = await renderDetail({ agent: createAgent(100) })
    await user.click(await screen.findByTestId('oauth-token-register'))
    expectHelpTarget(await screen.findByRole('dialog'), 'agent.run.account')
  })

  test('설정 가이드 단추가 없고, 화면 참고에 매뉴얼 설명과 에이전트 대상이 함께 실린다', async () => {
    await renderDetail({ agent: createAgent(100, { name: '내부봇', username: 'ai-dev' }), probe: true })
    await waitFor(() => expect(currentScreenContext()?.scope?.facts).toBeDefined())
    const ctx = currentScreenContext()!
    expect(ctx.view).toBe('설정 · 에이전트 상세')
    expect(ctx.focus?.refs?.username).toBe('ai-dev')
    // 자리표시는 화면이 준 이 에이전트의 아이디로 채운다.
    expect(ctx.scope!.facts).toContainEqual({ label: '소개', value: '에이전트 상세 본문. 아이디는 ai-dev 이다.' })
  })

  test('대상에 지금 실행 방식과 작업 공간 방식의 자원 한 줄을 싣는다', async () => {
    await renderDetail({ agent: workspace(), settings: { [id]: createSetting(id) }, probe: true })
    await waitFor(() => expect(currentScreenContext()?.focus?.facts).toContainEqual({ label: '자원', value: '평소 4코어·8GiB, 많이 쓸 때 최대 8코어·16GiB' }))
    expect(currentScreenContext()!.focus!.facts).toContainEqual({ label: '실행 방식', value: 'Claude Code' })
  })

  test('실행 방식 정의를 받는 동안에는 실행 방식·자원을 싣지 않는다(「-」 도 싣지 않는다)', async () => {
    await renderDetail({
      agent: workspace(),
      settings: { [id]: createSetting(id) },
      probe: true,
      readyTestId: 'agent-detail-page',
      extraHandlers: [http.get('/api/v1/admin/agent-templates', () => new Promise<Response>(() => {}))],
    })
    await waitFor(() => expect(currentScreenContext()?.focus?.label).toBeDefined())
    await new Promise((r) => setTimeout(r, 50))
    const labels = currentScreenContext()!.focus!.facts!.map((f) => f.label)
    expect(labels).not.toContain('실행 방식')
    expect(labels).not.toContain('자원')
  })

  test('기본 방식은 실행 방식만 — 자원은 싣지 않는다', async () => {
    await renderDetail({ agent: createAgent(100, { name: '내부봇', username: 'ai-dev' }), probe: true })
    await waitFor(() => expect(currentScreenContext()?.focus?.facts).toContainEqual({ label: '실행 방식', value: '기본' }))
    expect(currentScreenContext()!.focus!.facts!.map((f) => f.label)).not.toContain('자원')
  })

  test('실행 설정이 FAILED 면 화면 참고 focus.facts 에 실행 상태·실패 사유가 실린다 (WP-1511)', async () => {
    const setting = createSetting(id, { status: 'FAILED', desired: 'RUN', observed: createObserved({ message: 'ImagePullBackOff' }) })
    await renderDetail({ agent: workspace(), settings: { [id]: setting }, claudeFor: [id], probe: true })
    await waitFor(() => expect(currentScreenContext()?.focus?.facts).toContainEqual({ label: '실패 사유', value: 'ImagePullBackOff' }))
    expect(currentScreenContext()!.focus!.facts).toContainEqual({ label: '실행 상태', value: '오류' })
    // 기존 facts 뒤에 붙고 상한(12) 안이다.
    expect(currentScreenContext()!.focus!.facts!.length).toBeLessThanOrEqual(12)
  })

  test('실행 설정 조회가 403 이면 화면 참고에 실행 근거가 없다 (WP-1511)', async () => {
    // 403 응답이 실제로 나갔고 조회가 끝난 뒤에 확인한다 — 아이디 fact 는 첫 렌더부터 있어 그것만 기다리면 근거가 늦게 실려도 통과한다.
    let settingHits = 0
    const { queryClient } = await renderDetail({
      agent: workspace(),
      settings: { [id]: createSetting(id, { status: 'FAILED', desired: 'RUN', observed: createObserved({ message: 'x' }) }) },
      claudeFor: [id],
      probe: true,
      extraHandlers: [
        http.get('/api/v1/admin/agents/:id/runtime-setting', () => {
          settingHits += 1
          return HttpResponse.json({ message: '권한 없음' }, { status: 403 })
        }),
      ],
    })
    await waitFor(() => expect(settingHits).toBeGreaterThan(0))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    // 조회가 끝난 뒤 효과로 올라오는 값까지 반영될 틈을 준다.
    await new Promise((r) => setTimeout(r, 50))
    expect(currentScreenContext()?.focus?.facts).toContainEqual({ label: '아이디', value: expect.any(String) })
    const labels = currentScreenContext()!.focus!.facts!.map((f) => f.label)
    expect(labels).not.toContain('실행 상태')
    expect(labels).not.toContain('실패 사유')
  })

  test('에이전트를 받는 동안에는 화면 이름만 — 대상(focus)은 싣지 않는다', async () => {
    await renderDetail({
      agent: createAgent(100),
      agentResponse: () => new Promise<Response>(() => {}) as unknown as Response,
      readyTestId: 'screen-context-probe',
      probe: true,
    })
    await waitFor(() => expect(currentScreenContext()?.view).toBe('설정 · 에이전트 상세'))
    expect(currentScreenContext()!.focus).toBeUndefined()
  })
})

describe('AI 상세 — 그룹 칸(WP-2916)', () => {
  const GROUPS = [
    { id: 1, name: '개발', sortOrder: 0 },
    { id: 2, name: '운영', sortOrder: 1 },
  ]

  /** 그룹 목록과 소속 변경(PUT)을 받는 핸들러 — 보낸 본문을 puts 에 모은다. */
  function groupHandlers() {
    const puts: unknown[] = []
    const extraHandlers = [
      http.get('/api/v1/admin/agent-groups', () => HttpResponse.json(GROUPS)),
      http.put('/api/v1/admin/agents/:id/group', async ({ request }) => {
        puts.push(await request.json())
        return HttpResponse.json([])
      }),
    ]
    return { puts, extraHandlers }
  }

  test('detail_groupSelect_putsGroup — 그룹 「개발」 을 고르면 PUT {groupId: 1}', async () => {
    const { puts, extraHandlers } = groupHandlers()
    await renderDetail({ agent: createAgent(100, { name: '내부봇', groupId: null }), extraHandlers })
    const user = (await import('@testing-library/user-event')).default.setup()
    await user.click(await screen.findByTestId('agent-group-select'))
    expect(within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual(['그룹 없음', '개발', '운영'])
    await user.click(screen.getByRole('option', { name: '개발' }))
    await waitFor(() => expect(puts).toEqual([{ groupId: 1 }]))
  })

  test('detail_groupSelect_noneSendsNull — 그룹에 있던 AI 를 「그룹 없음」 으로 바꾸면 PUT {groupId: null}', async () => {
    const { puts, extraHandlers } = groupHandlers()
    await renderDetail({ agent: createAgent(100, { name: '내부봇', groupId: 2 }), extraHandlers })
    const user = (await import('@testing-library/user-event')).default.setup()
    const trigger = await screen.findByTestId('agent-group-select')
    await waitFor(() => expect(trigger).toHaveTextContent('운영'))
    await user.click(trigger)
    await user.click(await screen.findByRole('option', { name: '그룹 없음' }))
    await waitFor(() => expect(puts).toEqual([{ groupId: null }]))
  })

  test('detail_staleGroup_noneSendsNullAndRefetches — 캐시에 없는 그룹 소속이면 고른 값 없이 보이고 「그룹 없음」으로 뺄 수 있다(리뷰 후속)', async () => {
    let groupGets = 0
    const puts: unknown[] = []
    const extraHandlers = [
      http.get('/api/v1/admin/agent-groups', () => {
        groupGets += 1
        return HttpResponse.json(GROUPS)
      }),
      http.put('/api/v1/admin/agents/:id/group', async ({ request }) => {
        puts.push(await request.json())
        return HttpResponse.json([])
      }),
    ]
    await renderDetail({ agent: createAgent(100, { name: '내부봇', groupId: 77 }), extraHandlers })
    const user = (await import('@testing-library/user-event')).default.setup()
    const trigger = await screen.findByTestId('agent-group-select')
    await waitFor(() => expect(trigger).toHaveTextContent('목록에 없는 그룹'))
    // 모르는 그룹이라 목록을 한 번 다시 받는다(받아도 없으면 더 받지 않는다).
    await waitFor(() => expect(groupGets).toBe(2))
    await user.click(trigger)
    await user.click(await screen.findByRole('option', { name: '그룹 없음' }))
    await waitFor(() => expect(puts).toEqual([{ groupId: null }]))
    expect(groupGets).toBeLessThanOrEqual(3)
  })

  test('detail_personal_noGroupSelect — 개인 비서에는 그룹 칸이 없다', async () => {
    const { extraHandlers } = groupHandlers()
    await renderDetail({ agent: createAgent(400, { type: 'PERSONAL', ownerName: '홍길동', name: '홍길동의 비서' }), extraHandlers })
    await screen.findByTestId('agent-ai-account-group')
    expect(screen.queryByTestId('agent-group-select')).not.toBeInTheDocument()
  })
})
