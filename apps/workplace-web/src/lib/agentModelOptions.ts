// 작업 설정 「모델」 칸 선택지(WP-1405) — 템플릿 칸이 optionsFrom: account-models 이면 그 AI 에 연결된 계정의 모델 목록으로 선택지를 채운다.
// 화면(WorkSettingsFields)은 조회 결과를 이 함수에 넘기기만 한다 — 합치기·상태 판정·저장값 보존 규칙을 한 곳에서 단위 테스트하려고 순수 함수로 둔다.

import type { AgentModels } from '../api/models'
import type { AgentTemplateConfigField, AgentTemplateOption } from '../types/agentRuntime'
import type { CredentialProvider } from '../types/providerCredential'
import { accountFits, accountLabel, isLoginProvider } from './agentAccount'
import { apiErrorStatus } from './api-error'

/**
 * 모델 목록 상태 — loading=조회 중, live=계정 목록을 받음, noAccount=AI 계정이 연결돼 있지 않음,
 * otherAccount=연결된 계정 종류가 이 방식의 계정과 다름(그 계정의 목록은 조회하지 않는다),
 * awaitingReport=로그인 계정(genia·chatgpt·gemini)인데 아직 AI 가 보고한 목록이 없음(WP-1297), failed=그 밖의 실패·빈 목록.
 * probing·probeFailed(WP-3014)=Gemini 로그인 계정의 목록을 서버가 받는 중·받지 못함 — 둘 다 기본(정적) 목록에서 고를 수 있다.
 * probeNone(WP-3014)=묶인 Gemini 계정인데 받기 기록이 없음(이 기능 전에 넣은 계정) — 관리자가 「목록 받기」로 받기를 건다.
 * 서버가 받기를 걸 수 없다고 하면(canProbe 아님 — 이관 전 옛 연결) awaitingReport 다.
 */
export type ModelOptionsStatus =
  | 'loading'
  | 'live'
  | 'noAccount'
  | 'otherAccount'
  | 'awaitingReport'
  | 'probing'
  | 'probeFailed'
  | 'probeNone'
  | 'failed'

/** 칸 아래 도움말 한 줄 — live 는 없다. 서버 오류 메시지를 그대로 붙이지 않는다(토큰·내부 정보가 섞일 수 있어서). */
function hintOf(status: ModelOptionsStatus, account: CredentialProvider | null | undefined): string | null {
  switch (status) {
    case 'loading':
      return '계정의 모델 목록을 불러오는 중입니다.'
    case 'live':
      return null
    case 'noAccount':
      return '고른 계정이 쓸 수 있는 모델이 보입니다.'
    case 'otherAccount':
      // 계정 이름은 화면 공통 표(accountLabel)에서 — AI 계정 묶음과 같은 이름으로 보인다.
      return account
        ? `연결된 AI 계정이 이 실행 방식에 맞지 않아 기본 선택지를 보여 줍니다. ${accountLabel(account)} 계정을 연결하면 그 계정의 모델이 보입니다.`
        : '연결된 AI 계정이 이 실행 방식에 맞지 않아 기본 선택지를 보여 줍니다.'
    case 'awaitingReport':
      // 로그인 계정은 서버가 조회할 수 없어 기본 선택지를 먼저 보이고, Pod 보고가 오면 그 목록으로 바뀐다 — 실패가 아니라 「켜면 바뀐다」로 안내한다.
      return '기본 모델 목록을 보여 줍니다. AI를 켜면 이 계정이 실제로 쓸 수 있는 목록으로 바뀝니다.'
    case 'probing':
      return '이 계정의 모델 목록을 받는 중입니다…'
    case 'probeFailed':
      return '이 계정의 모델 목록을 받지 못해 기본 목록을 보여 줍니다. AI를 켜면 실제 목록으로 바뀝니다.'
    case 'probeNone':
      return '이 계정의 모델 목록을 아직 받지 않아 기본 목록을 보여 줍니다. 목록을 받거나 AI를 켜면 실제 목록으로 바뀝니다.'
    case 'failed':
      return '계정의 모델 목록을 불러오지 못해 기본 선택지를 보여 줍니다.'
  }
}

/** 이 AI 에 연결된 AI 계정 조회 결과 중 이 함수가 보는 부분 — provider 가 null 이면 연결 없음, undefined 면 아직 모르거나 조회 실패. */
export interface AgentCredentialQuery {
  provider: CredentialProvider | null | undefined
  isPending: boolean
}

/**
 * 저장값 보존(WP-1405) — 저장값이 비어 있지 않은데 선택지에 없으면 그 값을 맨 앞에 그대로 덧붙인다. 템플릿에서 선택지가 빠졌거나 계정 목록 밖 id 로
 * 저장해 두었어도 트리거가 빈칸이 되지 않게 한다(서버 withSavedModel 과 같은 규칙). 계정 모델 칸과 정적 select 칸이 함께 쓴다.
 * labelSource 를 주면 덧붙이는 값의 라벨을 거기서 찾고(로그인 계정 보고가 정적 선택지를 바꿔 라벨이 빠졌을 때, WP-3013), 없으면 값 그대로 보인다.
 */
export function withSavedOption(
  options: AgentTemplateOption[],
  saved: string | null | undefined,
  labelSource?: AgentTemplateOption[],
): AgentTemplateOption[] {
  if (!saved?.trim() || options.some((o) => o.value === saved)) return options
  return [{ value: saved, label: labelSource?.find((o) => o.value === saved)?.label ?? saved }, ...options]
}

/** 로그인 계정이 보고한 목록에 저장된 모델이 없을 때의 안내(WP-3013 리뷰 후속). */
export const SAVED_NOT_IN_REPORT_HINT = '선택한 모델이 이 계정 목록에 없습니다. 이 계정이 쓸 수 있는 모델을 골라 주세요.'

/** 모델 목록 조회 결과 중 이 함수가 보는 부분(react-query 결과와 같은 이름). */
export interface AgentModelsQuery {
  data: AgentModels | undefined
  error: unknown
  isPending: boolean
}

/**
 * 「모델」 칸의 선택지·상태·도움말을 정한다.
 *
 * 1. 연결된 계정 종류가 템플릿 계정과 같고(그때만 조회한다) 목록이 비어 있지 않을 때만 실시간 목록을 쓴다 — 방식을 바꾸는 중이라 다른 계정이
 *    연결돼 있으면 조회하지 않고 otherAccount 로 알린다. 로그인 계정이 주는 빈 목록도 쓰지 않고 「AI 를 켜면 보입니다」(awaitingReport)로 알린다.
 * 2. 정적 선택지(별칭 「Opus(최신)」 등)를 맨 앞에, 이어 실시간 목록을 두고 value 가 겹치면 앞의 것만 남긴다(WP-1405 Q1 → A).
 *    다만 로그인 계정(genia·chatgpt·gemini)은 보고 목록이 오면 정적 선택지 대신 보고 목록만 쓴다(WP-3013) — 정적 선택지는 보고 전 기본 목록이다.
 * 3. 저장값이 선택지에 없으면 맨 앞에 그대로 덧붙인다 — 트리거가 빈칸이 되지 않게(서버 withSavedModel 과 같은 규칙).
 *
 * 서버가 안에서 정적 Anthropic 목록으로 폴백한 200 은 화면이 구분할 수 없다 — 그 목록도 계정이 쓸 수 있는 실제 id 라 live 로 둔다.
 */
export function modelFieldOptions({
  field,
  account,
  credential,
  query,
  saved,
}: {
  field: AgentTemplateConfigField
  account: CredentialProvider | null | undefined
  credential: AgentCredentialQuery
  query: AgentModelsQuery
  saved: string | null | undefined
}): { options: AgentTemplateOption[]; status: ModelOptionsStatus; hint: string | null } {
  const status = statusOf(account, credential, query)
  const live: AgentTemplateOption[] =
    status === 'live' ? (query.data?.models ?? []).map((m) => ({ value: m.id, label: m.label })) : []
  // 로그인 계정(WP-3013)의 보고 목록은 그 계정이 실제로 쓸 수 있는 전부다 — 정적 선택지(유료 등급 기준 기본 목록)를 남기면 못 쓰는 모델을
  // 고를 수 있으므로 보고가 오면 보고 목록으로 바꾼다. 별칭이 있는 서버 조회 계정(Claude 등)은 지금처럼 정적 선택지 뒤에 붙인다.
  const replacesStatic = status === 'live' && query.data != null && isLoginProvider(query.data.provider)
  const options: AgentTemplateOption[] = []
  const seen = new Set<string>()
  for (const o of replacesStatic ? live : [...field.options, ...live]) {
    if (seen.has(o.value)) continue
    seen.add(o.value)
    options.push(o)
  }
  // 로그인 계정 보고 목록에 저장값이 없으면(WP-3013 리뷰 후속) 그 모델을 이 계정이 못 쓸 수 있어 실행 때 agy 가 뜨지 못할 수 있으므로 안내한다.
  // 덧붙이는 저장값은 정적 선택지의 라벨을 빌려 원시 id 로 보이지 않게 한다(보고가 정적 선택지를 바꿔 빠진 라벨).
  const savedMissing = replacesStatic && saved != null && saved.trim() !== '' && !seen.has(saved)
  return {
    options: withSavedOption(options, saved, field.options),
    status,
    hint: savedMissing ? SAVED_NOT_IN_REPORT_HINT : hintOf(status, account),
  }
}
/**
 * 상태를 정한다 — 먼저 연결된 계정(없음 → noAccount, 다른 종류 → otherAccount, 아직 모름 → loading, 조회 실패 → failed),
 * 맞는 계정이면 모델 목록 조회 결과(404 → noAccount, 응답 계정이 다르면 otherAccount, 로그인 계정의 빈 목록 → probe 가 PENDING·FAILED 면
 * probing·probeFailed, 받기 기록이 없고 받기를 걸 수 있는(canProbe) Gemini 계정이면 probeNone, 아니면 awaitingReport,
 * 그 밖의 빈 목록·오류 → failed).
 */
function statusOf(
  account: CredentialProvider | null | undefined,
  credential: AgentCredentialQuery,
  query: AgentModelsQuery,
): ModelOptionsStatus {
  if (credential.provider === null) return 'noAccount'
  if (credential.provider === undefined) return credential.isPending ? 'loading' : 'failed'
  // 「이 계정이 이 방식에 맞는가」는 공용 규칙(accountFits) 하나로 본다 — 켜기 전 확인·확인 창과 같은 판정.
  const fits = (p: CredentialProvider) => accountFits(p, { mode: 'WORKSPACE', template: { account } })
  if (!fits(credential.provider)) return 'otherAccount'
  if (query.data) {
    // 조회와 연결 변경이 엇갈려 다른 계정의 목록이 왔으면 섞지 않는다.
    if (!fits(query.data.provider)) return 'otherAccount'
    if (query.data.models.length > 0) return 'live'
    // 로그인 계정(WP-1297)의 빈 목록은 실패가 아니라 AI 가 아직 목록을 보고하지 않은 것 — 서버가 조회할 수 없는 계정이다.
    // 다만 Gemini 계정은 서버가 일회성 Pod 로 목록을 받는다(WP-3014) — 받는 중·받지 못함이면 그 상태를 먼저 알린다.
    if (!isLoginProvider(query.data.provider)) return 'failed'
    if (query.data.probe === 'PENDING') return 'probing'
    if (query.data.probe === 'FAILED') return 'probeFailed'
    // 받기 기록이 없는 Gemini 계정(이 기능 전에 넣은 계정) — 서버가 받기를 건 적이 없으니 관리자가 걸 수 있게 따로 알린다.
    // 서버가 받기를 걸 수 있다고 할 때만(canProbe — 묶인 계정) — 이관 전 옛 Gemini 연결은 다시 받기가 늘 400 이라 Pod 보고를 기다린다.
    if (query.data.provider === 'gemini' && query.data.canProbe) return 'probeNone'
    return 'awaitingReport'
  }
  if (query.error) return apiErrorStatus(query.error) === 404 ? 'noAccount' : 'failed'
  return query.isPending ? 'loading' : 'failed'
}
