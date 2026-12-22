/**
 * 메일 첨부 한 줄 칩 줄에서 「접힌 상태」로 보일 칩 개수를 계산하는 순수 함수(WP-3154).
 *
 * 칸 폭을 DOM 에서 재서 이 함수에 넘기면 화면은 앞에서부터 그 개수만큼만 그리고,
 * 나머지는 「+n개」 단추로 접는다. 측정과 계산을 나눠 두어 jsdom 에서도 규칙을 단위 테스트할 수 있다.
 */

/** countVisibleAttachments 입력. 모든 값은 px. */
export interface AttachmentFitInput {
  /** 접힌 상태(칩 최대 폭 190px 적용)에서 잰 칩별 폭. 첨부 순서대로. */
  chipWidths: number[];
  /** 칩 줄이 쓸 수 있는 칸 폭. 0 이하이면 아직 재지 못한 것으로 본다. */
  containerWidth: number;
  /** 칩과 칩(또는 칩과 「+n개」) 사이 간격. */
  gap: number;
  /** 「+n개」 단추의 폭. */
  moreWidth: number;
}

/**
 * 접힌 한 줄에 보일 칩 개수를 구한다.
 *
 * 규칙
 * - 칩이 없으면 0.
 * - 칸 폭을 재지 못했으면(≤ 0) 전부 — 폭 없이 접으면 첫 그리기에서 칩이 깜박이며 사라지기 때문이다.
 * - 칩과 gap 을 모두 합해 칸에 들어가면 전부. 이때는 접을 게 없으니 「+n개」 자리를 빼지 않는다
 *   (폭이 정확히 같아도 들어간다).
 * - 그렇지 않으면 「+n개」 단추가 줄을 넘지 않도록 그 자리(gap + moreWidth)를 미리 빼고,
 *   앞에서부터 들어가는 최대 개수를 센다.
 * - 아무리 좁아도 최소 1개는 보인다 — 첨부가 있는데 하나도 안 보이면 무엇이 붙었는지 알 수 없다.
 *
 * @returns 보일 칩 개수. 칩이 있으면 1 이상 chipWidths.length 이하, 없으면 0.
 */
export function countVisibleAttachments({
  chipWidths,
  containerWidth,
  gap,
  moreWidth,
}: AttachmentFitInput): number {
  const total = chipWidths.length;
  if (total === 0) return 0;
  if (containerWidth <= 0) return total;

  // 모든 칩 + 칩 사이 gap 의 합 — 들어가면 접지 않는다.
  const allWidth = chipWidths.reduce((sum, w) => sum + w, 0) + gap * (total - 1);
  if (allWidth <= containerWidth) return total;

  // 앞에서부터 한 개씩 늘리며, 「+n개」 자리(gap + moreWidth)까지 포함해 들어가는 최대 개수를 찾는다.
  let used = 0;
  let count = 0;
  for (let i = 0; i < total; i += 1) {
    const next = used + (i > 0 ? gap : 0) + chipWidths[i];
    if (next + gap + moreWidth > containerWidth) break;
    used = next;
    count = i + 1;
  }
  return Math.max(1, count);
}
