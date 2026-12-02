import { isProjectWikiSpace } from '@/lib/wikiSpaceGroups'
import type { WikiSpace } from '@/types/wiki'

/**
 * 노트 스페이스를 지울 수 있는지(WP-580) — TEAM 스페이스의 OWNER 만. 개인 스페이스(내 노트)는 다음 접속 때 자동으로
 * 다시 생기므로 삭제 대상이 아니다. 서버도 같은 규칙으로 거부한다(WikiSpaceService.deleteTeamSpace).
 * 프로젝트 노트 공간(projectKey 있음, WP-1480)도 안 된다 — 프로젝트가 있는 동안 공간이 따라가므로 서버가 거절한다.
 */
export function canDeleteWikiSpace(
  space: Pick<WikiSpace, 'type' | 'role' | 'projectKey'> | null | undefined,
): boolean {
  return space?.type === 'TEAM' && space.role === 'OWNER' && !isProjectWikiSpace(space)
}

/**
 * 노트 스페이스 이름을 바꿀 수 있는지(WP-2271) — 삭제와 같은 규칙: TEAM 스페이스의 OWNER 만.
 * 개인 스페이스(내 노트)는 이름이 정해져 있고, 프로젝트 노트 공간은 프로젝트 이름을 따라가므로 서버가 400 으로 거절한다.
 * 프로젝트 공간 OWNER 에게 비활성 항목을 보이는 판정은 호출처가 isProjectWikiSpace 로 따로 한다.
 */
export function canRenameWikiSpace(
  space: Pick<WikiSpace, 'type' | 'role' | 'projectKey'> | null | undefined,
): boolean {
  // 삭제와 규칙이 같다 — 한 곳(canDeleteWikiSpace)만 고치면 둘이 함께 바뀌게 그대로 따른다.
  return canDeleteWikiSpace(space)
}
