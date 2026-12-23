import { headUtf16 } from './text-format.js';

/** 한도 정리 답의 근거로 모으는 도구 결과 1건의 최대 글자 수 — 큰 목록 조회 결과가 마무리 프롬프트를 독점하지 않게 자른다(ai-chat-finalize). */
export const TOOL_RESULT_MAX_CHARS = 4_000;
/** 위 상한에서 잘렸음을 알리는 꼬리. */
export const TOOL_RESULT_CUT_SUFFIX = '…(생략)';
// 주소로 볼 글자 — 공백·따옴표·꺾쇠·역슬래시를 뺀 ASCII. 한글이 그대로 든 경로는 뒤에 붙은 글과 가를 수 없어 보지 않는다.
const URL_CHAR = String.raw`[!#-;=?-[\]-~]`;
const STARTS_WITH_URL_CHAR = new RegExp(`^${URL_CHAR}`);
const URL_AT_END = new RegExp(`https?://${URL_CHAR}*$`, 'i');

/**
 * 글을 max 자(UTF-16)에서 자르고 suffix 를 붙인다(WP-3250). 상한 안이면 그대로 준다.
 * 자른 자리가 이모지 같은 서로게이트 쌍 한가운데면 홀로 남은 앞쪽을 뗀다 — 깨진 글자가 든 프롬프트는 모델 API 가 거절할 수 있다.
 */
export function cutText(text: string, max: number, suffix: string): string {
  if (text.length <= max) return text;
  return `${headUtf16(text, max)}${suffix}`;
}

/**
 * 근거 글을 max 자에서 자르되, 자른 자리가 주소 한가운데면 그 주소를 통째로 뺀다(WP-3250) — 잘린 주소가 답의 링크가 되지 않게.
 * 자른 자리에서 막 끝난 주소와 주소 바로 뒤에 붙은 한글 같은 글은 남긴다.
 */
export function cutEvidence(text: string, max: number, suffix: string): string {
  if (text.length <= max) return text;
  const kept = cutText(text, max, '');
  const inUrl = STARTS_WITH_URL_CHAR.test(text.slice(max)) && URL_AT_END.exec(kept);
  return `${inUrl ? kept.slice(0, inUrl.index) : kept}${suffix}`;
}
