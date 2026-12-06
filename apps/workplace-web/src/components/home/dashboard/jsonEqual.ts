// 대시보드 편집용 JSON 구조 비교(WP-2452 에서 useDashboardEditDraft.ts 로부터 분리).
// 편집 초안 저장소(DashboardEditDraftContext — AppLayout 이 늘 불러온다)가 「바뀐 것이 있는가」를 가리는 데도 쓰므로,
// 위젯 등록부를 끌고 오는 훅 파일에서 떼어 첫 화면 번들에 홈 위젯 코드가 실리지 않게 하고 순환 import 도 없앤다.

/** 값이 undefined 인 키를 뺀 키 목록 — JSON 으로 저장하면 사라지는 키라 「없는 키」와 같게 본다. */
function definedKeys(o: object): string[] {
  return Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined)
}

/**
 * JSON 값(객체·배열·원시값)의 구조 비교 — 객체 키 순서는 무시하고, 값이 undefined 인 키는 없는 키로 본다(저장하면 같아지므로).
 * 설정 적용이 실제로 바뀐 게 있는지(useDashboardEditDraft), 저장하지 않은 편집이 있는지(DashboardEditDraftContext) 가르는 데 쓴다.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = definedKeys(a)
  const kb = definedKeys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}
