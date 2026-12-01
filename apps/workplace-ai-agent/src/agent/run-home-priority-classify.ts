// 홈 우선순위 분류 러너 — 후보 목록을 LLM 에 보내 항목별 중요도·긴급도 점수(0~100)를 받는다.
// run-issue-classify-ai.ts 의 "runText 호출 → 첫 완결 JSON 객체 추출 → zod 재검증 → 실패 시 폴백" 패턴을 미러한다.
import { z } from 'zod'
import { extractJsonObject } from './mail-parser.js'
import { ModelOutputError } from './provider-error.js'
import { runText } from './run-messaging-ai.js'
import { clip } from './text-format.js'
import type { RunAgentDeps } from './run-agent.js'

// 개별 후보 항목 — 이슈 마감/멘션/드래프트 등 소스 종류를 가리지 않는다.
export interface PriorityClassifyItem {
  sourceType: string
  sourceId: string
  title: string
  context: string
}

export interface PriorityClassifyInput {
  items: PriorityClassifyItem[]
  assistantAgentId: number
  model: string
  maxTurns: number
  timeoutMs: number
}

export interface PriorityClassifyResult {
  sourceType: string
  sourceId: string
  importanceScore: number
  urgencyScore: number
  reason: string
}

// reason 은 홈 화면에서 한 줄로 truncate 되어 보이므로 긴 문장은 화면에 이득 없이 출력 토큰(=지연·타임아웃 위험)만 늘린다.
// 그래서 프롬프트로 20자 이내를 요구하고, 모델이 지시를 약간 넘긴 구절은 살리되 장문만 막는 저장 방어선을 30자로 둔다(20/30 여유).
// 자르기는 공용 clip(UTF-16 단위, 서로게이트 쌍은 쪼개지 않음, 「…」는 상한 밖)을 그대로 쓴다.
const REASON_MAX_CHARS = 30

// sourceId 는 4개의 독립된 BIGSERIAL 시퀀스(이슈/알림/메일/대화)에서 온 원시 PK 라 단독으로는 충돌한다
// (예: 이슈#1과 알림#1이 둘 다 sourceId="1"). sourceType 을 함께 반환하게 해 (sourceType, sourceId)
// 복합키로만 후보를 식별할 수 있게 한다 — Java 쪽 PriorityItemRepository.replaceForUser 의
// "sourceType:sourceId" 키 규약과 프론트 SynthesisLayer.tsx 매처가 이미 이 복합키를 쓴다.
const scoreLineSchema = z.object({
  sourceType: z.string(),
  sourceId: z.string(),
  importanceScore: z.number().int().min(0).max(100),
  urgencyScore: z.number().int().min(0).max(100),
  reason: z.string().transform((s) => clip(s.trim(), REASON_MAX_CHARS)),
})

const llmOutputSchema = z.object({ results: z.array(scoreLineSchema) })

const PRIORITY_CLASSIFY_SYSTEM_PROMPT =
  '아래 항목들을 하나씩 읽고 중요도(importanceScore)와 긴급도(urgencyScore)를 0~100 정수로 독립적으로 ' +
  '판단해. 소스 타입에 따라 고정된 순위를 매기지 말고 각 항목의 실제 내용(제목·맥락)을 근거로 판단해. ' +
  '각 항목마다 근거(reason)를 한국어 20자 이내의 짧은 구절로 줘(문장·설명 금지 — 항목 내용에 맞는 핵심어만, 예: "오늘 마감", "대표 회신 요청", "배포 장애 언급"). sourceId 는 소스 타입마다 별개 채번이라 sourceId 만으로는 ' +
  '항목을 구분할 수 없으니, 결과 각 줄에 입력에 있던 sourceType 값을 그대로 반드시 포함해. ' +
  '다른 텍스트 없이 반드시 아래 JSON 형식만 반환:\n' +
  '{"results":[{"sourceType":"...","sourceId":"...","importanceScore":0,"urgencyScore":0,"reason":"..."}]}'

function buildUserMessage(items: PriorityClassifyItem[]): string {
  return items
    .map((it, i) => `${i + 1}. sourceId=${it.sourceId} type=${it.sourceType} title="${it.title}" context="${it.context}"`)
    .join('\n')
}

// LLM 텍스트에서 JSON 추출 → Zod 검증 → 실패 시 빈 결과 폴백(issue-classify/summary 폴백 패턴 미러).
// ⚠️ 빈 결과는 "점수 없음"으로 해석되며 호출부(홈 정렬)가 해당 항목을 후순위 처리하는 안전한 폴백이다.
export function parsePriorityClassifyJson(text: string): { results: PriorityClassifyResult[] } {
  // 최상위 첫 완결 객체를 쓴다(mail 분석과 같은 추출) — 객체가 이어 붙거나 뒤에 잡설 '}' 가 붙어도, 문자열 안 날 줄바꿈이 있어도 읽히고
  // 잘려서 짝 없는 바깥 객체 안의 중첩 객체는 결과로 읽지 않는다(WP-2105).
  let first: Record<string, unknown>
  try {
    first = extractJsonObject(text)
  } catch (e) {
    if (e instanceof ModelOutputError || e instanceof SyntaxError) {
      console.warn('[home-priority-classify] JSON 없음·파싱 실패:', e.message)
      return { results: [] }
    }
    throw e
  }
  const parsed = llmOutputSchema.safeParse(first)
  if (!parsed.success) {
    console.warn('[home-priority-classify] Zod 검증 실패:', parsed.error.message)
    return { results: [] }
  }
  return parsed.data
}

/**
 * 후보 항목들을 LLM 에 보내 중요도·긴급도를 독립된 두 축으로 판단시킨다. 항목이 없으면 LLM 호출 없이
 * 빈 결과를 즉시 반환한다.
 */
export async function runHomePriorityClassify(
  input: PriorityClassifyInput,
  deps: RunAgentDeps,
): Promise<{ results: PriorityClassifyResult[] }> {
  if (input.items.length === 0) return { results: [] }

  const text = await runText(
    PRIORITY_CLASSIFY_SYSTEM_PROMPT,
    buildUserMessage(input.items),
    input,
    deps,
    'home-priority-classify',
  )
  return parsePriorityClassifyJson(text)
}
