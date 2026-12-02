// WP-2269 본문 글자 크기 단계 표 — 설정 화면 선택지와 CSS 변수 계산이 같은 표를 쓴다.
import type { BodyFontSize } from '../types/displayPreferences';

/** 기본(보통) 본문 크기(px) — 값이 없을 때와 배율의 기준. */
export const BODY_FONT_BASE_PX = 14;

/** 단계 표 — 화면에 보이는 순서대로(작게 → 아주 크게). */
export const BODY_FONT_SIZES: { value: BodyFontSize; label: string; px: number }[] = [
  { value: 'SMALL', label: '작게', px: 13 },
  { value: 'MEDIUM', label: '보통', px: 14 },
  { value: 'LARGE', label: '크게', px: 16 },
  { value: 'XLARGE', label: '아주 크게', px: 18 },
];

/** 단계의 px — 값이 없으면 보통(14). */
export function bodyFontPx(size?: BodyFontSize | null): number {
  return BODY_FONT_SIZES.find((s) => s.value === size)?.px ?? BODY_FONT_BASE_PX;
}

/** 14px 대비 배율 — 영역마다 자기 기준 크기(예: 12px)에 곱해 쓴다. */
export function bodyFontScale(size?: BodyFontSize | null): number {
  return bodyFontPx(size) / BODY_FONT_BASE_PX;
}

/**
 * 14px 기준 본문 영역(메일 텍스트·대화·이슈 본문·코멘트)이 고정 text-sm 대신 쓰는 클래스.
 * .body-text 는 글자 크기만 정하므로 text-sm 의 줄 높이(테마 변수 --text-sm--line-height, 1.25rem/0.875rem 비율)를 함께 둔다 — 「보통」에서 줄 높이까지 지금과 같다.
 * 비율을 직접 적으면(leading-[calc(1.25/0.875)]) 빌드 최소화가 소수로 줄여 14px 에서 20px 대신 19.98px 가 되므로 text-sm 과 같은 변수를 쓴다.
 * Tailwind 가 클래스를 뽑도록 리터럴로 둔다.
 */
export const BODY_TEXT_CLASS = 'body-text leading-(--text-sm--line-height)';

/**
 * 노트 본문(편집기·판 미리 보기·공개 공유)이 함께 쓰는 클래스 — 노트는 기준 16px × 개인 설정 배율.
 * 세 곳이 같은 기준을 쓰도록 한 곳에 둔다. Tailwind 가 클래스를 뽑도록 리터럴로 둔다.
 */
export const NOTE_BODY_CLASS = 'wiki-editor wiki-note-body body-text-scaled [--body-base:16px]';

/**
 * 코드 글자 크기(루트의 12/14, em) — 보통 14px 에서 text-xs(12px)·줄 높이 16px 와 같다. 인라인 코드·pre·표가 함께 쓴다.
 * Tailwind 가 클래스를 뽑도록 리터럴로 둔다(src 전체를 자동 스캔한다).
 */
export const BODY_CODE_SIZE_CLASS = 'text-[length:calc(12em/14)]/[calc(1/0.75)]';

/** 메일 HTML 본문 iframe 의 기준 크기 — 문서가 크기를 정하지 않으면 브라우저 기본 16px 로 보인다. */
const MAIL_HTML_BASE_PX = 16;

/**
 * 메일 HTML 본문 iframe 에 줄 기본 글자 크기(px, 소수 둘째 자리) — 노트처럼 기준(16px)×배율.
 * 보통·값 없음이면 undefined — 머리말을 넣지 않아 지금 모습·문서 그대로다(보통에서 화면 변화 없음).
 */
export function mailHtmlBaseFontPx(size?: BodyFontSize | null): number | undefined {
  if (!size || size === 'MEDIUM') return undefined;
  return Math.round(MAIL_HTML_BASE_PX * bodyFontScale(size) * 100) / 100;
}
