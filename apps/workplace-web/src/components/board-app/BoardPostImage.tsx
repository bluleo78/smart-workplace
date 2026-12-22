// 게시글 본문의 그림(WP-3158) — 이 게시판의 그림만 인증 blob 으로 받는다. https 는 그대로, 그 밖의 경로는 요청하지 않고 alt 만 보인다
// (본문 마크다운이 보는 사람의 인증으로 임의 API 를 부르지 않게).
import { AuthBodyImage } from '@/components/issue/IssueBodyImage'
import { ISSUE_BODY_IMAGE_CLASS } from '@/components/issue/issueBodyImageClass'
import { boardImageSource } from '@/components/mentions/bodyImageSource'

export function BoardPostImage({ boardId, src, alt = '' }: { boardId: number; src?: string; alt?: string }) {
  if (src && boardImageSource(boardId).accepts(src)) {
    // 뷰어용 fileId 는 경로의 마지막 조각.
    return <AuthBodyImage src={src} fileId={Number(src.slice(src.lastIndexOf('/') + 1))} alt={alt} />
  }
  if (src?.startsWith('https://')) {
    return <img src={src} alt={alt} referrerPolicy="no-referrer" loading="lazy" className={`my-2 ${ISSUE_BODY_IMAGE_CLASS}`} />
  }
  return <span className="text-muted-foreground">{alt}</span>
}
