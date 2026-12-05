// 테스트 공용 — 부재 확인용 실대기. 닫힘 뒤 초점이 「옮겨지지 않음」, 늦게 나가는 요청이 「없음」을 볼 때(WP-1804).
import { act } from '@testing-library/react'

/**
 * ms 만큼 실제 시간을 흘린 뒤 돌아온다(act 로 감싸 그 사이 상태 갱신도 반영). 부재는 기다릴 이벤트가 없어 waitFor 로 볼 수 없고,
 * 비동기(MSW 응답·늦게 도는 복귀)가 있었다면 끝났을 만큼 기다린 뒤 단언해야 하므로 실대기가 필요하다.
 */
export const settleAbsence = (ms = 100) => act(() => new Promise<void>((r) => setTimeout(r, ms)))

/** 몇 프레임(100ms) 기다린다 — 늦게 도는 복귀가 있었다면 끝났을 만큼. */
export const nextFrames = () => settleAbsence(100)
