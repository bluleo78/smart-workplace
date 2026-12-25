// DOM 전역 설치가 TipTap 변환기(markdownCodec)보다 먼저여야 한다 — 워커는 별도 isolate 라 메인의 설치가 보이지 않는다.
import './dom-install'

import { docToMarkdown } from '@smart-workplace/wiki-editor-schema'
import { closestBase, mergeMarkdown3, type MergeResult, type MergeSide, mergeWithSide, prepareMergeSide } from '@smart-workplace/wiki-editor-schema/merge'

import { normalizeMarkdown, planKeepLive, yUpdateToRoot } from './markdownCodec'
import { EMPTY_BODY_REJECTION } from './mergeConstants'
import type { LiveMergeResult, MergeJob, MergeJobMessage, MergeReply, PrepareResult, ResyncJob, WorkerValue } from './mergeRunner'

/**
 * 병합 워커의 작업 처리 — 리스너 없이 처리만 둔 모듈이라 워커 진입점(mergeWorker)과 테스트 워커(testing/faultyMergeWorker)가 각자 자기
 * 리스너에서 handleJob 을 부른다. handleJob 은 워커 스레드 전용이다: 불러오면 DOM 전역을 설치하고(메인 진입점은 이미 설치함), 재병합
 * 회차용 캐시(lastSide)를 모듈에 둔다. 예외는 resyncLive — 워커가 못 끝낸 재병합의 마지막 수단으로 메인 스레드(server)도 직접 부른다.
 * 계산: 정규화·기준본 고르기·블록 병합, 그리고 병합 뒤 keepLive 계획(병합 결과 블록 ↔ 실시간 블록 짝짓기·끝 공백 되붙이기 — 블록마다
 * 직렬화·정규화하고 LCS 표를 채우는 계산). 실시간 문서는 상태 사본(Y 업데이트)으로 받아 다룰 뿐, 적용은 메인 스레드가 한 트랜잭션으로 한다.
 */

/**
 * 마지막 병합의 기준본·AI본 쪽 계산(기준본 고르기 + 블록 나누기·기준↔AI 짝짓기). 같은 요청의 재병합 회차(병합 도중 문서가 바뀜)는
 * 같은 기준본 후보·AI본으로 오므로 이것을 재사용하고 현재본 쪽만 다시 계산한다. 입력 문자열이 같으면 결과도 같아 재사용해도 결과는 같다.
 */
let lastSide: { bases: string[]; ai: string; side: MergeSide } | null = null

/** 기준본 후보·AI본 → 병합 준비물(직전과 같은 입력이면 재사용). */
function mergeSideOf(bases: string[], ai: string): MergeSide {
  const hit = lastSide && lastSide.ai === ai && lastSide.bases.length === bases.length && lastSide.bases.every((b, i) => b === bases[i])
  if (!hit) lastSide = { bases, ai, side: prepareMergeSide(closestBase(bases, ai), ai) }
  return lastSide!.side
}

/**
 * 병합 + 계획 — 실시간 상태 하나에서 현재본(직렬화)과 계획을 함께 만든다(둘이 같은 문서를 가리키게).
 * 현재본은 다시 정규화하지 않는다(WP-329) — 공용 직렬화기 출력이라 강제 줄바꿈 표기는 이미 기준본·AI본과 같고, 문서 전체 재파싱은
 * 큰 노트에서 회차마다 수 초(10000 블록 ≈ 4s)라 워커 시간 상한을 잡아먹는다. 남는 차이(사람이 친 앞 공백 등)는 충돌 수에만 영향이 있다 —
 * 그런 공백만 고친 블록이 "resolved to the AI side" 로그 수에 섞이거나 현재본 = AI본 지름길을 놓칠 수 있다. 보이는 결과는 keepLive 가
 * 실시간 노드로 지킨다.
 */
function merge(job: MergeJob): LiveMergeResult {
  const live = yUpdateToRoot(job.live)
  const current = docToMarkdown(live)
  // 현재본이 곧 AI본이면 병합할 것이 없다 — 준비물도 만들지 않는다(mergeMarkdown3 의 지름길과 같다).
  const merged = current === job.ai ? { markdown: current, conflicts: 0 } : mergeWithSide(mergeSideOf(job.bases, job.ai), current)
  return { ...merged, plan: planKeepLive(live, merged.markdown) }
}

/**
 * 사람이 막 친 글(live)이 지지 않는 3-way 병합(WP-3524). 블록 병합은 셋째 인자 쪽이 충돌에서 이긴다 — 그 자리에 live 를 넣는다.
 * - 이 방향은 종류가 바뀐 블록(문단 → 제목·코드)에서도 친 글자만 옮겨 넣고, 지워지거나 통째로 바뀐 블록이면 실시간 블록을 남긴다.
 * - 다만 같은 문단의 떨어진 두 곳을 고친 것도 충돌로 볼 때가 있다(글자 패치는 방향에 따라 붙고 안 붙는다). 그러면 적용본의 수정이 빠지므로,
 *   반대 방향이 충돌 없이 끝날 때는 그 결과(양쪽 수정이 모두 있음)를 쓴다. 둘 다 충돌이면 실시간 쪽을 지킨다.
 */
function mergeKeepingLive(base: string, live: string, forked: string): MergeResult {
  const kept = mergeMarkdown3(base, forked, live)
  if (kept.conflicts === 0) return kept
  const other = mergeMarkdown3(base, live, forked)
  return other.conflicts === 0 ? other : kept
}

/** 재병합 + 계획 — 기준본 직렬화까지 워커에서 한다(메인 스레드가 문서 전체를 한 번 더 직렬화하지 않게). 계획은 합치기 전 실시간 블록을 가리킨다. */
export function resyncLive(job: ResyncJob): LiveMergeResult {
  const live = yUpdateToRoot(job.live)
  const merged = mergeKeepingLive(docToMarkdown(yUpdateToRoot(job.base)), docToMarkdown(live), job.forked)
  return { ...merged, plan: planKeepLive(live, merged.markdown) }
}

/** 정규화 + 빈 본문 판정(기준본까지만 — 현재본은 server 의 빈 본문 판정, WP-330). 파싱 실패가 먼저다. */
function prepare(body: string, bases: string[], allowEmpty = false): PrepareResult {
  let ai: string
  let normBases: string[]
  try {
    ai = normalizeMarkdown(body)
    normBases = bases.map(normalizeMarkdown)
  } catch (e) {
    return { rejected: `unparseable body: ${(e as Error).message}`, code: 'unparseable_body' }
  }
  // allowEmpty: 되돌리기는 기준본의 내용만 빼므로 빈 본문이 정상이다(그사이 쓴 줄은 3-way 병합이 남긴다).
  if (!allowEmpty && ai.trim() === '' && normBases.some((b) => b.trim() !== '')) {
    return { rejected: EMPTY_BODY_REJECTION, code: 'empty_body' }
  }
  return { ai, bases: normBases }
}

/** 작업 하나를 처리해 답을 만든다 — 계산 예외는 실패 답으로(워커는 산 채로 다음 작업을 받는다). 테스트 워커도 이것을 부른다. */
export function handleJob(job: MergeJobMessage): MergeReply {
  try {
    const value: WorkerValue =
      job.kind === 'prepare' ? prepare(job.body, job.bases, job.allowEmpty) : job.kind === 'resync' ? resyncLive(job) : merge(job)
    return { id: job.id, ok: true, value }
  } catch (e) {
    return { id: job.id, ok: false, error: (e as Error).message }
  }
}
