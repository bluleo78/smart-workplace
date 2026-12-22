// 게시판 화면 주소(WP-3158) — 링크·이동은 이 도우미로만 만든다.

/** 주소의 게시판·글 id — 숫자만으로 된 값이 아니면 null. */
export const parseBoardRouteId = (value: string) => (/^\d+$/.test(value) ? Number(value) : null)

export const boardPath = (id: number) => `/board/${id}`
export const boardWritePath = (id: number) => `/board/${id}/write`
export const boardSettingsPath = (id: number) => `/board/${id}/settings`
export const boardPostPath = (postId: number) => `/board/posts/${postId}`
export const boardPostEditPath = (postId: number) => `/board/posts/${postId}/edit`
