/**
 * 공통 포매터 유틸리티
 * 여러 페이지에서 중복 정의되던 함수들을 통합.
 *
 * 날짜/시간 표시는 반드시 이 파일의 포매터를 거친다 — 화면에서 `toLocale*String` 직접 호출은
 * ESLint(no-restricted-syntax)로 금지(#632). 용도별 선택 기준은 docs/CODING_CONVENTION.md
 * "날짜/시간 표시 포맷" 표 참조. 이 파일만 규칙 예외.
 */
import { format, isSameDay, isValid, parse } from 'date-fns';

/** 타임존 정보가 이미 붙어 있는지 판별 — 'Z' 또는 ±HH:MM / ±HHMM 오프셋(#617). */
const TZ_SUFFIX_RE = /Z$|[+-]\d{2}:?\d{2}$/;

/** 서버(UTC)에서 받은 LocalDateTime 문자열에 'Z'를 붙여 UTC로 파싱.
 *  null/undefined/빈 문자열 입력 시 Invalid Date(new Date(NaN))를 반환해 호출부가 NaN 가드로 처리.
 *
 *  #617 회귀 레퍼런스: 오프셋 판별이 콜론 없는 형식(+0900)만 인식해 OffsetDateTime 직렬화(+09:00)에
 *  'Z'를 중복 append → Invalid Date → 화면에 '-' 표시. 콜론 포함/미포함 모두 인식해야 한다.
 */
export function parseUtcDate(dateStr: string | null | undefined): Date {
  // null/undefined/빈 문자열은 Invalid Date 반환 — 호출부에서 Number.isNaN(d.getTime())으로 처리
  if (!dateStr) return new Date(NaN);
  // 이미 타임존 정보가 있으면 그대로, 없으면 UTC로 간주
  if (TZ_SUFFIX_RE.test(dateStr)) return new Date(dateStr);
  return new Date(dateStr + 'Z');
}

/**
 * ko-KR 로케일 표기 공통 경로 — 파싱 후 무효 입력(null/undefined 포함)이면 '-', 아니면 render 결과(#828).
 * 로케일 표기 포매터들이 같은 가드를 반복하지 않도록 모은다.
 */
function formatLocaleOrDash(dateStr: string | null | undefined, render: (d: Date) => string): string {
  const d = parseUtcDate(dateStr);
  return Number.isNaN(d.getTime()) ? '-' : render(d);
}

/**
 * 로케일 날짜 — "2026. 7. 15." (브라우저 로컬 타임존). 신규 목록/테이블은 `formatDateOnly`(YYYY-MM-DD)를 우선 사용.
 * 기존 화면(UserDetailPage·토큰 설정/발급·드라이브 휴지통 삭제 예정일)의 표기 유지용(#828). null/undefined/무효 입력 → '-'.
 */
export function formatDateShort(dateStr: string | null | undefined): string {
  return formatLocaleOrDash(dateStr, (d) => d.toLocaleDateString('ko-KR'));
}

/**
 * 한국어 로케일 전체 일시 — "2026. 7. 15. 오후 2:30:00" (브라우저 로컬 타임존).
 * `toLocaleString('ko-KR')` 표기를 쓰던 기존 화면(토큰 설정·에이전트 관리·드라이브 버전 이력)의
 * 표기를 유지하기 위한 포매터(#828). 신규 코드는 `formatDateTime`(YYYY-MM-DD HH:mm:ss)을 우선 사용.
 * null/undefined/무효 입력 → '-'.
 */
export function formatDateTimeLocale(dateStr: string | null | undefined): string {
  // 오전/오후를 ICU 에 맡기지 않고 같은 표기로 직접 조립한다(WP-1029 — ICU 78 은 ko-KR 에도 「PM」).
  return formatLocaleOrDash(dateStr, (d) => `${localDotDate(d)} ${koClockLabel(d.getHours(), d.getMinutes(), { sec: d.getSeconds() })}`);
}

/**
 * 월·일 2자리 — "07. 15." (브라우저 로컬 타임존). 메일 목록처럼 폭이 일정해야 하는 좁은 컬럼용(#828).
 * null/undefined/무효 입력 → '-'.
 */
export function formatDateMonthDayPadded(dateStr: string | null | undefined): string {
  return formatLocaleOrDash(dateStr, (d) => d.toLocaleDateString('ko-KR', { month: '2-digit', day: '2-digit' }));
}

/** 월·일만("8월 12일") — 좁은 칩/배지용. 무효 입력이면 빈 문자열(호출부가 세그먼트 생략). */
export function formatDateMonthDay(dateStr: string | null | undefined): string {
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric' }).format(d);
}

/**
 * 날짜 전용 `YYYY-MM-DD` → 월·일("10월 24일"), KST 오늘과 연도가 다르면 연도까지("2027년 1월 5일"). AI 메모리 기한처럼 시간대가 없는 날짜용 —
 * Date 로 파싱하지 않는다(브라우저 시간대에 따라 하루 밀리는 일이 없게). 무효 입력이면 ''(세그먼트 생략).
 */
export function formatDateOnlyMonthDay(dateStr: string | null | undefined, now: Date = new Date()): string {
  const m = dateStr?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return y === Number(kstDateKey(now).slice(0, 4)) ? `${mo}월 ${d}일` : `${y}년 ${mo}월 ${d}일`;
}

/**
 * 끝 날짜(YYYY-MM-DD) → 「~12-31」, KST 올해가 아니면 「~2027-01-16」(WP-3167 필독·상단 고정). 시간대 변환 없이 글자를 자른다.
 * 무효 입력이면 ''(세그먼트 생략).
 */
export function formatUntilDate(dateKey: string | null | undefined, now: Date = new Date()): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '';
  return `~${dateKey.slice(0, 4) === kstDateKey(now).slice(0, 4) ? dateKey.slice(5) : dateKey}`;
}

/**
 * 월·일 날짜 범위("8월 12일 ~ 8월 20일") — 모바일 사이클 행·타임라인 아젠다 행이 공유한다.
 * 올해(KST)가 아닌 날짜는 연도까지 붙인다(「12월 1일 ~ 2027년 1월 5일」, WP-678) — 월·일만이면 해를 넘는 기간이 같은 해 일정처럼 읽혔다.
 * 마일스톤 목록(formatDateOnlyMonthDay, WP-616)과 같은 규칙.
 * 둘 다 없으면 empty. 화면마다 문구가 달라 옵션으로 고정한다:
 * - collapseSameDay: 시작=마감이면 한 날짜만(아젠다).
 * - openEnded: 한쪽만 있을 때 「8월 12일 ~」/「~ 8월 20일」 열린 범위(사이클). 끄면 그 날짜만(아젠다).
 * - now: 「올해」 기준 시각(테스트용, 기본 지금).
 */
export function formatDateRangeMonthDay(
  start: string | null | undefined,
  end: string | null | undefined,
  empty: string,
  {
    collapseSameDay = false,
    openEnded = false,
    now = new Date(),
  }: { collapseSameDay?: boolean; openEnded?: boolean; now?: Date } = {},
): string {
  // 날짜 전용 값(YYYY-MM-DD)은 시간대 변환 없이 연도까지 판정하고, 그 밖의 형식은 예전처럼 월·일만.
  const one = (d: string | null | undefined) => (d ? formatDateOnlyMonthDay(d, now) || formatDateMonthDay(d) : '');
  const s = one(start);
  const e = one(end);
  if (s && e) return collapseSameDay && s === e ? s : `${s} ~ ${e}`;
  if (openEnded) return s ? `${s} ~` : e ? `~ ${e}` : empty;
  return s || e || empty;
}

/**
 * 좁은 화면용 짧은 기간(WP-2511) — "MM-DD ~ MM-DD". 한쪽만 있으면 "MM-DD ~"/"~ MM-DD", 둘 다 없으면 「—」.
 * 연도를 떼 한 줄에 들어가게 한다(날짜 전용 값 YYYY-MM-DD 의 월·일을 그대로 자른다 — 시간대 변환 없음).
 */
export function formatDateRangeShort(start: string | null, end: string | null): string {
  const md = (d: string | null) => (d ? d.slice(5, 10) : '');
  const s = md(start);
  const e = md(end);
  if (s && e) return `${s} ~ ${e}`;
  if (s) return `${s} ~`;
  if (e) return `~ ${e}`;
  return EMPTY_GLYPH;
}

/**
 * 날짜만 표시 — `YYYY-MM-DD` zero-pad (이슈 #105).
 * `formatDateShort`는 로케일 의존이라 페이지 간 표시가 들쭉날쭉하여 별도 zero-pad 헬퍼 도입.
 */
export function formatDateOnly(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * 숫자 날짜 — 올해면 `MM-DD`, 아니면 `YYYY-MM-DD`(올해 판정·표시 모두 브라우저 로컬 타임존). 게시판 카드처럼 좁은 메타 줄에 쓴다.
 * 옛 글을 옮겨 온 경우 연도가 없으면 올해 글로 읽힌다(WP-3446). null/undefined/무효 입력 → ''.
 */
export function formatNumericDateOmitThisYear(dateStr: string | null | undefined, now: Date = new Date()): string {
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  const full = formatDateOnly(dateStr);
  return d.getFullYear() === now.getFullYear() ? full.slice(5) : full;
}

/**
 * UTC 날짜 문자열이 지금보다 지났는지(만료 판정) — 렌더 중 `Date.now()` 직접 호출은
 * `react-hooks/purity`(React Compiler) 오류라 날짜 비교는 이 보조 함수로만 한다(WP-2174).
 * null/undefined·파싱 실패는 지나지 않은 것으로 본다 — 호출부가 「예정」 문구를 그대로 두게.
 */
export function isUtcDatePast(dateStr: string | null | undefined): boolean {
  if (!dateStr) return false;
  const t = parseUtcDate(dateStr).getTime();
  return !Number.isNaN(t) && t < Date.now();
}

/** 목록의 빈 값 기호(U+2014) — 마감·날짜 등 값이 없는 칸은 이 하나로 통일한다(WP-919). */
export const EMPTY_GLYPH = '—';

/**
 * 목록 마감 칸 표기(WP-919) — 이슈 목록·개인 목록·AI 위임 작업이 같은 규칙을 쓴다.
 * ex) 올해 "2026-10-25" → "10월 25일", 다른 해 "2027-01-05" → "2027. 1. 5", 없음·무효 → "—"
 * 입력은 날짜 전용 `YYYY-MM-DD` 라 Date 로 UTC 파싱하지 않는다(시간대에 따라 하루 밀리지 않게).
 * 올해 판정은 브라우저 로컬 `now.getFullYear()` — 마감 지남(`isOverdue`)과 같은 기준을 쓰려고.
 */
export function formatListDueDate(dateStr: string | null | undefined, now: Date = new Date()): string {
  const m = dateStr?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return EMPTY_GLYPH;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // 13월·2월 30일처럼 달력에 없는 날은 Date 가 다음 달로 넘겨 버리므로 되읽어 걸러낸다.
  const local = new Date(y, mo - 1, d);
  if (local.getMonth() !== mo - 1 || local.getDate() !== d) return EMPTY_GLYPH;
  return y === now.getFullYear() ? `${mo}월 ${d}일` : `${y}. ${mo}. ${d}`;
}

/** 두 자리 zero-pad. */
export function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

/**
 * 절대시간 포맷 — `YYYY-MM-DD HH:mm:ss` (브라우저 로컬 = 기기 시간).
 * 시각 값은 기기 시간으로 보인다는 WP-2574 원칙 — 같은 실행의 시각이 화면마다 다른 시간대로 갈리지 않게 한다(WP-2692).
 * 페이지 간 일관성 확보를 위한 공통 포맷터 (이슈 #105).
 * - 모든 자릿수 zero-pad
 * - 로컬 타임존 기준 (기기 시간)
 * - null/undefined → '-'
 */
export function formatDateTime(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  const yyyy = d.getFullYear();
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mi = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

/**
 * 절대시간 포맷(분 단위) — `YYYY-MM-DD HH:mm` (브라우저 로컬 타임존).
 * 목록 화면의 hover 툴팁에 적합 (초 단위 정밀도 불필요). KST 고정이 필요하면 kstParts 로 직접 조립한다.
 */
export function formatDateTimeMinute(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  const full = formatDateTime(dateStr);
  if (full === '-') return '-';
  return full.slice(0, 16);
}

/**
 * 월/일 + 24시간 시각 — `10/8 14:20` (브라우저 로컬 타임존, WP-301).
 * 월·일은 zero-pad 하지 않고 시·분만 zero-pad 한다 — 노트 AI 요약 카드의 "요약 시각"처럼 연도가 불필요한 짧은 보조 표기용.
 * parseUtcDate 로 서버 문자열을 파싱한다. null/undefined/무효 입력 → '-'.
 */
export function formatMonthDayClock(dateStr: string | null | undefined): string {
  // 무효 입력 가드는 로케일 포매터들과 같은 공통 경로를 쓴다(null/undefined/무효 → '-').
  return formatLocaleOrDash(dateStr, (d) => `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
}

/**
 * 상대시간 포맷 — `방금 전`, `5분 전`, `3시간 전`, `2일 전`, `3개월 전`.
 * 페이지 간 일관성 확보를 위한 공통 포맷터 (이슈 #105).
 * UTC 파싱(parseUtcDate)을 사용하여 서버 LocalDateTime 문자열을 정확히 처리.
 * (같은 출력의 `timeAgo`·`formatElapsedTime` 은 미사용 중복이라 #632 에서 제거.)
 */
export function formatRelativeTime(dateStr: string | null | undefined, now?: Date): string {
  if (!dateStr) return '-';
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  // now — 화면이 자기 시계(주기적으로 갱신되는 지금)로 맞출 때 넘긴다. 없으면 지금.
  const diff = (now?.getTime() ?? Date.now()) - d.getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return '방금 전';
  if (mins < 60) return `${mins}분 전`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}시간 전`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}일 전`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}개월 전`;
  const years = Math.floor(months / 12);
  return `${years}년 전`;
}

/**
 * IPv4/IPv6 주소를 사용자 친화적 형태로 변환 (이슈 #106).
 * - IPv6 loopback `0:0:0:0:0:0:0:1` 또는 `::1` → `localhost`
 * - IPv4 loopback `127.0.0.1` → `localhost`
 * - 그 외는 원본 유지
 * - null/undefined/빈문자열 → '-'
 */
export function formatIpAddress(ip: string | null | undefined): string {
  if (!ip) return '-';
  const trimmed = ip.trim();
  if (trimmed === '') return '-';
  // IPv6 loopback (raw 형태와 압축 형태 모두 처리)
  if (trimmed === '0:0:0:0:0:0:0:1' || trimmed === '::1') return 'localhost';
  if (trimmed === '127.0.0.1') return 'localhost';
  return trimmed;
}

/**
 * 데이터셋 타입 enum → 한글 라벨 (이슈 #107).
 * 사용자 화면에서는 영문 enum이 노출되지 않도록 매핑.
 */
export function getDatasetTypeLabel(type: string): string {
  switch (type) {
    case 'SOURCE':
      return '원본';
    case 'DERIVED':
      return '파생';
    case 'TEMP':
      return '임시';
    default:
      return type;
  }
}

const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

export function isNullValue(value: unknown): boolean {
  return value === null || value === undefined;
}

export function getRawCellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

export function formatCellValue(value: unknown, dataType?: string): string {
  if (value === null || value === undefined) return 'NULL';

  if (dataType === 'BOOLEAN' || typeof value === 'boolean') {
    const boolVal = typeof value === 'boolean' ? value : value === 'true';
    // 이모지(✓/✗) 대신 텍스트 — formatCellValue 는 string 반환 계약이라 아이콘 사용 불가.
    return boolVal ? '예' : '아니오';
  }

  const str = String(value);

  if (dataType === 'DATE') {
    return new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' }).format(new Date(str));
  }

  if (dataType === 'TIMESTAMP' || ISO_DATETIME_RE.test(str)) {
    // "2026. 7. 5. 오후 2:30" — 오전/오후는 ICU 에 맡기지 않는다(WP-1029).
    const d = new Date(str);
    return `${localDotDate(d)} ${koClockLabel(d.getHours(), d.getMinutes())}`;
  }

  if (str.length > 200) {
    return str.slice(0, 200) + '…';
  }

  return str;
}

// en-CA 로케일은 YYYY-MM-DD 형식을 안정적으로 반환 — 매 호출 새로 만들지 않게 모듈 수준에 하나 둔다.
const KST_DATE_KEY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });

/** Date → KST 기준 날짜 키(YYYY-MM-DD). 날짜 비교·만료 판정용(표시용 아님). */
export function kstDateKey(d: Date): string {
  return KST_DATE_KEY.format(d);
}

/**
 * 날짜만 표시하되 KST(서버 알림 문구와 같은 기준)로 고정 — `formatDateOnly` 는 브라우저 로컬 타임존이라
 * 비-KST 화면에서 서버가 KST 로 적어 준 만료 날짜와 하루가 어긋난다(WP-2175 리뷰 후속 ④).
 */
export function formatDateOnlyKst(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  return kstDateKey(d);
}

/**
 * 날짜 키(YYYY-MM-DD) → 그 날짜의 로컬 자정 Date — 달력 선택값·날짜 더하기용 날짜 전용 값(시간대 변환 없음).
 * kstDateKey 와 달리 시각을 KST 로 옮기지 않는다 — 키가 이미 날짜 자체다.
 */
export function parseDateKey(key: string): Date {
  return parse(key, 'yyyy-MM-dd', new Date());
}

/**
 * 날짜 키(YYYY-MM-DD) → 로컬 자정 Date, 해석할 수 없으면 undefined(WP-725). API·MCP 로 들어간 +10000-01-01·음수 연도·없는 날짜가
 * Invalid Date 로 date-fns format() 에 넘어가면 RangeError 로 화면 전체가 깨졌다 — 날짜 선택기는 이 값으로 「잘못된 날짜」를 보여 준다.
 */
export function parseValidDateKey(key: string | null | undefined): Date | undefined {
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return undefined;
  const d = parse(key, 'yyyy-MM-dd', new Date());
  return isValid(d) ? d : undefined;
}

/** Date(로컬 날짜) → 날짜 키(YYYY-MM-DD) — parseDateKey 의 반대. 달력이 고른 로컬 날짜를 그대로 키로 만든다. */
export function formatDateKey(d: Date): string {
  return format(d, 'yyyy-MM-dd');
}

/**
 * 기기(브라우저 로컬) 기준 날짜 키(YYYY-MM-DD)를 반환한다 (WP-2709).
 * 채팅 날짜 구분선 삽입 시 인접 메시지의 날짜 비교에 사용된다(이슈 #338) — 구분선 라벨·메시지 시각과 한 기준이어야 한다(WP-833).
 * WP-833 이 요구한 것은 한 기준으로 통일이었고, 그 기준을 기기(WP-2574)로 옮겨도 통일은 지켜진다.
 * 날짜로 읽지 못하면 빈 문자열 — Invalid Date 를 format 에 넘기면 RangeError 로 채팅 화면 전체가 깨졌다(WP-2046).
 */
export function getDateKey(dateStr: string): string {
  const d = parseUtcDate(dateStr);
  return Number.isNaN(d.getTime()) ? '' : formatDateKey(d);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

/** 저장 공간 표기 단위 — 바이트에서 1024 배씩 올라간다. TB 까지 두어 1 TB 이상이 「1024 GB」로 보이지 않게 한다. */
const STORAGE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * 저장 공간 표기(WP-3129) — 드라이브 사이드바 합계·내역·업로드 상한처럼 「숫자 + 공백 + 단위」로 맞춰 보여야 하는 자리용.
 * 소수 첫째 자리로 반올림하되 정수면 소수점을 떼고(10 GB), 소수가 있으면 그대로 둔다(1.5 GB).
 * 반올림한 뒤 단위를 고르므로 경계 바로 아래 값(1023.96 MB)도 「1024 MB」가 아니라 「1 GB」로 보인다.
 * formatFileSize 는 바꾸지 않는다 — 다른 화면이 그 표기(「15.0 MB」)를 계속 쓴다.
 * NaN·Infinity·음수(빠진 내역 칸 등)는 「NaN B」가 되지 않게 EMPTY_GLYPH — 같은 파일의 수치 포매터와 같은 규칙.
 */
export function formatStorageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return EMPTY_GLYPH;
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes;
  let unit = 0;
  // 반올림한 값으로 단위를 고른다 — 1023.96 MB 가 「1024 MB」가 아니라 「1 GB」가 되게.
  while (unit < STORAGE_UNITS.length - 1 && Number(value.toFixed(1)) >= 1024) {
    value /= 1024;
    unit++;
  }
  // Number() 로 되돌리면 "10.0" 은 10 이 되어 소수점이 저절로 빠진다.
  return `${Number(value.toFixed(1))} ${STORAGE_UNITS[unit]}`;
}

export type BadgeVariant =
  | 'default'
  | 'secondary'
  | 'destructive'
  | 'outline'
  | 'success'
  | 'warning'
  | 'info';

/** StatusBadge type 토큰 (components/ui/status-badge와 동일 정의 — 순환 import 회피용 별칭). */
export type StatusBadgeType =
  | 'active'
  | 'inactive'
  | 'success'
  | 'error'
  | 'warning'
  | 'info'
  | 'pending'
  | 'unknown';

/**
 * 실행 상태(JobExecution / Pipeline / Import) → StatusBadge type 매핑.
 * 의미↔색 통일 (이슈 #68): 완료=success, 실패=error, 실행중=info, 취소/건너뜀=inactive, 대기=pending.
 */
export function getExecutionStatusType(status: string): StatusBadgeType {
  switch (status) {
    case 'COMPLETED':
      return 'success';
    case 'FAILED':
      return 'error';
    case 'RUNNING':
    case 'PROCESSING':
      return 'info';
    case 'PENDING':
      return 'pending';
    case 'CANCELLED':
    case 'SKIPPED':
      return 'inactive';
    default:
      return 'unknown';
  }
}

/**
 * 실행 상태(JobExecution / Pipeline / Import) → Badge variant 매핑.
 *
 * 의미 ↔ 색 매핑은 앱 전체에서 통일되어야 한다 (이슈 #68):
 * - 완료/성공 → success(녹색)
 * - 실패/오류 → destructive(빨강)
 * - 실행중/처리중 → info(파랑)
 * - 취소/건너뜀 → secondary(회색)
 * - 대기/그 외 → outline
 *
 * 신규 코드는 가능하면 `<StatusBadge type="..." />` (components/ui/status-badge)를 사용한다.
 * 이 함수는 기존 호출부 backward compat용으로 유지한다.
 */
export function getStatusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case 'COMPLETED':
      return 'success';
    case 'FAILED':
      return 'destructive';
    case 'RUNNING':
    case 'PROCESSING':
      return 'info';
    case 'CANCELLED':
    case 'SKIPPED':
      return 'secondary';
    default:
      return 'outline';
  }
}

export function getStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    COMPLETED: '완료',
    FAILED: '실패',
    RUNNING: '실행중',
    PROCESSING: '처리중',
    PENDING: '대기',
    CANCELLED: '취소됨',
    SKIPPED: '건너뜀',
  };
  return labels[status] || status;
}

/**
 * 두 시점 사이의 경과 시간을 사람이 읽기 쉬운 형태로 반환한다.
 * completedAt이 null이면 "-"를 반환한다.
 * 예: "45초", "2분 30초", "1시간 5분"
 */
export function formatDuration(startedAt: string, completedAt: string | null): string {
  if (!completedAt) return '-';
  const diffMs = new Date(completedAt).getTime() - new Date(startedAt).getTime();
  if (diffMs < 0) return '-';
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  const remainSec = seconds % 60;
  if (minutes < 60) return remainSec > 0 ? `${minutes}분 ${remainSec}초` : `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  const remainMin = minutes % 60;
  return remainMin > 0 ? `${hours}시간 ${remainMin}분` : `${hours}시간`;
}

/**
 * 메시지 거품용 시각 — `오전/오후 H:mm` (기기 시간, WP-2709 — 원칙 WP-2574). 채팅 타임스탬프에 사용.
 * parseUtcDate 로 서버 LocalDateTime(UTC) 을 정확히 파싱하고, 시각 부품은 기기(브라우저 로컬) 타임존으로 뽑는다.
 * 오전/오후도 ICU 에 맡기지 않고 직접 붙인다 —
 * Node 24(ICU 78)는 ko-KR 오전/오후를 「AM/PM」으로 낸다(WP-1029).
 */
export function formatClockTime(dateStr: string | null | undefined): string {
  if (!dateStr) return '-';
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  const t = localParts(d);
  return koClockLabel(t.h, t.min);
}

/**
 * 컴팩트 시각(24시간 `HH:mm`) — 기기(브라우저 로컬) 타임존 기준. 채팅 메시지 거터 hover 시각과 AI 「다음 확인」 시각이 같은 기준이다(WP-2709 — 원칙 WP-2574).
 * 캘린더 화면은 날짜 판정·배치를 모두 로컬 타임존으로 하므로 시각만 Asia/Seoul 로 고정하면
 * 비-KST 사용자에게 날짜/시각이 어긋난다(#828) — 홈 캘린더/일정 위젯처럼 로컬 날짜와 함께 쓰는 곳에 사용.
 * null/undefined/무효 입력 → '-'.
 */
export function formatLocalClockTime24(dateStr: string | null | undefined): string {
  // ICU(hour12:false)는 엔진에 따라 자정을 「24:05」로 내므로(WP-1029 류) clock24 로 직접 조립한다.
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  return clock24(d);
}

/**
 * 로컬 시각을 「오늘이면 HH:mm, 다른 날이면 M월 d일 HH:mm」로(WP-2108 한도 대기 풀림 시각 등). now 는 「오늘」을 고정하려는 테스트용.
 * null/undefined/무효 입력 → '-'.
 */
export function formatTodayOrMonthDayClock(dateStr: string | null | undefined, now: Date = new Date()): string {
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  return isSameDay(d, now) ? clock24(d) : `${d.getMonth() + 1}월 ${d.getDate()}일 ${clock24(d)}`;
}

/**
 * 로컬 시각에 날짜를 함께 — 오늘이면 `HH:mm`, 내일이면 `내일 HH:mm`, 같은 해의 다른 날이면 `M/d(요일) HH:mm`,
 * 다른 해면 `yyyy/M/d(요일) HH:mm`(WP-2797). AI 상태 「다음 확인」처럼 시각만으로는 다른 날 예정이 오늘처럼 읽히는 표기용.
 * 날짜 경계는 기기(브라우저 로컬) 기준(WP-2709), 내일 판정은 로컬 자정 산술(DST 안전), 시각은 24시간제 zero-pad.
 * null/undefined/무효 입력 → '-'.
 */
export function formatLocalDayClock24(dateStr: string | null | undefined, now: Date = new Date()): string {
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  const t = localParts(d);
  const n = localParts(now);
  if (sameDay(t, n)) return clock24(d);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (sameDay(t, localParts(tomorrow))) return `내일 ${clock24(d)}`;
  const year = t.y === n.y ? '' : `${t.y}/`;
  return `${year}${t.m}/${t.d}(${WEEKDAY_KO[d.getDay()]}) ${clock24(d)}`;
}

/**
 * 로컬 시각을 24시간 「HH:mm」로 — 시·분을 항상 2자리로 직접 조립한다(ICU 로케일 비의존).
 * 캘린더 전체가 24시간 표기로 통일돼 있어(WP-1909) 상세·초대·노트 문구가 모두 같은 모양을 쓴다.
 */
export function clock24(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 로컬 시각을 12시간제 「오전/오후 hh:mm」로(시 zero-pad) 직접 조립한다(ICU 비의존) — 메일 상세 머리용. */
export function clock12Padded(d: Date): string {
  return koClockLabel(d.getHours(), d.getMinutes(), { padHour: true });
}

/** 시간 눈금 라벨 — 0~23 → 「00:00」…「23:00」(타임그리드 세로축, WP-1909). */
export function formatHourLabel24(hour: number): string {
  return `${pad2(hour)}:00`;
}

/**
 * 끝이 시작보다 뒤이면서 정확히 로컬 0시(초·밀리초까지 0)인가(= 「24:00」으로 써야 하는 끝). 길이 0 구간은 false.
 * 초를 보지 않으면 끝이 00:00:30 인 가져온 일정을 목록은 전날 끝(24:00)으로, 주 격자(정확한 시각 비교)는 다음 날 조각으로 보여
 * 두 화면이 어긋났다(WP-1909 리뷰 후속) — 24:00 판정은 모두 이 함수 하나를 쓴다.
 */
export function isNextMidnightEnd(start: Date, end: Date): boolean {
  return (
    end > start &&
    end.getHours() === 0 &&
    end.getMinutes() === 0 &&
    end.getSeconds() === 0 &&
    end.getMilliseconds() === 0
  );
}

/** 끝 시각 문구 — 다음 날 0시에 끝나면 「24:00」, 아니면 clock24(end). */
export function endClock24(start: Date, end: Date): string {
  return isNextMidnightEnd(start, end) ? '24:00' : clock24(end);
}

/**
 * 같은 날 시간 구간 → 「HH:mm – HH:mm」(로컬). 끝이 시작보다 뒤이면서 정확히 로컬 0시이면(= 다음 날 0시에 끝남)
 * 끝을 「24:00」으로 쓴다 — 「22:00 – 00:00」은 시작보다 앞서 보이기 때문. 길이 0 구간은 「00:00 – 00:00」 그대로.
 * 상세 문구(eventTimeLines)와 타임그리드 미리보기·끌기 라벨이 이 규칙 하나를 공유한다.
 */
export function formatLocalClockRange24(start: Date, end: Date): string {
  return `${clock24(start)} – ${endClock24(start, end)}`;
}

/**
 * 옮기기 미리보기의 시각 범위 — 하루 안(자정 종료 포함)이면 {@link formatLocalClockRange24}, 여러 날에 걸치면 양 끝에
 * 「M/d」 날짜를 붙인다(「10/21 22:00 – 10/23 00:00」). 시각만 쓰면 이틀짜리 일정이 「22:00 – 24:00」처럼 그날 두 시간짜리로
 * 읽혔다(WP-1909 리뷰 후속). 여러 날의 끝은 24:00 이 아니라 그 날짜의 00:00 — 24:00 규칙은 같은 날일 때만 쓴다.
 */
export function formatLocalMoveRange24(start: Date, end: Date): string {
  const sameDay = isSameDay(start, end) || (isNextMidnightEnd(start, end) && isSameDay(start, new Date(end.getTime() - 1)));
  if (sameDay) return formatLocalClockRange24(start, end);
  // 해가 바뀌는 범위는 양 끝에 연도를 붙인다 — 조각 라벨(formatLocalMonthDaySlash)과 같은 slashDate 규칙.
  return `${slashDate(start, end)} ${clock24(start)} – ${slashDate(end, start)} ${clock24(end)}`;
}

/** 날짜·요일 + 시각 조립 공통부 — 파싱·무효 가드는 한 곳에서, 시각 부분만 clockPart 로 바꾼다. */
function monthDayWeekdayWith(dateStr: string | null | undefined, now: Date, clockPart: (d: Date) => string): string {
  const d = parseUtcDate(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  return `${formatLocalDateWithWeekday(d, now)} ${clockPart(d)}`;
}

/**
 * 시각 값(ISO) → 「10월 23일 (금) 14:05」 — formatMonthDayWeekdayClock 의 24시간제 짝(WP-1909).
 * 올해면 연도 생략, 로컬 타임존. 무효 입력이면 ''.
 */
export function formatMonthDayWeekdayClock24(dateStr: string | null | undefined, now: Date = new Date()): string {
  return monthDayWeekdayWith(dateStr, now, clock24);
}

/**
 * 시각 2자리 12시간제 — "오후 02:30" (브라우저 로컬 타임존, #828).
 * 시(時)가 zero-pad 되어 폭이 일정 — 메일 목록(오늘 수신)용.
 * `formatClockTime`("오후 2:30")과 다른 점은 zero-pad뿐이다 — 둘 다 기기(브라우저 로컬) 시간이라(WP-2709) 타임존 차이는 없다. null/undefined/무효 입력 → '-'.
 * 오전/오후는 ICU 에 맡기지 않고 직접 붙인다(WP-1029 — ICU 78 은 ko-KR 에도 「AM/PM」).
 */
export function formatClockTimePadded(dateStr: string | null | undefined): string {
  // 조립은 공통 부품 clock12Padded 가 — 목록·상세가 같은 글자를 만든다(WP-2848).
  return formatLocaleOrDash(dateStr, clock12Padded);
}

/**
 * 숫자 천단위 구분 — 9007199254740991 → "9,007,199,254,740,991" (#828).
 * 표시 전용(입력 파싱에는 사용하지 않는다). 날짜가 아니지만 `toLocaleString` 직접 호출이
 * 린트 규칙(구문 기반)에 걸리므로 이 파일에 둔다.
 */
export function formatNumber(n: number): string {
  return n.toLocaleString('ko-KR');
}

/** 소수 1자리로 반올림하되 끝의 `.0` 은 생략한다 — 12.0 → "12", 12.34 → "12.3". 지표 표기 공통 규칙. */
function trimFixed(v: number, digits = 1): string {
  const s = v.toFixed(digits);
  return digits > 0 ? s.replace(/\.?0+$/, '') : s;
}

/**
 * 큰 수 축약 — 1234 → "1.2K", 3100000 → "3.1M", 1500000000 → "1.5B".
 * 차트 축·지표 카드의 좁은 자리용. 반올림 뒤 단위가 넘치면 다음 단위로 올린다(999950 → "1M", "1000K" 방지).
 * NaN·Infinity·음수는 의미 있는 건수가 아니므로 EMPTY_GLYPH.
 */
export function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n) || n < 0) return EMPTY_GLYPH;
  const units = ['', 'K', 'M', 'B'];
  let v = n;
  let i = 0;
  while (i < units.length - 1 && Math.round(v * 10) / 10 >= 1000) {
    v /= 1000;
    i++;
  }
  return trimFixed(v) + units[i];
}

/**
 * 비율 → 퍼센트 문자열. 입력은 0~1 의 **비율**(0.123 → "12.3%")이지 이미 곱한 퍼센트 값이 아니다.
 * 기본 소수 1자리, `.0` 생략. NaN·Infinity·음수는 EMPTY_GLYPH.
 */
export function formatPercent(ratio: number, digits = 1): string {
  if (!Number.isFinite(ratio) || ratio < 0) return EMPTY_GLYPH;
  return `${trimFixed(ratio * 100, digits)}%`;
}

/**
 * 두 비율의 차이를 퍼센트포인트로 — (0.05, 0.034) → "+1.6%p". 증감 방향을 부호로 보이려고 양수에 `+` 를 붙인다.
 * 입력은 0~1 비율. 소수 1자리 반올림 결과가 0 이면 부호 없이 "0%p". 유효하지 않은 입력은 EMPTY_GLYPH.
 */
export function formatPercentPointDiff(currentRatio: number, previousRatio: number): string {
  if (!Number.isFinite(currentRatio) || !Number.isFinite(previousRatio)) return EMPTY_GLYPH;
  const rounded = Math.round((currentRatio - previousRatio) * 1000) / 10;
  if (rounded === 0) return '0%p';
  return `${rounded > 0 ? '+' : ''}${trimFixed(rounded)}%p`;
}

/**
 * 밀리초 지속 시간 → 사람이 읽는 문자열 — 850 → "850ms", 12300 → "12.3초", 245000 → "4분 5초", 7380000 → "2시간 3분".
 * 시간 단위부터는 초를 버려 두 단위까지만 보인다. 반올림 뒤 단위가 넘치면 윗 단위로 올린다. 음수·NaN·Infinity 는 EMPTY_GLYPH.
 * (기존 `formatDuration` 은 시작·종료 시각 문자열용이라 별개다.)
 */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return EMPTY_GLYPH;
  if (ms < 1000 && Math.round(ms) < 1000) return `${Math.round(ms)}ms`;
  if (Math.round(ms / 100) / 10 < 60) return `${trimFixed(ms / 1000)}초`;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h}시간 ${m}분` : `${h}시간`;
  return s > 0 ? `${m}분 ${s}초` : `${m}분`;
}

// 날짜 비교·표기 기준 타임존 — Asia/Seoul 고정(CI 타임존 비의존). 개요 카드·드라이브 최근·타임라인·반복 일정 등
// KST 로 고정한 표면이 이 기준을 쓴다. 목록 행 시간(formatListTime)은 기기 시간이라 이 기준이 아니다(WP-2787, 원칙 WP-2574).
// 채팅 표면 시각·날짜 구분선·기록 날짜 묶음 이름도 기기 시간이다(WP-2709).
const LIST_TZ = 'Asia/Seoul'
// 표기 문구는 ICU 로케일 데이터(small-icu 에선 ko 누락 → "PM 1:05")에 기대지 않고, 숫자 부품만 뽑아 직접 조립한다.
const listTimeParts = new Intl.DateTimeFormat('en-US', {
  timeZone: LIST_TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
})

export type Ymdhm = { y: number; m: number; d: number; h: number; min: number }

/** Asia/Seoul 기준 연·월·일·시·분 숫자 부품. */
export function kstParts(date: Date): Ymdhm {
  const o: Record<string, number> = {}
  for (const p of listTimeParts.formatToParts(date)) if (p.type !== 'literal') o[p.type] = Number(p.value)
  return { y: o.year, m: o.month, d: o.day, h: o.hour % 24, min: o.minute }
}

/**
 * 기기(브라우저 로컬) 타임존 기준 연·월·일·시·분 숫자 부품(WP-2709 — 원칙 WP-2574).
 * Intl 을 쓰지 않는다 — 런타임 로컬 타임존을 그대로 따르고 ICU 로케일 데이터(WP-1029)와도 무관하다.
 * `formatDateTime`(WP-2692)와 같은 방식.
 */
export function localParts(date: Date): Ymdhm {
  return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(), h: date.getHours(), min: date.getMinutes() }
}

export const sameDay = (a: Ymdhm, b: Ymdhm) => a.y === b.y && a.m === b.m && a.d === b.d

/** KST 날짜 t 가 now 기준 오늘·어제인가(아니면 null) — 개요 카드·드라이브 공유 목록 등 KST 표면이 같은 판정을 쓴다. */
export function kstDayRelative(t: Ymdhm, now: Date): 'today' | 'yesterday' | null {
  if (sameDay(t, kstParts(now))) return 'today'
  // Asia/Seoul 은 DST 가 없으므로 24시간 전의 날짜 = 어제.
  if (sameDay(t, kstParts(new Date(now.getTime() - 86_400_000)))) return 'yesterday'
  return null
}

/** 기기 시간 날짜 t 가 now 기준 오늘·어제인가(아니면 null) — 채팅 날짜 구분선 등 기기 시간 표면용(WP-2709 — 원칙 WP-2574). */
export function localDayRelative(t: Ymdhm, now: Date): 'today' | 'yesterday' | null {
  if (sameDay(t, localParts(now))) return 'today'
  // 24시간을 빼지 않는 까닭: 기기 시간대에는 DST 가 있어 24시간 전이 두 날 전이 될 수 있다.
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(t, localParts(yesterday))) return 'yesterday'
  return null
}

/**
 * 목록 행 오른쪽 시간 — 오늘은 시각, 어제는 "어제", 올해는 "M월 D일", 그 이전은 "YYYY. M. D.".
 * 메신저 목록 관례(최근일수록 정밀). 기기(브라우저 로컬) 날짜 기준으로 판정한다(WP-2787 — 원칙 WP-2574).
 * 무효 입력이면 빈 문자열(칸을 비운다).
 */
export function formatListTime(at: string, now: Date = new Date()): string {
  const date = parseUtcDate(at)
  if (Number.isNaN(date.getTime())) return ''
  const t = localParts(date)
  const rel = localDayRelative(t, now)
  if (rel === 'today') return koClockLabel(t.h, t.min)
  if (rel === 'yesterday') return '어제'
  if (t.y === localParts(now).y) return `${t.m}월 ${t.d}일`
  return `${t.y}. ${t.m}. ${t.d}.`
}

export const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'] as const

/** KST 연·월·일 부품의 요일 한 글자(일~토) — ICU 로케일 데이터에 기대지 않고 직접 계산한다. */
export function kstWeekday(t: Pick<Ymdhm, 'y' | 'm' | 'd'>): string {
  return WEEKDAY_KO[new Date(Date.UTC(t.y, t.m - 1, t.d)).getUTCDay()]
}

/**
 * 기록 목록의 날짜 묶음 이름(WP-385) — 오늘·어제, 올해면 "10월 9일 금요일", 다른 해면 "2025년 10월 9일 목요일".
 * 같은 기록의 항목 시각(formatClockTime)과 한 기준이어야 한다 — KST 제목 아래 기기 시각이 놓이면 WP-833 과 같은 모순이라
 * 기기(브라우저 로컬) 날짜로 판정한다(WP-2709 — 원칙 WP-2574).
 * 요일은 로컬 날짜 부품으로 직접 계산한다(ICU 로케일 데이터에 기대지 않는다 — formatListTime 과 같은 이유). 무효 입력이면 빈 문자열.
 */
export function formatDayGroupLabel(at: string, now: Date = new Date()): string {
  const date = parseUtcDate(at)
  if (Number.isNaN(date.getTime())) return ''
  const t = localParts(date)
  const rel = localDayRelative(t, now)
  if (rel) return rel === 'today' ? '오늘' : '어제'
  // getDay() 는 로컬 타임존 기준이라 localParts(t) 와 같은 날의 요일이다.
  const day = `${t.m}월 ${t.d}일 ${WEEKDAY_KO[date.getDay()]}요일`
  return t.y === localParts(now).y ? day : `${t.y}년 ${day}`
}

/**
 * 로컬 날짜 + 요일 — "10월 21일 (수)", 올해(now 기준)가 아니면 "2027년 1월 4일 (월)" (WP-708 일정 상세 보기).
 * 캘린더 화면은 날짜 판정을 브라우저 로컬 타임존으로 하므로(#828) 로컬 부품을 쓴다. 요일은 직접 계산(ICU 로케일 비의존).
 */
export function formatLocalDateWithWeekday(d: Date, now: Date = new Date()): string {
  const md = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAY_KO[d.getDay()]})`
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}년 ${md}`
}

/** 시(0~23)·분 → 오전/오후와 12시간제 "3:00" 부분. 정오는 오후 12시, 자정은 오전 12시. */
function meridiemClock(h: number, min: number): { meridiem: '오전' | '오후'; clock: string } {
  return { meridiem: h < 12 ? '오전' : '오후', clock: `${hour12(h)}:${String(min).padStart(2, '0')}` }
}

/** 0~23시 → 12시간제 시(1~12). */
function hour12(h: number): number {
  return h % 12 === 0 ? 12 : h % 12
}

/**
 * 시·분(·초) → 「오전 9:05」「오후 02:30」「오후 2:30:00」. 오전/오후 시각 표기는 모두 여기서 만든다 —
 * Intl/toLocale* 의 ko-KR 오전/오후는 런타임 ICU 에 따라 「AM/PM」이 된다(small-icu, Node 24·ICU 78 — WP-1029).
 * padHour: 시를 2자리로(폭이 일정한 목록). sec: 초까지(예전 toLocaleString 표기 유지).
 */
function koClockLabel(h: number, min: number, opts: { padHour?: boolean; sec?: number } = {}): string {
  const hh = opts.padHour ? String(hour12(h)).padStart(2, '0') : String(hour12(h))
  const ss = opts.sec == null ? '' : `:${String(opts.sec).padStart(2, '0')}`
  return `${h < 12 ? '오전' : '오후'} ${hh}:${String(min).padStart(2, '0')}${ss}`
}

/** 로컬 날짜 → "2026. 7. 5."(ko-KR 기본 날짜 표기와 같은 모양). */
function localDotDate(d: Date): string {
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`
}

/** 로컬 시각의 오전/오후와 "3:00" 부분(12시간제 표기용 — 캘린더는 clock24). */
export function localClockParts(d: Date): { meridiem: '오전' | '오후'; clock: string } {
  return meridiemClock(d.getHours(), d.getMinutes())
}

/**
 * 시각 값(ISO) → 로컬 날짜의 월·일 — "10월 23일", 올해(now 기준)가 아니면 "2025년 10월 23일" (WP-873 완료일 표기).
 * 날짜 전용 값을 받는 formatDateOnlyMonthDay 와 달리 시각이 붙은 값의 「브라우저 로컬 날짜」를 쓴다 —
 * 자정 직후(KST 00:30)에 끝낸 일이 UTC 날짜로 하루 앞서 보이지 않게. 무효 입력이면 ''(호출부가 세그먼트 생략).
 */
export function formatInstantMonthDay(dateStr: string | null | undefined, now: Date = new Date()): string {
  const d = parseUtcDate(dateStr)
  if (Number.isNaN(d.getTime())) return ''
  const md = `${d.getMonth() + 1}월 ${d.getDate()}일`
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}년 ${md}`
}

/**
 * 시각 값(ISO) → 「10월 23일 (금) 오후 2:05」 — 완료일 툴팁용(WP-873). 로컬 타임존, 올해가 아니면 연도를 앞에 붙인다.
 * 날짜·요일은 formatLocalDateWithWeekday, 오전/오후·시각은 localClockParts 를 재사용한다. 무효 입력이면 ''.
 */
export function formatMonthDayWeekdayClock(dateStr: string | null | undefined, now: Date = new Date()): string {
  return monthDayWeekdayWith(dateStr, now, (d) => {
    const { meridiem, clock } = localClockParts(d)
    return `${meridiem} ${clock}`
  })
}

/**
 * 시각 값(ISO) → 「2026년 11월 18일 수요일 오전 10:42」 — 메일 답장·전달 원문 머리의 「보낸 날짜」(WP-1746, Outlook 식).
 * 받는 이가 언제 받아 읽든 날짜가 분명하도록 연도·요일 전체를 늘 쓴다. 브라우저 로컬 타임존(쓰는 사람이 본 시각).
 * 오전/오후는 Intl 대신 meridiemClock 로 만든다(ICU 에 따라 AM/PM 이 되는 문제 — WP-1029). 무효 입력이면 ''(호출부가 줄을 뺀다).
 * formatLocalDateWithWeekday 를 쓰지 않는 까닭: 그쪽은 화면용이라 올해면 연도를 빼고 요일을 「(수)」로 줄인다 — 메일 머리는
 * 받는 이의 「올해」를 알 수 없어 늘 연도를 쓰고 요일도 「수요일」로 쓴다. 같은 부품(WEEKDAY_KO·localClockParts)은 함께 쓴다.
 */
export function formatMailQuoteDate(dateStr: string | null | undefined): string {
  const d = parseUtcDate(dateStr)
  if (Number.isNaN(d.getTime())) return ''
  const { meridiem, clock } = localClockParts(d)
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAY_KO[d.getDay()]}요일 ${meridiem} ${clock}`
}

/**
 * 서울 기준 「날짜 + 24시간 시각」 — 오늘이면 시각만(`14:00`, todayLabel 을 주면 `오늘 14:00`), 아니면 `11월 11일 14:00`.
 * 개요 「프로젝트 상태」 카드의 갱신·다음 시각(WP-1479). 무효 입력이면 ''(호출부가 세그먼트 생략).
 */
export function formatKstDayClock(dateStr: string | null | undefined, now: Date = new Date(), todayLabel?: string): string {
  const d = parseUtcDate(dateStr)
  if (Number.isNaN(d.getTime())) return ''
  const t = kstParts(d)
  const clock = `${pad2(t.h)}:${pad2(t.min)}`
  if (kstDayRelative(t, now) === 'today') return todayLabel ? `${todayLabel} ${clock}` : clock
  return `${t.m}월 ${t.d}일 ${clock}`
}

/**
 * 서울 기준 「월 일 (요일) 24시간 시각」 — `11월 16일 (월) 09:00`. 올해(now 기준, KST)가 아니면 `2025년 11월 16일 (월) 09:00`.
 * 개요 카드 리포트 줄의 만든 시각(WP-1483) — 회차 날짜를 읽게 「오늘」로 줄이지 않는다. 무효 입력이면 ''.
 */
export function formatKstMonthDayWeekdayClock(dateStr: string | null | undefined, now: Date = new Date()): string {
  const d = parseUtcDate(dateStr)
  if (Number.isNaN(d.getTime())) return ''
  const t = kstParts(d)
  const text = `${t.m}월 ${t.d}일 (${kstWeekday(t)}) ${pad2(t.h)}:${pad2(t.min)}`
  return t.y === kstParts(now).y ? text : `${t.y}년 ${text}`
}

/**
 * 브라우저 로컬 타임존 기준 「M/d」 날짜 — 「12/2」. 기준일(ref)의 로컬 연도와 해가 다르면 「2026/12/30」처럼 연도를 붙인다(WP-1910).
 * 여러 날 일정 조각의 「…부터」 라벨이 해를 넘어갈 때 어느 해의 날짜인지 구분하기 위함. null/undefined/무효 입력 → ''.
 */
export function formatLocalMonthDaySlash(dateStr: string | null | undefined, ref: Date): string {
  const d = parseUtcDate(dateStr)
  if (Number.isNaN(d.getTime())) return ''
  return slashDate(d, ref)
}

/** 「M/d」 — ref 와 해가 다르면 「yyyy/M/d」. 조각 라벨·옮기기 미리보기가 같은 연도 규칙을 쓴다. */
function slashDate(d: Date, ref: Date): string {
  return d.getFullYear() === ref.getFullYear() ? format(d, 'M/d') : format(d, 'yyyy/M/d')
}
