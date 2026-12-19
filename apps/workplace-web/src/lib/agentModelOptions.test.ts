// 작업 설정 「모델」 칸 선택지(WP-1405) — 정적 별칭 + 연결된 계정의 모델 목록 합치기, 상태 판정, 저장값 보존.
import { AxiosError, AxiosHeaders } from 'axios'
import { describe, expect, test } from 'vitest'

import type { AgentTemplateConfigField } from '../types/agentRuntime'
import { type AgentCredentialQuery, type AgentModelsQuery, modelFieldOptions, SAVED_NOT_IN_REPORT_HINT, withSavedOption } from './agentModelOptions'

const FIELD: AgentTemplateConfigField = {
  key: 'model',
  label: '모델',
  type: 'select',
  optionsFrom: 'account-models',
  options: [
    { value: 'opus', label: 'Opus(최신)' },
    { value: 'sonnet', label: 'Sonnet(최신)' },
  ],
  default: 'opus',
  required: true,
}

const LIVE = {
  provider: 'anthropic' as const,
  models: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'opus', label: '중복 별칭' },
    { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
  ],
}

/** 상태 코드를 가진 Axios 오류 — 화면이 받는 조회 실패와 같은 모양. */
function httpError(status: number) {
  const headers = new AxiosHeaders()
  return new AxiosError('fail', String(status), { headers }, null, {
    status,
    statusText: '',
    headers: {},
    config: { headers },
    data: {},
  })
}

/** Claude 구독이 연결된 상태 — 템플릿 계정과 같다. */
const CLAUDE: AgentCredentialQuery = { provider: 'anthropic', isPending: false }

/** 모델 목록 조회 결과 모양 — 받음·조회 중·실패. */
const loaded = (data: AgentModelsQuery['data']): AgentModelsQuery => ({ data, error: null, isPending: false })
const PENDING: AgentModelsQuery = { data: undefined, error: null, isPending: true }
const failed = (status: number): AgentModelsQuery => ({ data: undefined, error: httpError(status), isPending: false })

/** Claude Code 모델 칸으로 부른다 — 기본은 Claude 연결·계정 목록 받음·저장값 opus. */
function run({ query = loaded(LIVE), credential = CLAUDE, saved = 'opus' }: { query?: AgentModelsQuery; credential?: AgentCredentialQuery; saved?: string } = {}) {
  return modelFieldOptions({ field: FIELD, account: 'anthropic', credential, query, saved })
}

const values = (r: ReturnType<typeof modelFieldOptions>) => r.options.map((o) => o.value)

describe('modelFieldOptions', () => {
  test('live — 정적 별칭을 맨 앞에, 이어 계정 목록을 두고 겹치는 값은 하나만 남긴다', () => {
    const r = run()

    expect(r.status).toBe('live')
    expect(r.hint).toBeNull()
    expect(values(r)).toEqual(['opus', 'sonnet', 'claude-opus-5-5', 'claude-sonnet-5'])
    // 겹친 값은 정적 쪽 이름을 쓴다
    expect(r.options[0]).toEqual({ value: 'opus', label: 'Opus(최신)' })
    expect(r.options[2]).toEqual({ value: 'claude-opus-5-5', label: 'Claude Opus 5.5' })
  })

  test('loading — 조회 중이면 정적 선택지와 불러오는 중 안내', () => {
    const r = run({ query: PENDING })

    expect(r.status).toBe('loading')
    expect(values(r)).toEqual(['opus', 'sonnet'])
    expect(r.hint).toContain('불러오는 중')
  })

  test('응답 계정이 템플릿 계정과 다르면 otherAccount — 그 계정의 모델을 섞지 않는다', () => {
    const r = run({ query: loaded({ provider: 'opencode', models: [{ id: 'openai/gpt-x', label: 'GPT X' }] }) })

    expect(r.status).toBe('otherAccount')
    expect(values(r)).toEqual(['opus', 'sonnet'])
  })

  test('연결된 계정 종류가 다르면 otherAccount — 정적 선택지·저장값만, 필요한 계정 이름으로 안내', () => {
    const r = run({ credential: { provider: 'opencode', isPending: false }, query: PENDING, saved: 'claude-haiku-4-5' })

    expect(r.status).toBe('otherAccount')
    expect(values(r)).toEqual(['claude-haiku-4-5', 'opus', 'sonnet'])
    expect(r.hint).toBe(
      '연결된 AI 계정이 이 실행 방식에 맞지 않아 기본 선택지를 보여 줍니다. Claude 구독 계정을 연결하면 그 계정의 모델이 보입니다.',
    )
  })

  test('AI 계정이 연결돼 있지 않으면 noAccount — 모델 조회 결과를 보지 않는다', () => {
    const r = run({ credential: { provider: null, isPending: false }, query: PENDING })

    expect(r.status).toBe('noAccount')
    expect(values(r)).toEqual(['opus', 'sonnet'])
    expect(r.hint).toBe('고른 계정이 쓸 수 있는 모델이 보입니다.')
  })

  test('연결 조회 중이면 loading, 연결 조회가 실패하면 failed', () => {
    expect(run({ credential: { provider: undefined, isPending: true }, query: PENDING }).status).toBe('loading')
    expect(run({ credential: { provider: undefined, isPending: false }, query: PENDING }).status).toBe('failed')
  })

  test('빈 목록이면 failed — 정적 선택지로', () => {
    const r = run({ query: loaded({ provider: 'anthropic', models: [] }) })

    expect(r.status).toBe('failed')
    expect(values(r)).toEqual(['opus', 'sonnet'])
    expect(r.hint).toContain('불러오지 못해')
  })

  test('로그인 계정(chatgpt)의 빈 목록은 failed 가 아니라 awaitingReport — 정적 선택지로, 켜면 보인다는 안내', () => {
    const r = modelFieldOptions({
      field: FIELD,
      account: 'chatgpt',
      credential: { provider: 'chatgpt', isPending: false },
      query: loaded({ provider: 'chatgpt', models: [] }),
      saved: 'opus',
    })

    expect(r.status).toBe('awaitingReport')
    expect(values(r)).toEqual(['opus', 'sonnet'])
    expect(r.hint).toBe('기본 모델 목록을 보여 줍니다. AI를 켜면 이 계정이 실제로 쓸 수 있는 목록으로 바뀝니다.')
    expect(r.hint).not.toContain('불러오지 못해')
  })

  test('로그인 계정(genia)도 같다 — 목록을 보고받으면 live 로 정적 선택지 대신 보고 목록(저장값은 맨 앞에 남는다)', () => {
    const base = { field: FIELD, account: 'genia' as const, credential: { provider: 'genia' as const, isPending: false }, saved: 'opus' }

    expect(modelFieldOptions({ ...base, query: loaded({ provider: 'genia', models: [] }) }).status).toBe('awaitingReport')
    const live = modelFieldOptions({ ...base, query: loaded({ provider: 'genia', models: [{ id: 'gpt-6-luna', label: 'GPT-6-Luna' }] }) })
    expect(live.status).toBe('live')
    expect(live.hint).toBe(SAVED_NOT_IN_REPORT_HINT) // 저장값(opus)이 보고 목록에 없어 안내가 붙는다(리뷰 후속)
    expect(values(live)).toEqual(['opus', 'gpt-6-luna'])
  })

  test('로그인 계정이어도 조회가 실패(500)하면 failed — 안내를 바꾸지 않는다', () => {
    const r = modelFieldOptions({
      field: FIELD,
      account: 'chatgpt',
      credential: { provider: 'chatgpt', isPending: false },
      query: failed(500),
      saved: 'opus',
    })

    expect(r.status).toBe('failed')
    expect(r.hint).toContain('불러오지 못해')
  })

  test('404(연결 없음)면 noAccount', () => {
    const r = run({ query: failed(404) })

    expect(r.status).toBe('noAccount')
    expect(values(r)).toEqual(['opus', 'sonnet'])
  })

  test('그 밖의 오류(500)면 failed', () => {
    const r = run({ query: failed(500) })

    expect(r.status).toBe('failed')
    expect(values(r)).toEqual(['opus', 'sonnet'])
  })

  test('저장값이 목록 밖이면 그 값을 맨 앞에 덧붙인다 — 빈칸으로 보이지 않게', () => {
    const r = run({ saved: 'claude-haiku-4-5' })

    expect(r.options[0]).toEqual({ value: 'claude-haiku-4-5', label: 'claude-haiku-4-5' })
    expect(values(r)).toEqual(['claude-haiku-4-5', 'opus', 'sonnet', 'claude-opus-5-5', 'claude-sonnet-5'])
  })

  test('저장값이 목록 안이면 덧붙이지 않는다(중복 없음)', () => {
    expect(values(run({ saved: 'claude-sonnet-5' }))).toEqual(['opus', 'sonnet', 'claude-opus-5-5', 'claude-sonnet-5'])
  })

  test('저장값이 비었으면 덧붙이지 않는다', () => {
    expect(values(run({ query: failed(500), saved: '' }))).toEqual(['opus', 'sonnet'])
  })
})

// WP-1410 — OpenCode 템플릿(account opencode): 서버가 OpenAI 호환 연결의 모델을 실시간으로 조회한다. 로그인 계정이 아니므로
// 「AI를 켜면 … 목록으로 바뀝니다」(awaitingReport) 안내는 뜨지 않는다.
describe('modelFieldOptions — OpenCode 템플릿(opencode 계정)', () => {
  const OPENCODE_FIELD: AgentTemplateConfigField = {
    key: 'model',
    label: '모델',
    type: 'select',
    optionsFrom: 'account-models',
    options: [{ value: 'auto', label: '연결에 지정한 모델' }],
    default: 'auto',
    required: true,
  }
  const OPENCODE_CRED: AgentCredentialQuery = { provider: 'opencode', isPending: false }
  const call = (query: AgentModelsQuery) =>
    modelFieldOptions({ field: OPENCODE_FIELD, account: 'opencode', credential: OPENCODE_CRED, query, saved: 'auto' })

  test('live — 기본 선택지(auto) 뒤에 providerId/modelId 실시간 목록이 붙는다', () => {
    const r = call(loaded({ provider: 'opencode', models: [{ id: 'vllm/qwen3-32b', label: 'qwen3-32b' }] }))

    expect(r.status).toBe('live')
    expect(values(r)).toEqual(['auto', 'vllm/qwen3-32b'])
    expect(r.hint).toBeNull()
  })

  test('빈 목록 — 켜면 보인다는 안내가 아니라 불러오지 못했다는 안내다', () => {
    const r = call(loaded({ provider: 'opencode', models: [] }))

    expect(r.status).toBe('failed')
    expect(r.hint).not.toContain('AI를 켜면')
    expect(values(r)).toEqual(['auto'])
  })

  test('Claude 구독이 연결돼 있으면 otherAccount — OpenAI 호환 연결을 안내한다', () => {
    const r = modelFieldOptions({
      field: OPENCODE_FIELD,
      account: 'opencode',
      credential: { provider: 'anthropic', isPending: false },
      query: PENDING,
      saved: 'auto',
    })

    expect(r.status).toBe('otherAccount')
    expect(r.hint).toContain('OpenAI 호환')
  })
})

// WP-3013 — Antigravity 템플릿(account gemini): gemini 는 로그인 계정이라 서버가 목록을 조회하지 못한다. 보고 전에는 템플릿의 정적 선택지
// (agy models 기본 목록)를 보이고, Pod 가 보고하면 그 계정이 실제로 쓸 수 있는 보고 목록으로 바꾼다. 여기서는 정적 3개로 축약해 규칙을 못 박는다.
describe('modelFieldOptions — Antigravity 템플릿(gemini 계정)', () => {
  const STATIC = [
    { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { value: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
    { value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  ]
  const STATIC_VALUES = STATIC.map((o) => o.value)
  const GEMINI_FIELD: AgentTemplateConfigField = {
    key: 'model',
    label: '모델',
    type: 'select',
    optionsFrom: 'account-models',
    options: STATIC,
    default: 'gemini-4-neon-high',
    required: true,
  }
  const call = (query: AgentModelsQuery, saved = 'gemini-4-neon-high') =>
    modelFieldOptions({ field: GEMINI_FIELD, account: 'gemini', credential: { provider: 'gemini', isPending: false }, query, saved })

  test('받기 기록도 보고도 없으면(빈 목록) probeNone — 정적 선택지 그대로, 목록 받기 안내', () => {
    const r = call(loaded({ provider: 'gemini', models: [], canProbe: true }))

    expect(r.status).toBe('probeNone')
    expect(values(r)).toEqual(STATIC_VALUES)
    expect(r.hint).toBe('이 계정의 모델 목록을 아직 받지 않아 기본 목록을 보여 줍니다. 목록을 받거나 AI를 켜면 실제 목록으로 바뀝니다.')
  })

  // WP-3014 — 계정을 넣거나 로그인 정보를 바꾸면 서버가 켜지 않아도 목록을 받는다. 받는 동안·실패 뒤에도 정적(기본) 목록에서 고를 수 있다.
  test('probing — 받는 중이면 정적 선택지 그대로, 받는 중 문구(보고 전 안내가 아님)', () => {
    const r = call(loaded({ provider: 'gemini', models: [], probe: 'PENDING' }))

    expect(r.status).toBe('probing')
    expect(values(r)).toEqual(STATIC_VALUES)
    expect(r.hint).toBe('이 계정의 모델 목록을 받는 중입니다…')
  })

  test('probeFailed — 받지 못했으면 정적 선택지 그대로, 실패 문구', () => {
    const r = call(loaded({ provider: 'gemini', models: [], probe: 'FAILED' }))

    expect(r.status).toBe('probeFailed')
    expect(values(r)).toEqual(STATIC_VALUES)
    expect(r.hint).toBe('이 계정의 모델 목록을 받지 못해 기본 목록을 보여 줍니다. AI를 켜면 실제 목록으로 바뀝니다.')
  })

  test('probe 가 null 이거나 없고 목록이 비었으면 probeNone(다른 로그인 계정의 awaitingReport 는 위 genia 테스트)', () => {
    expect(call(loaded({ provider: 'gemini', models: [], probe: null, canProbe: true })).status).toBe('probeNone')
    expect(call(loaded({ provider: 'gemini', models: [], canProbe: true })).status).toBe('probeNone')
  })

  // 리뷰 후속: 이관 전 옛 Gemini 연결(묶인 계정 없음)은 다시 받기가 늘 400 이라 「목록 받기」 대신 Pod 보고를 기다린다
  test('받기를 걸 수 없는(canProbe 아님) Gemini 연결의 빈 목록은 awaitingReport', () => {
    expect(call(loaded({ provider: 'gemini', models: [], canProbe: false })).status).toBe('awaitingReport')
    expect(call(loaded({ provider: 'gemini', models: [] })).status).toBe('awaitingReport')
  })

  test('받은 목록이 오면 probe 는 무시하고 live — 보고 목록으로 바꾼다', () => {
    const models = [{ id: 'gemini-5-test', label: 'Gemini 5 Test' }]
    for (const probe of ['PENDING', 'FAILED'] as const) {
      const r = call(loaded({ provider: 'gemini', models, probe }), 'gemini-5-test')

      expect(r.status).toBe('live')
      expect(values(r)).toEqual(['gemini-5-test'])
    }
  })

  test('받는 중·실패여도 정적 밖 저장값은 맨 앞에 덧붙이고 「목록에 없습니다」 안내는 내지 않는다', () => {
    const r = call(loaded({ provider: 'gemini', models: [], probe: 'FAILED' }), 'gemini-3-old')

    expect(values(r)).toEqual(['gemini-3-old', ...STATIC_VALUES])
    expect(r.hint).not.toBe(SAVED_NOT_IN_REPORT_HINT)
  })

  test('보고가 정적과 같으면 중복 없이 순서 그대로', () => {
    const r = call(loaded({ provider: 'gemini', models: STATIC.map((o) => ({ id: o.value, label: o.label })) }))

    expect(r.status).toBe('live')
    expect(values(r)).toEqual(STATIC_VALUES)
    expect(r.hint).toBeNull()
  })

  test('보고에만 있는 모델은 보고 순서대로 함께 보인다', () => {
    const reported = [...STATIC.map((o) => ({ id: o.value, label: o.label })), { id: 'gemini-5-test', label: 'Gemini 5 Test' }]
    const r = call(loaded({ provider: 'gemini', models: reported }))

    expect(values(r)).toEqual([...STATIC_VALUES, 'gemini-5-test'])
  })

  test('보고가 정적보다 적으면(낮은 등급 계정) 보고 목록만 — 그 계정이 못 쓰는 정적 모델은 빠진다', () => {
    const r = call(loaded({ provider: 'gemini', models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }] }))

    expect(r.status).toBe('live')
    expect(values(r)).toEqual(['gemini-4-neon-high'])
  })

  test('보고 뒤에도 저장값이 보고 목록 밖이면 맨 앞에 남는다 — 빈칸이 되지 않게', () => {
    const r = call(loaded({ provider: 'gemini', models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }] }), 'claude-sonnet-5-5-high')

    expect(values(r)).toEqual(['claude-sonnet-5-5-high', 'gemini-4-neon-high'])
  })

  test('보고 밖 저장값은 정적 선택지의 라벨로 보이고 「목록에 없습니다」 안내가 붙는다(리뷰 후속)', () => {
    const r = call(loaded({ provider: 'gemini', models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }] }), 'claude-sonnet-5-5-high')

    expect(r.status).toBe('live')
    expect(r.options[0]).toEqual({ value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' })
    expect(r.hint).toBe(SAVED_NOT_IN_REPORT_HINT)
  })

  test('보고 밖 저장값이 정적 선택지에도 없으면 id 그대로 보이고 안내가 붙는다', () => {
    const r = call(loaded({ provider: 'gemini', models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }] }), 'gemini-3-old')

    expect(r.options[0]).toEqual({ value: 'gemini-3-old', label: 'gemini-3-old' })
    expect(r.hint).toBe(SAVED_NOT_IN_REPORT_HINT)
  })

  test('저장값이 보고 목록에 있으면 안내가 없다', () => {
    const r = call(loaded({ provider: 'gemini', models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }] }))

    expect(r.hint).toBeNull()
  })

  test('보고 전(awaitingReport)에는 저장값이 정적 밖이어도 「목록에 없습니다」 안내를 내지 않는다', () => {
    const r = call(loaded({ provider: 'gemini', models: [] }), 'gemini-3-old')

    expect(r.hint).not.toBe(SAVED_NOT_IN_REPORT_HINT)
  })

  test('저장값이 목록 밖이면 맨 앞', () => {
    const r = call(loaded({ provider: 'gemini', models: [] }), 'gemini-3-old')

    expect(values(r)[0]).toBe('gemini-3-old')
    expect(values(r)).toEqual(['gemini-3-old', ...STATIC_VALUES])
  })
})

describe('withSavedOption', () => {
  const OPTS = [{ value: 'a', label: 'A' }]

  test('저장값이 선택지 밖이면 맨 앞에 그 값 그대로 덧붙인다', () => {
    expect(withSavedOption(OPTS, 'gone')).toEqual([{ value: 'gone', label: 'gone' }, ...OPTS])
  })

  test('선택지 안이거나 비었거나 공백뿐이면 그대로 둔다', () => {
    for (const saved of ['a', '', '  ', null, undefined]) expect(withSavedOption(OPTS, saved)).toBe(OPTS)
  })
})
