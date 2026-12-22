// 본문 모드 RichInput 그림의 출처(WP-3158) — 이슈 본문과 게시글 본문이 같은 편집기를 쓰되 각자의 업로드 경로만 그림으로 받는다.
import { isIssueImageSrc, issueImageFileId } from '../../api/issueImages'

/** 본문 모드 편집기가 그림으로 받을 주소의 출처 — 이 화면이 인증해 그릴 수 있는 주소만 노드로 만든다. */
export type BodyImageSource = { accepts: (src: string | null | undefined) => boolean }

/** 게시판 그림 id 자리 — 백엔드 BoardImageService 의 본문 그림 정규식(18자리까지)과 짝. */
const BOARD_ID = String.raw`\d{1,18}(?!\d)`

/** 게시판 그림 경로 정규식 원본 `/api/v1/boards/{boardId}/images/{fileId}` — 그룹이 없어 다른 패턴에 끼워 써도 번호가 밀리지 않는다. */
export const BOARD_IMAGE_PATH_SOURCE = String.raw`/api/v1/boards/${BOARD_ID}/images/${BOARD_ID}`
const BOARD_IMAGE_PATH = new RegExp(`^${BOARD_IMAGE_PATH_SOURCE}$`)

/** 본문 모드 노드뷰가 인증 요청으로 받아도 되는 경로 모양인지(이슈·게시판) — 어느 것을 노드로 만들지는 출처의 accepts 가 정한다. */
export function isBodyImagePath(src: string): boolean {
  return isIssueImageSrc(src) || BOARD_IMAGE_PATH.test(src)
}

/** 이슈 본문 — 이 프로젝트의 이슈 이미지만. */
export function issueImageSource(projectKey: string): BodyImageSource {
  return { accepts: (src) => issueImageFileId(projectKey, src ?? undefined) !== null }
}

/** 게시글 본문 — 이 게시판의 그림만. */
export function boardImageSource(boardId: number): BodyImageSource {
  const prefix = `/api/v1/boards/${boardId}/images/`
  return {
    accepts: (src) => src != null && src.startsWith(prefix) && BOARD_IMAGE_PATH.test(src),
  }
}
