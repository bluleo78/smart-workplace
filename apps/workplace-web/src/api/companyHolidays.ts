// WP-3037 회사 휴무일 관리 API (관리자 전용, holiday:manage).
import { client } from './client'

/** 회사가 직접 등록한 휴무일 한 건 — yearly 면 매년 같은 월·일에 반복한다. */
export interface CompanyHoliday {
  id: number
  /** YYYY-MM-DD */
  date: string
  name: string
  yearly: boolean
}

/** 구성원용 회사 휴무일 한 날(yearly 는 해당 연도로 풀린 값) */
export interface CompanyHolidayDay {
  /** YYYY-MM-DD */
  date: string
  name: string
}

/** 휴무일 화면 응답 — 자동 반영되는 공휴일 요약과 회사 휴무일 목록(날짜순). */
export interface HolidaySettings {
  publicHolidayCount: number
  /** 공휴일 표를 마지막으로 갱신한 시각(ISO). 갱신 기록이 없으면 null(기본 표). */
  publicHolidayRefreshedAt: string | null
  companyHolidays: CompanyHoliday[]
}

export interface AddCompanyHolidayRequest {
  date: string
  name: string
  yearly: boolean
}

export const companyHolidaysApi = {
  get: () => client.get<HolidaySettings>('/admin/holidays').then((r) => r.data),
  add: (body: AddCompanyHolidayRequest) => client.post<CompanyHoliday>('/admin/holidays', body).then((r) => r.data),
  remove: (id: number) => client.delete('/admin/holidays/' + id),
  // 구성원용 읽기(calendar:read, WP-3171) — [from,to] 범위의 회사 휴무일을 날짜별로 푼 목록. 날짜는 yyyy-MM-dd.
  listDays: (from: string, to: string) =>
    client.get<CompanyHolidayDay[]>('/calendar/company-holidays', { params: { from, to } }).then((r) => r.data),
}
