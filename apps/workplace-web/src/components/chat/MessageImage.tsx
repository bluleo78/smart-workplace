import type { SyntheticEvent } from 'react'

import { ThumbnailButton } from '@/components/chat/ThumbnailButton'
import { useAttachmentBlob } from '@/hooks/useAttachmentBlob'
import type { MessageAttachment } from '@/types/messaging'

/** 한 번 읽은 이미지의 원본 크기 — 캐시된 blob 이 사라지면 함께 버려진다. */
const naturalSizes = new WeakMap<Blob, { width: number; height: number }>()

/**
 * 썸네일이 처음 그려질 때 차지하는 크기(border-box) — 1px 테두리를 더한 원본을 max-w-xs(20rem)·max-h-64(16rem) 안으로 줄인 것과 같다.
 * 비율은 테두리를 뺀 안쪽에 적용되므로 높이도 그렇게 계산한다. img 는 width·height 속성의 비율로 높이가 정해지고, 자리표시자는 직접 준다.
 */
function fittedSize({ width, height }: { width: number; height: number }) {
  const fitted = `min(${width + 2}px, 20rem, calc((16rem - 2px) * ${width / height} + 2px))`
  return { width: fitted, height: `calc((${fitted} - 2px) * ${height / width} + 2px)` }
}

/** 이미지 첨부 인라인 썸네일. blob objectURL 사용(Bearer 인증). 누르면 통합 뷰어(WP-279 — 예전엔 새 탭 원본). */
export function MessageImage({
  channelId,
  attachment,
  onOpen,
}: {
  channelId: number
  attachment: MessageAttachment
  /** 썸네일을 눌러 뷰어를 연다. 없으면(미확정 메시지 등) 누를 수 없는 그림으로만 둔다. */
  onOpen?: () => void
}) {
  const { url, blob, error } = useAttachmentBlob(channelId, attachment.messageId, attachment.fileId)
  // 목록이 먼 행을 접었다 다시 그릴 때(WP-3282) 디코드 전에도 같은 높이를 차지하게, 알고 있는 크기를 미리 준다.
  const size = blob && naturalSizes.get(blob)
  const fitted = size ? fittedSize(size) : undefined
  const remember = (e: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth: width, naturalHeight: height } = e.currentTarget
    if (blob && width > 0 && height > 0) naturalSizes.set(blob, { width, height })
  }
  if (error)
    return <span className="text-xs text-muted-foreground">이미지를 불러올 수 없습니다</span>
  if (!url)
    return (
      <div
        className={size ? 'max-h-64 max-w-xs animate-pulse rounded-md border bg-muted' : 'h-32 w-32 animate-pulse rounded-md bg-muted'}
        style={fitted}
        data-testid={`attachment-image-loading-${attachment.fileId}`}
      />
    )
  return (
    <ThumbnailButton name={attachment.originalName} fileId={attachment.fileId} onOpen={onOpen}>
      <img
        src={url}
        alt={attachment.originalName}
        data-testid={`attachment-image-${attachment.fileId}`}
        width={size?.width}
        height={size?.height}
        style={fitted && { width: fitted.width, height: 'auto' }}
        onLoad={remember}
        className="max-h-64 max-w-xs rounded-md border object-contain"
      />
    </ThumbnailButton>
  )
}
