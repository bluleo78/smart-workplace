// 드라이브 TanStack Query 키 팩토리 (WP-36/WP-63) — 훅·DrivePage·DriveSidebar·resource.changed 무효화 규칙이 같은 키를 쓰도록 한 곳에 모은다.
// api 모듈을 import 하지 않는 순수 파일이라 lib/resourceInvalidation 에서도 끌어다 쓸 수 있다.
// *All(spaceId) 는 공간 단위 prefix(무효화용), 인자가 모두 있는 키는 개별 쿼리용이다 — prefix 에 인자를 덧붙이면 하위 폴더 쿼리가 무효화에서 빠진다.
export const driveKeys = {
  all: ['drive'] as const,
  spaces: () => ['drive', 'spaces'] as const,
  space: (spaceId: number | undefined) => ['drive', 'space', spaceId] as const,
  /** 공간 멤버 목록(WP-582). */
  members: (spaceId: number) => ['drive', 'members', spaceId] as const,
  // 멤버인 조직도 부서(WP-1056) — members 와 따로 둔다(멤버 무효화가 부서 목록까지 다시 받지 않게, 노트와 같은 규칙).
  memberGroups: (spaceId: number) => ['drive', 'member-groups', spaceId] as const,
  /** 공간의 모든 폴더 목록 prefix. */
  itemsAll: (spaceId: number | undefined) => ['drive', 'items', spaceId] as const,
  /** 특정 폴더 목록 — 루트는 null. */
  items: (spaceId: number | undefined, folderId?: number | null) => ['drive', 'items', spaceId, folderId ?? null] as const,
  /** 폴더의 조상 경로 — 드라이브 화면의 경로 줄과 이동·복사 창(WP-3315)이 함께 쓴다. */
  folderPath: (folderId: number | null) => ['drive', 'folder-path', folderId] as const,
  /** 옛 주소의 지금 위치 조회(WP-3317) — 지금 주소(from)를 넣어 다른 주소에서 받은 답을 다시 쓰지 않는다. */
  location: (kind: 'file' | 'folder', id: number | null, from: string) => ['drive', 'location', kind, id, from] as const,
  /** 다른 공간 이동 전에 세는 공유 링크 수(WP-3318) — 원본 공간·고른 항목·대상 공간별(대상을 바꾸면 다시 센다). */
  linkCount: (spaceId: number, fileIds: number[], folderIds: number[], targetSpaceId: number) =>
    ['drive', 'link-count', spaceId, fileIds, folderIds, targetSpaceId] as const,
  /** 링크 수 전체 prefix — 이동이 실패해 창이 남으면 다시 세게 한다(그사이 링크가 바뀌었을 수 있다). */
  linkCountAll: () => ['drive', 'link-count'] as const,
  /** 파일 버전 이력(WP-3418) — 버전 이력 창이 쓴다. */
  versions: (driveFileId: number) => ['drive', 'versions', driveFileId] as const,
  trash: (spaceId: number | undefined) => ['drive', 'trash', spaceId] as const,
  quota: ['drive', 'quota'] as const,
  /** 공유받은 항목(WP-1539) — 사이드바 개수와 목록 화면이 같은 키를 쓴다. */
  sharedWithMe: () => ['drive', 'shared-with-me'] as const,
  /**
   * 「별표」 목록(WP-1698, 무한 목록) — 별표를 넣고 빼면 이 키와 폴더 목록을 무효화한다. 공간을 가리지 않는 목록이라 드라이브 항목이
   * 바뀌면(이름·이동·휴지통·삭제·되살리기, resource.changed drive) 공간과 상관없이 함께 무효화한다.
   */
  starred: () => ['drive', 'starred'] as const,
  /** 최근(WP-1699) — 파일을 열거나 올린 뒤 무효화해 다음에 보일 때 다시 받는다. */
  recent: () => ['drive', 'recent'] as const,
}
