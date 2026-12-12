// 스레드 부모 거절 판별(WP-2716) — 답글 전송이 서버의 InvalidThreadParentException(400)으로 거절됐는가.
// 서버는 이 400 에 오류 코드를 주지 않고 문구만 준다(없거나 삭제됐거나 다른 채널이거나 이미 답글인 메시지).
// useCreateReply(오류 토스트 생략)와 ThreadPanel(안내 전환)이 같은 판별을 쓰도록 한곳에 둔다.
// api-error 를 불러오지 않는다 — 그 모듈을 부분 목킹하는 테스트가 있어, 여기서는 axios 만 쓴다.
import axios from 'axios'

/** 400 이면서 문구가 「스레드를 달 수 없는 메시지」 일 때만 true — 본문 검증 등 다른 400 은 제외. */
export function isThreadParentRejected(err: unknown): boolean {
  if (!axios.isAxiosError(err) || err.response?.status !== 400) return false
  const message = (err.response.data as { message?: unknown } | undefined)?.message
  return typeof message === 'string' && message.includes('스레드를 달 수 없는 메시지')
}
