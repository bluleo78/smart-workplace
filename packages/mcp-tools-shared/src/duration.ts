// src/duration.ts — 이슈 예상·작업 기록 시간 문구 해석·상한(WP-2306).
// 웹(apps/workplace-web/src/lib/timeTracking.ts)도 이 파일의 parseDuration·상한을 그대로 가져다 쓴다 — 규칙은 여기 한 곳.
// 웹 이미지(apps/workplace-web/Dockerfile)는 이 파일 하나만 복사하므로 다른 모듈을 import 하지 않는다(import 없는 순수 모듈).

/** 예상·남은 시간 한 값의 상한 — 9999시간(분). 서버 IssueTimeLimits.MAX_ESTIMATE_MINUTES 와 같은 값. */
export const MAX_ESTIMATE_MINUTES = 9999 * 60;

/** 한 작업 기록의 상한 — 7일(분). 서버 IssueTimeLimits.MAX_WORKLOG_MINUTES 와 같은 값. */
export const MAX_WORKLOG_MINUTES = 1440 * 7;

/** 작업 기록 메모 최대 길이 — 서버 CreateIssueWorklogRequest.NOTE_MAX(@Size 2000)와 같은 값. 웹 기록 창·MCP logTime.note 가 함께 쓴다. */
export const MAX_WORKLOG_NOTE_LENGTH = 2000;

/**
 * 사람이 쓴 시간 문구를 정수 분으로 바꾼다 — '1h 30m'·'1h30m'·'1.5h'·'90m'·'1:30' 은 모두 90.
 * 숫자만('2')은 시간으로 읽는다(120). 소수는 분으로 반올림. 0 이하·읽을 수 없음·분이 60 이상인 'H:MM' 은 null.
 * allowZero 면 0('0'·'0m'·'0:00')도 0 으로 받는다 — 일이 끝나 남은 시간이 0 인 칸용.
 */
export function parseDuration(input: string, opts: { allowZero?: boolean } = {}): number | null {
  const allowZero = opts.allowZero === true;
  const s = input.trim().toLowerCase();
  if (!s) return null;

  // 'H:MM' — 분 자리는 0~59 만 허용한다.
  const colon = /^(\d+):(\d{1,2})$/.exec(s);
  if (colon) {
    const mm = Number(colon[2]);
    if (mm > 59) return null;
    return valid(Number(colon[1]) * 60 + mm, allowZero);
  }

  // 숫자만 — 시간 단위(소수 허용).
  if (/^\d+(\.\d+)?$/.test(s)) return valid(Math.round(Number(s) * 60), allowZero);

  // '<시간>h' 와 '<분>m' 을 각각 선택적으로 — 공백은 있어도 없어도 된다. 둘 중 하나는 있어야 한다.
  const unit = /^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m)?$/.exec(s);
  if (unit && (unit[1] !== undefined || unit[2] !== undefined)) {
    const h = unit[1] !== undefined ? Number(unit[1]) : 0;
    const m = unit[2] !== undefined ? Number(unit[2]) : 0;
    return valid(Math.round(h * 60 + m), allowZero);
  }
  return null;
}

/** 0 이하(allowZero 면 0 은 허용)·유한하지 않은 값은 null — 시간 입력은 양수 분만 유효하다. */
function valid(minutes: number, allowZero: boolean): number | null {
  if (!Number.isFinite(minutes)) return null;
  return minutes > 0 || (allowZero && minutes === 0) ? minutes : null;
}

/** 서버 시간대(Asia/Seoul) 기준 오늘 yyyy-MM-dd — logTime.date 를 생략했을 때의 기본 작업일. */
export function todayKst(now: Date = new Date()): string {
  // UTC 시각에 9시간을 더한 날짜 — issue-view 의 toSeoulIso 와 같은 계산(서울은 서머타임이 없다).
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}
