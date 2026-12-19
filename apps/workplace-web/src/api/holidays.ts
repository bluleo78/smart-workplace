import { client } from './client'

// 서버 공휴일 표의 한 줄(WP-3032) — date 는 yyyy-MM-dd, kind 는 서버가 주는 구분(공휴일·대체공휴일 등).
export interface Holiday {
  date: string
  name: string
  kind: string
}

export const holidayApi = {
  // [from,to] 범위의 공휴일 — 날짜는 yyyy-MM-dd.
  list: (from: string, to: string) =>
    client.get<Holiday[]>('/calendar/holidays', { params: { from, to } }),
}
