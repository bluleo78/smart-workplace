// src/people-view.ts — 사람 id 를 도구 출력의 username·name 으로 바꾸기와 긴 본문 구간 읽기. 결재 도구(WP-3197)에서 꺼내 게시판 도구(WP-3169)와 함께 쓴다.
import { isLowSurrogateAt } from './resolve.js';
import type { MemberToolClient } from './tool-client.js';

type Person = { username: string; name: string };

// username 을 알 수 없는 사람의 표시. 고치기는 fieldValues 를 통째로 바꾸므로 읽기에서 null 을 주면 되돌려 보낼 때 칸이 조용히 지워진다 —
// 이 문자열을 username 으로 되돌려 보내면 쓰기 도구가 까닭과 함께 거절한다.
/** 떠난 사람(404)이거나 사람 id 가 아닌 값. */
export const UNKNOWN_PERSON = '(알 수 없는 사용자)';
/** 일시 장애로 조회하지 못한 사람 — 다시 읽으면 나온다. */
export const UNAVAILABLE_PERSON = '(지금 조회하지 못한 사용자)';

/** 한 번에 보내는 구성원 조회 수 — 양식 목록·긴 결재선이 서버에 한꺼번에 몰리지 않게 한다. */
const PEOPLE_CONCURRENCY = 5;

/** 조회 결과. */
export type People = {
  /** USER 칸에 보일 username — 찾지 못했으면 까닭에 맞는 표시. */
  username(id: number): string;
  /** 사람 칸. 떠난 사람은 이름만, 일시 장애면 username 자리에 표시를 넣어 떠난 사람으로 보이지 않게 한다. name 은 서버가 준 이름. */
  view(id: number, name?: string): { username?: string; name?: string };
};

/** 잠시 뒤 되면 풀리는 실패 — 429·5xx, 또는 응답을 받지 못한 요청(끊김·시간 초과). */
function isTransient(e: unknown): boolean {
  const { response, isAxiosError } = e as { response?: { status?: number }; isAxiosError?: boolean };
  if (response?.status === undefined) return isAxiosError === true;
  return response.status === 429 || response.status >= 500;
}

/**
 * user id → 사람. 같은 사람은 한 번만, PEOPLE_CONCURRENCY 명씩 나눠 조회한다. 일시 장애가 나면 나머지는 묻지 않는다 — 막힌 서버를 더 두드리지 않게.
 * 읽기(strict)에서는 404(떠난 사람)와 일시 장애만 넘기고, 권한 오류 같은 나머지는 올린다.
 * 쓰기 뒤에는 모두 넘긴다 — 이미 저장됐거나, 원래 오류가 더 중요하다.
 */
export async function people(client: Pick<MemberToolClient, 'getMember'>, ids: Iterable<number>, { strict = false } = {}): Promise<People> {
  const found = new Map<number, Person>();
  const unavailable = new Set<number>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += PEOPLE_CONCURRENCY) {
    if (unavailable.size > 0) {
      for (const id of unique.slice(i)) unavailable.add(id);
      break;
    }
    await Promise.all(
      unique.slice(i, i + PEOPLE_CONCURRENCY).map(async (id) => {
        try {
          const { username, name } = await client.getMember(id);
          found.set(id, { username, name });
        } catch (e) {
          if ((e as { response?: { status?: number } }).response?.status === 404) return;
          if (strict && !isTransient(e)) throw e;
          unavailable.add(id);
        }
      }),
    );
  }
  return {
    username: (id) => found.get(id)?.username ?? (unavailable.has(id) ? UNAVAILABLE_PERSON : UNKNOWN_PERSON),
    view: (id, name) =>
      found.get(id) ?? (unavailable.has(id) ? { username: UNAVAILABLE_PERSON, ...(name && { name }) } : { name: name ?? UNKNOWN_PERSON }),
  };
}

/**
 * 긴 본문의 구간 읽기. offset·limit 은 UTF-16 코드 단위이고 이모지 같은 쌍은 쪼개지 않는다. 본문 전체를 돌려주면 구간 키를 싣지 않는다.
 * 끝을 지난 offset 은 더 읽을 것이 없으므로 잘림 표시 없이 빈 본문과 전체 길이만 준다.
 */
export function bodyRange(body: string, range: { offset?: number; limit: number }) {
  let start = Math.min(range.offset ?? 0, body.length);
  // 쌍 가운데를 가리킨 offset 은 앞 반쪽부터 읽는다.
  if (isLowSurrogateAt(body, start)) start -= 1;
  let end = Math.min(start + range.limit, body.length);
  // 끝이 쌍을 자르면 그 앞에서 끊는다. 그러면 빈 조각이 될 때(limit 1)는 쌍을 통째로 담아 앞으로 나아가게 한다.
  if (isLowSurrogateAt(body, end)) end = end - 1 > start ? end - 1 : start + 2;
  const slice = body.slice(start, end);
  if (slice.length === body.length) return {};
  return {
    body: slice,
    bodyLength: body.length,
    ...(start < body.length && { bodyTruncated: true }),
    ...(end < body.length && { nextOffset: end }),
  };
}
