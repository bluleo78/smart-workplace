/**
 * 머리 단추가 연 것(새 그룹 줄·확인 창 등)이 끝난 뒤 포커스를 돌려줄 머리 단추를 찾는다 — 데스크톱 단추와 머리 ⋯ 중 실제로 보이는 것.
 * (⋯ 로 접히면 메뉴 항목이 이미 사라졌고 Safari 는 눌린 단추를 포커스하지 않아 열기 전 document.activeElement 를 믿을 수 없다.)
 * 레이아웃을 못 재는 환경(jsdom)이면 보이는 것이 없으니 붙어 있는 첫 후보를 쓴다. 후보가 없으면 null — 부른 쪽이 정한다.
 */
export function findHeaderOpener(testIds: string[]): HTMLElement | null {
  const found = testIds.flatMap((id) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))).filter((el) => el.isConnected);
  return found.find((el) => el.getClientRects().length > 0) ?? found[0] ?? null;
}
