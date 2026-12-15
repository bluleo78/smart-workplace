// 이슈 예상·쓴 시간 계산 도우미(WP-2306) — 시간은 모두 정수 분으로 다루고, 입력 해석·표시·진행률 규칙을 한 곳에 둔다.
import { parseDuration } from '@smart-workplace/mcp-tools-shared/duration';

// 입력 해석·상한은 MCP 와 같은 규칙이라 공유 패키지 것을 그대로 내보낸다(서버 검증과 같은 값).
export {
  MAX_ESTIMATE_MINUTES,
  MAX_WORKLOG_MINUTES,
  MAX_WORKLOG_NOTE_LENGTH,
  parseDuration,
} from '@smart-workplace/mcp-tools-shared/duration';

/** 남은 시간 칸 해석 — parseDuration 과 같은 꼴이되 0('0'·'0m'·'0:00')도 받는다(일이 끝나 남은 시간이 0 인 경우). 빈 칸은 호출부가 따로 다룬다. */
export function parseRemainingDuration(input: string): number | null {
  return parseDuration(input, { allowZero: true });
}

/** 시간·분을 단위 문구로 붙인다 — 0시간이면 분만, 0분이면 시간만. */
function joinHm(m: number, hUnit: string, mUnit: string, sep: string): string {
  const h = Math.floor(m / 60);
  const min = m % 60;
  if (h === 0) return `${min}${mUnit}`;
  return min === 0 ? `${h}${hUnit}` : `${h}${hUnit}${sep}${min}${mUnit}`;
}

/** 분 → '5시간 30분'. 0시간이면 '30분', 0분이면 '5시간', 둘 다 0이면 '0분'. */
export function formatMinutes(m: number): string {
  return joinHm(m, '시간', '분', ' ');
}

/** 분 → 칩용 짧은 꼴 '5h 30m' ('8h'·'30m'). */
export function formatMinutesShort(m: number): string {
  return joinHm(m, 'h', 'm', ' ');
}

/** 예상 값을 화면 규칙으로 고른다 — 0 이하는 예상 없음(null)과 같다(WP-2835: 요약·예상 칸·하위 포함 줄·모바일 칩이 같은 규칙을 쓴다). */
export function effectiveEstimate(estimateMinutes: number | null | undefined): number | null {
  return estimateMinutes != null && estimateMinutes > 0 ? estimateMinutes : null;
}

/**
 * 시간 칸 요약(WP-2835) — 예상이 있으면 「<쓴> / <예상> 예상」(쓴 값이 없으면 0m), 예상이 없고 쓴 값이 있으면 쓴 값만,
 * 둘 다 없으면 null(호출 쪽이 흐린 「없음」을 그린다). 짧은 꼴(5h 30m)이라 좁은 속성 레일 칸에 한 줄로 들어간다.
 */
export function timeSummaryText(spentMinutes: number, estimateMinutes: number | null): string | null {
  // 예상 0 은 예상 없음과 같다(막대·남은 시간 규칙과 맞춤). 쓴 값 0 도 같은 짧은 꼴(0m)로 — 단위가 섞이지 않게.
  const estimate = effectiveEstimate(estimateMinutes);
  if (estimate != null) {
    return `${formatMinutesShort(spentMinutes)} / ${formatMinutesShort(estimate)} 예상`;
  }
  return spentMinutes > 0 ? formatMinutesShort(spentMinutes) : null;
}

/**
 * 넘침이 숨지 않는 비율(%) = part ÷ whole — 넘치지 않으면 내림, 넘치면 올림, 상한 없음(125 가능). 반올림하면 996/1000·1004/1000 이
 * 모두 100% 가 되어 문구로만 알리는 넘침이 경계에서 숨는다. 정수 나눗셈이라 부동소수 오차(29% → 28.999…)도 없다. whole 이 0 이하면 null.
 * 사이클 담은 양(capacitySummary)·내 작업 개요 「추정 대비 실제」·이슈 상세 시간 절이 쓴다.
 */
export function overflowAwarePercent(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  const scaled = part * 100;
  return part > whole ? Math.ceil(scaled / whole) : Math.floor(scaled / whole);
}
