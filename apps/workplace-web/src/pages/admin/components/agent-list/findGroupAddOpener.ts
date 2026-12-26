/**
 * 머리 「+ 그룹」으로 연 새 그룹 줄이 Esc 로 닫힐 때, 또는 마지막 그룹을 지웠을 때(WP-3674) 포커스를 보낼 머리 단추를 찾는다 — 데스크톱 단추와 모바일 머리 ⋯ 중 실제로 보이는 것.
 * (모바일은 메뉴 항목이 이미 사라졌고 Safari 는 눌린 단추를 포커스하지 않아 열기 전 document.activeElement 를 믿을 수 없다.)
 * 레이아웃을 못 재는 환경(jsdom)이면 보이는 것이 없으니 붙어 있는 첫 후보를 쓴다. 후보가 없으면 null — 줄의 기본 복귀가 맡는다.
 */
export function findGroupAddOpener(testIdPrefix: string): HTMLElement | null {
  const testIds = [`${testIdPrefix}-group-add`, 'mobile-header-more'];
  const found = testIds.flatMap((id) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))).filter((el) => el.isConnected);
  return found.find((el) => el.getClientRects().length > 0) ?? found[0] ?? null;
}
