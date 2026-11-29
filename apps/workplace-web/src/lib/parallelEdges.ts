// 평행 간선 묶기(WP-2048·WP-2063) — 실행 그래프(workflowGraphLayout)와 편집 그래프(graphYaml)가 같은 규칙으로
// 같은 (출발, 도착) 간선을 한 선·한 라벨로 합치게 하는 순수 함수. 규칙이 한 곳에 있어야 두 화면의 라벨이 어긋나지 않는다.
import { labelWidth } from './labelWidth'

/** 합친 라벨의 구분자 — 가운뎃점 앞뒤 공백. */
export const PARALLEL_EDGE_LABEL_SEPARATOR = ' · '

/** 같은 출발·도착 간선 묶음 — members 는 처음 나온 순서 그대로다. */
export interface ParallelEdgeGroup<T> {
  from: string
  to: string
  members: T[]
}

/**
 * 간선을 (출발, 도착) 쌍으로 묶는다. 처음 나온 순서를 유지하고, 반대 방향(A→B 와 B→A)은 다른 묶음이다.
 * 걸러 낼 간선(끝 노드가 그려지지 않는 것 등)은 호출하는 쪽이 먼저 뺀다.
 */
export function groupByEndpoints<T extends { from: string; to: string }>(edges: Iterable<T>): ParallelEdgeGroup<T>[] {
  const groups = new Map<string, ParallelEdgeGroup<T>>()
  for (const e of edges) {
    // NUL 은 노드 키에 나올 수 없어 두 키를 이어도 다른 쌍과 겹치지 않는다
    const key = `${e.from}\u0000${e.to}`
    let group = groups.get(key)
    if (!group) {
      group = { from: e.from, to: e.to, members: [] }
      groups.set(key, group)
    }
    group.members.push(e)
  }
  return [...groups.values()]
}

/**
 * 합친 라벨의 최대 폭(`labelWidth` px 단위). 글자 수로는 상한을 잡을 수 없다 — 한 글자 폭이 글자 종류마다 달라
 * 한글 비중이 높은 라벨이 상한 안에서도 화면을 넘었다(실측: 글자 수 상한 28로 자른 한글 라벨 234px × 맞춤 배율 1.54 = 화면 360px > 캔버스 356px).
 * 측정 근거: 390 뷰포트에서 캔버스 실폭 356px(PANE `p-4` 좌우 32px), 맞춤 배율 (356−48)/200 = 1.54 → 라벨이 차지할 실제 폭 예산 356/1.54 ≈ 231px.
 * `labelWidth`(한글 13px·그 밖 7.5px + 여백 8px)는 실제 렌더(글꼴 12px)보다 넉넉히 잡는 추정치라(추정:실제 ≈ 1.0~1.25)
 * 추정 예산 240px 로 잡으면 실제 폭이 예산 안에 남는다.
 * 검산: 순수 한글 최대 13C+8 ≤ 240 → C = 17자 → 실제 폭 ≈ 17×11.5+8 = 203px → 화면 203×1.54 = 313px < 356 ✓ /
 * 흔한 꼴 「조건 1 · 조건 2 · 조건 3 · 기본」 = `labelWidth` 225px(23자) ≤ 240 → 자르지 않는다 ✓.
 * 잔여 위험: 노드 카드(200px)보다 좁은 모양 노드만 있는 그래프는 맞춤 배율이 2까지 올라 예산이 줄 수 있다 — 이때는 캔버스를 팬·줌 해 본다.
 */
export const JOIN_EDGE_LABEL_MAX_WIDTH = 240

/** 상한 판정 — 최종 문자열을 `labelWidth` 로 재어 상한과 비교한다. 세 군데에서 같은 기준으로 쓴다. */
const fitsMaxWidth = (text: string) => labelWidth(text) <= JOIN_EDGE_LABEL_MAX_WIDTH

/**
 * 묶음의 라벨들을 자르지 않고 구분자로 잇는다 — 화면에 그리는 라벨은 `joinEdgeLabels` 가 줄이지만,
 * 줄인 라벨(「…」)의 전체 문구는 접근 이름·마우스 올림(SVG `<title>`)으로 남겨야 해서 같은 구분자로 한 곳에서 만든다(WP-2195 리뷰 후속).
 */
export function fullEdgeLabel(labels: string[]): string {
  return labels.join(PARALLEL_EDGE_LABEL_SEPARATOR)
}

/**
 * 묶음의 화면 라벨(폭 상한으로 줄인 것)과 전체 문구를 함께 만든다 — 빈 라벨은 빼고 잇는다(남기면 구분자만 남는다).
 * 세 그래프(편집·읽기·압축)가 같은 규칙으로 두 값을 얻게 한 곳에 둔다(WP-2195 리뷰 후속).
 */
export function mergedEdgeLabels(labels: string[]): { label: string; fullLabel: string } {
  const parts = labels.filter((l) => l !== '')
  return { label: joinEdgeLabels(parts), fullLabel: fullEdgeLabel(parts) }
}

/**
 * 묶음의 라벨들을 구분자로 잇되 폭이 `JOIN_EDGE_LABEL_MAX_WIDTH` 를 넘지 않게 한다.
 * 넘으면 완결된 라벨까지만 채우고 그 자리에 「…」를 남겨 표시가 끊겼다는 사실을 보여 준다
 * (라벨 가운데에서 폭으로 반 자르지 않는다). 앞 라벨이 상한에 안 들면 뒤의 짧은 라벨을 끼워 넣지 않고
 * 멈춘다(순서 보존). 첫 라벨 하나도 안 들어가면 글자 단위로 잘라 「…」를 붙이고, 끝에 남은 구분자 조각은 지운다.
 */
export function joinEdgeLabels(labels: string[]): string {
  const joined = fullEdgeLabel(labels)
  if (fitsMaxWidth(joined)) return joined

  // 완결된 라벨만 순서대로 채운다 — 후보(지금까지 + 이번 라벨)에 「…」를 더한 폭이 상한 안일 때만 확정하고,
  // 안 들어오는 순간 멈춘다(break). 뒤의 짧은 라벨을 먼저 끼우면 순서가 어긋나므로 건너 끼우지 않는다.
  const kept: string[] = []
  for (const label of labels) {
    const candidate = [...kept, label].join(PARALLEL_EDGE_LABEL_SEPARATOR)
    if (!fitsMaxWidth(`${candidate}…`)) break
    kept.push(label)
  }

  if (kept.length > 0) return `${kept.join(PARALLEL_EDGE_LABEL_SEPARATOR)}…`

  // 첫 라벨 하나도 상한에 안 드는 경우: 앞에서부터 한 글자씩 늘려 「…」를 붙여도 상한 안인 마지막 위치에서 자른다.
  // 잘린 끝에 구분자 조각(「 ·」 등)이 남지 않도록 끝의 공백·구분자를 지운다.
  let head = ''
  for (const ch of joined) {
    if (!fitsMaxWidth(`${head}${ch}…`)) break
    head += ch
  }
  return `${head.replace(/[ ·]+$/, '')}…`
}
