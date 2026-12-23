// 드라이브 링크 LLM 뷰의 공용 부분(WP-3317).

/** 볼 수 없는 공간으로 옮겨진 파일의 링크 — 서버가 파일 정보를 싣지 않는다. 링크 id·건 사람·시각도 모델에 필요 없어 뺀다. */
export const LOCKED_DRIVE_LINK_VIEW = { locked: true, name: '볼 권한이 없는 파일' } as const;

/** 잠긴 링크면 고정 모양으로 바꾸고, 보통 링크는 잠금 판정용 칸(locked·linkId)만 뺀다. */
export function toLockAwareDriveLink(link: Record<string, unknown>): Record<string, unknown> {
  if (link.locked === true) return { ...LOCKED_DRIVE_LINK_VIEW };
  const { locked: _locked, linkId: _linkId, ...rest } = link;
  return rest;
}
