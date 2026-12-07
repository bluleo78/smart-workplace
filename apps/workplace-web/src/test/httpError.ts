import { AxiosError, type AxiosResponse } from 'axios';

/** 서버 오류(5xx) — 일시 오류라 안내·재시도 대상. 상태 코드만 바꿔 영구 4xx 도 만든다. data 를 주면 서버 ErrorResponse 본문으로 싣는다. */
export function httpError(status: number, data?: unknown) {
  return new AxiosError('x', status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST', undefined, null, { status, data } as AxiosResponse);
}
