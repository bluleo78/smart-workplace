import { createContext, useContext, useEffect } from 'react'

/**
 * 모바일 모듈 안의 본문 제목 등록 문맥 — 오류든 정상 본문이든 본문이 화면 제목 h1 을 맡는 동안
 * 모바일 모듈 바·상세 바 제목은 span 으로 남긴다(보이는 h1 을 하나로 유지하려는 것).
 * 값이 null 이면 제공자 밖(데스크톱)이라 등록·조회 모두 아무 일도 하지 않는다.
 */
export const MobilePageHeadingContext = createContext<{
  hasPageHeading: boolean
  register: () => () => void
} | null>(null)

/**
 * 본문이 화면 제목 h1 을 직접 가질 때 부른다(오류 화면의 h1 오류, 작업 화면의 본문 제목 등).
 * enabled 가 참인 동안만 등록하고, 거짓이 되거나 화면이 사라지면 해제해 모듈 바 제목 의미를 복원한다.
 */
export function useRegisterMobilePageHeading(enabled: boolean): void {
  const register = useContext(MobilePageHeadingContext)?.register
  useEffect(() => {
    if (enabled && register) return register()
  }, [enabled, register])
}

/** 본문이 화면 제목 h1 을 맡고 있으면 모듈 헤더의 글꼴·탐색은 유지하고 제목 태그만 span 으로 바꾸려고 조회한다. */
export function useHasMobilePageHeading(): boolean {
  return useContext(MobilePageHeadingContext)?.hasPageHeading ?? false
}
