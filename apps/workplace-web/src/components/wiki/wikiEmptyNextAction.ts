import type { WikiSpace } from '../../types/wiki'

/**
 * 「최근」·「즐겨찾기」 빈 상태에서 새 페이지를 만들 공간을 고른다(WP-3097).
 * 내가 주인(OWNER)인 개인 공간(PERSONAL)만 고른다 — 팀·프로젝트 공간이나 남이 공유한 개인 공간에 묻지 않고
 * 「제목 없음」 페이지를 만들면 다른 사람에게 보이는 곳에 빈 페이지가 생긴다. 그런 공간이 없으면 null(호출부가 「노트로 가기」로 돌린다).
 */
export function pickWikiCreateSpaceId(spaces: WikiSpace[] | undefined): number | null {
  return spaces?.find((s) => s.type === 'PERSONAL' && s.role === 'OWNER')?.id ?? null
}
