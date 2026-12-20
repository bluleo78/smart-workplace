import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { type AddCompanyHolidayRequest, companyHolidaysApi } from '../../api/companyHolidays'

const KEY = ['admin', 'holidays'] as const

/** WP-3037 공휴일 요약과 회사 휴무일 목록. */
export function useHolidaySettings() {
  return useQuery({ queryKey: KEY, queryFn: companyHolidaysApi.get })
}

/** 회사 휴무일 추가 — 성공하면 목록을 다시 읽는다. 중복(409)은 호출부가 서버 메시지로 보인다. */
export function useAddCompanyHoliday() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: AddCompanyHolidayRequest) => companyHolidaysApi.add(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}

/**
 * 회사 휴무일 삭제 — 끝나면 성공·실패 모두 목록을 다시 읽는다.
 * 다른 관리자가 먼저 지워 404 가 나도 화면에 지워진 행이 남지 않게 한다.
 */
export function useDeleteCompanyHoliday() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => companyHolidaysApi.remove(id),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}
