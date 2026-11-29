// 글자 폭 추정(WP-2089 · WP-2195) — 그래프 배치(graphLayout)와 합친 간선 라벨 상한(parallelEdges)이 같은 수치로 재야
// 노드 자리와 라벨 폭이 어긋나지 않는다. 왜 lib 에 따로 두나: graphLayout.ts 가 parallelEdges.ts 를 이미 불러오므로
// 반대 방향에서 import 하면 순환 참조가 된다.
// 수치(13 / 7.5 / 여백 +8 · Math.ceil)와 정규식은 배치 계산이 의존하므로 절대 바꾸지 않는다.

const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

/** 글자 폭 추정용 — 한글·CJK 는 13px, 그 밖은 7.5px, 좌우 여백 합 8px, 올림. */
export function labelWidth(text: string): number {
  let w = 0
  for (const ch of text) w += CJK.test(ch) ? 13 : 7.5
  return Math.ceil(w + 8)
}
