import { findHeaderOpener } from '@/lib/findHeaderOpener';

/**
 * 머리 「+ 그룹」으로 연 새 그룹 줄이 Esc 로 닫힐 때, 또는 마지막 그룹을 지웠을 때(WP-3674) 포커스를 보낼 머리 단추를 찾는다 — 「+ 그룹」과 머리 ⋯ 중 실제로 보이는 것.
 * 후보가 없으면 null — 줄의 기본 복귀가 맡는다.
 */
export function findGroupAddOpener(testIdPrefix: string): HTMLElement | null {
  return findHeaderOpener([`${testIdPrefix}-group-add`, 'mobile-header-more']);
}
