// Microsoft 365 드라이브 쿼리 키(WP-2992).
// 뿌리를 ['drive'] 밑에 두지 않고 따로 둔다 — 드라이브 resource.changed 무효화가 Graph 조회를 다시 내지 않게.
export const m365DriveKeys = {
  all: ['m365-drive'] as const,
  libraries: () => ['m365-drive', 'libraries'] as const,
  children: (driveId: string, itemId: string | null, accountId: number | null) =>
    ['m365-drive', 'children', driveId, itemId, accountId] as const,
  item: (driveId: string, itemId: string, accountId: number | null) =>
    ['m365-drive', 'item', driveId, itemId, accountId] as const,
}
