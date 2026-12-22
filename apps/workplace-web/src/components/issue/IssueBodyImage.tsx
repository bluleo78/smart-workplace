// 이슈 본문 마크다운의 이미지 렌더러(WP-199).
// 이 프로젝트의 이슈 이미지 경로만 인증 blob 으로 받아 표시한다(Bearer 토큰이라 <img src> 직접 요청은 401).
// https 외부 이미지는 그대로, 그 밖의 경로·스킴은 요청하지 않고 alt 만 보여 준다 —
// 본문 마크다운이 보는 사람의 인증으로 임의 API 를 호출하게 두지 않기 위함.
import { ImageOff } from 'lucide-react'
import { useState } from 'react'

import { issueImageFileId } from '../../api/issueImages'
import { useApiBlobUrl } from '../../hooks/queries/useApiBlobUrl'
import { AttachmentViewer } from '../viewer/AttachmentViewer'
import { issueBodyImageItem } from '../viewer/viewerItems'
import { ISSUE_BODY_IMAGE_CLASS } from './issueBodyImageClass'

export function IssueBodyImage({ projectKey, src, alt }: { projectKey: string; src?: string; alt?: string }) {
  const fileId = issueImageFileId(projectKey, src)
  if (src && fileId !== null) return <AuthBodyImage src={src} fileId={fileId} alt={alt ?? ''} />
  if (src?.startsWith('https://')) {
    return <img
        src={src}
        alt={alt ?? ''}
        referrerPolicy="no-referrer"
        loading="lazy"
        className="my-2 h-auto max-w-full rounded-md border border-border"
      />
  }
  return <span className="text-muted-foreground">{alt}</span>
}

// 이미지·미리보기 모달 클릭이 "클릭=편집 진입" 으로 번지지 않게 하는 처리는 본문 보기 래퍼(InlineEditableBody)가 맡는다 —
// 여기서 전파를 끊지 않는다.
/** 인증 blob 본문 그림 — 게시글 본문(BoardPostImage)도 같은 자리표시·확대 보기를 쓴다. src 는 호출부가 이미 판정한 경로만. */
export function AuthBodyImage({ src, fileId, alt }: { src: string; fileId: number; alt: string }) {
  const { url, isError, blob } = useApiBlobUrl(src)
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState(false)
  if (isError) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground">
        <ImageOff className="h-3.5 w-3.5" /> 이미지를 불러올 수 없음
      </span>
    )
  }
  // 로딩 자리표시 — 최종 이미지(ISSUE_BODY_IMAGE_CLASS + my-2)와 같은 폭 상한(max-w-full)·높이 상한(max-h-[480px])·여백을 쓰고
  // 16:9 종횡비 박스로 잡아, 이미지가 도착할 때 아래 내용이 밀리는 양을 줄인다(WP-2806).
  // 실제 크기를 모르는 이미지용 최소안이라 종횡비가 다르면 이동은 남는다. 모션 줄이기 설정에서는 pulse 를 끈다.
  // blob 주소가 와도 <img> 가 디코딩되기 전에는 높이가 0 이라, 자리표시를 바로 지우면 아래가 한 번 당겨졌다 다시 밀린다(쌍 시프트).
  // 그래서 <img> 는 숨겨 둔 채 먼저 불러오고(display:none 이미지도 load 가 난다), load 되는 같은 커밋에서 자리표시와 맞바꾼다.
  const placeholder = (
    <span
      role={url ? undefined : 'img'}
      aria-label={url ? undefined : alt}
      aria-hidden={url ? true : undefined}
      data-testid="issue-body-image-placeholder"
      className="block aspect-video w-full max-h-[480px] max-w-full animate-pulse rounded-md bg-muted motion-reduce:animate-none my-2"
    />
  )
  if (!url) return placeholder
  return (
    <>
      {!loaded && placeholder}
      <img
        src={url}
        alt={alt}
        className={`my-2 cursor-zoom-in ${ISSUE_BODY_IMAGE_CLASS}${loaded ? '' : ' hidden'}`}
        onLoad={() => setLoaded(true)}
        // 디코딩 실패여도 자리표시를 영원히 두지 않고 깨진 이미지로 넘긴다.
        onError={() => setLoaded(true)}
        onClick={() => setOpen(true)}
      />
      {open && (
        // 본문 이미지는 묶음 없는 단건 뷰어(‹ › 없음) — 이미 받은 blob 으로 크기·MIME 을 채운다.
        <AttachmentViewer
          items={[issueBodyImageItem({ src, fileId, alt, blob })]}
          index={0}
          onIndexChange={() => {}}
          onClose={() => setOpen(false)}
          // 본문 이미지 뷰어는 URL 에 열림 상태가 없어 링크를 복사해도 같은 화면이 열리지 않는다.
          shareable={false}
        />
      )}
    </>
  )
}
