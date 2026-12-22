// 메일 상세의 첨부 파일 칩(WP-280·WP-3154) — 데스크톱 한 줄 줄(MailAttachmentStrip)과 모바일 상세가 같은 칩을 쓴다.
// 폭을 재는 복제 칩(MailAttachmentChipMeasure)도 여기 둬서 모양이 서로 어긋나지 않게 한다.
import { FileTypeIcon } from '@/components/drive/FileTypeIcon'
import { mailAttachmentMime, mailAttachmentName } from '@/components/viewer/viewerItems'
import { splitName } from '@/components/viewer/viewerNav'
import { formatFileSize } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { EmailAttachmentMeta } from '@/types/mailMessage'

/** collapsed — 데스크톱 한 줄(최대 190px), expanded — 데스크톱 펼침, compact — 모바일 가로 스크롤 줄. */
type ChipVariant = 'collapsed' | 'expanded' | 'compact'

// 폭 상한은 li 에 둔다 — 버튼은 늘 max-w-full 이라 칸이 190px 보다 좁으면 함께 줄어든다(이름이 말줄임된다).
const ITEM_CLASS: Record<ChipVariant, string> = {
  collapsed: 'min-w-0 max-w-[190px]',
  // min-w-0·max-w-full — flex-wrap 줄 폭을 넘지 않아야 이름이 줄바꿈 대신 말줄임된다.
  expanded: 'min-w-0 max-w-full',
  compact: 'max-w-[14rem] shrink-0',
}

// 칩 모양 — 테두리가 바뀌는 hover 로 누를 수 있음을 알린다. 포커스 링은 공용 Button 과 같은 토큰(border-ring + ring-ring/50 3px).
const BASE_CLASS =
  'flex max-w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border bg-muted px-2 py-1 text-left text-xs outline-none transition-colors hover:border-foreground/30 hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'

// 데스크톱 칩은 26px 높이로 보이고, 누르는 영역만 위아래 4px 씩 넓혀 최소 32px 를 채운다(옆 「+n개」 단추와 같다).
// 줄 사이가 gap-2(8px)라 펼쳐 여러 줄이 돼도 이웃 줄과 겹치지 않는다.
const DESKTOP_HIT_AREA = "relative after:absolute after:-inset-y-1 after:inset-x-0 after:content-[''] pointer-coarse:min-h-11"

const CHIP_CLASS: Record<ChipVariant, string> = {
  collapsed: DESKTOP_HIT_AREA,
  expanded: cn('sm:max-w-[18rem]', DESKTOP_HIT_AREA),
  // 32px 높이로 보이고 위아래 투명 영역으로 44px 터치를 맞춘다(한 줄이라 이웃과 겹치지 않는다).
  compact: "relative h-8 after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-['']",
}

// 접힌 칩은 「+n개」와 한 줄을 나눠 쓰면 좁아진다. 꼬리(확장자)와 크기는 줄지 않아 겹치므로, 접힌 첨부가 있고(sharesRow) 줄
// (MailAttachmentStrip 의 @container)이 14rem(224px) 미만이면 크기를 먼저 뺀다 — 단추·간격 약 65px 를 빼고 남는 159px 가
// 아이콘·꼬리·크기가 함께 드는 폭(실측 131px 안팎)이다. 접힌 것이 없으면 크기가 누르지 않고 보여야 해 숨기지 않는다.
const COLLAPSED_SIZE_CLASS = '@max-[14rem]:hidden'

/** 칩 안 내용 — 형식 아이콘·이름·크기. nameTestId·sizeClassName 은 누를 수 있는 칩에만 준다(측정 복제는 늘 본래 폭). */
function ChipContent({
  attachment,
  nameTestId,
  sizeClassName,
}: {
  attachment: EmailAttachmentMeta
  nameTestId?: string
  sizeClassName?: string
}) {
  // 확장자를 잃지 않게 앞부분만 말줄임하고 꼬리(확장자 포함)는 늘 보인다 — 뷰어 제목과 같은 규칙(splitName).
  const [head, tail] = splitName(mailAttachmentName(attachment))
  return (
    <>
      <FileTypeIcon mimeType={mailAttachmentMime(attachment)} className="size-3.5" />
      {/* whitespace-pre — 잘리는 자리 끝 공백이 flex 항목 끝에서 사라지지 않게(ViewerTitle 과 같은 이유). */}
      <span className="flex min-w-0" data-testid={nameTestId}>
        <span className="min-w-0 truncate whitespace-pre">{head}</span>
        <span className="shrink-0 whitespace-pre">{tail}</span>
      </span>
      <span className={cn('shrink-0 text-muted-foreground', sizeClassName)}>{formatFileSize(attachment.sizeBytes)}</span>
    </>
  )
}

/** 첨부 칩 한 개(li) — 칩 전체가 미리보기 버튼이다(WP-280). */
export function MailAttachmentChip({
  attachment,
  onPreview,
  variant,
  sharesRow = false,
}: {
  attachment: EmailAttachmentMeta
  onPreview: (a: EmailAttachmentMeta) => void
  variant: ChipVariant
  /** 접힌 칩이 「+n개」 단추와 한 줄을 나눠 쓰는가 — 좁은 칸에서 크기를 숨길지 가른다. */
  sharesRow?: boolean
}) {
  const name = mailAttachmentName(attachment)
  return (
    <li className={ITEM_CLASS[variant]}>
      <button
        type="button"
        data-testid={`mail-attachment-open-${attachment.id}`}
        aria-label={`${name} 미리보기`}
        title={`${name} 미리보기`}
        onClick={() => onPreview(attachment)}
        className={cn(BASE_CLASS, CHIP_CLASS[variant])}
      >
        <ChipContent
          attachment={attachment}
          nameTestId={`mail-attachment-name-${attachment.id}`}
          sizeClassName={variant === 'collapsed' && sharesRow ? COLLAPSED_SIZE_CLASS : undefined}
        />
      </button>
    </li>
  )
}

/**
 * 접힌 칩의 폭을 재기 위한 복제 — 보이지 않는 측정 줄에서만 쓴다.
 * 버튼이 아니라 span 이고 testid 가 없어 초점·조회가 겹치지 않는다.
 */
export function MailAttachmentChipMeasure({ attachment }: { attachment: EmailAttachmentMeta }) {
  return (
    <li data-measure-id={attachment.id} className={cn(ITEM_CLASS.collapsed, 'shrink-0')}>
      <span className={cn(BASE_CLASS, CHIP_CLASS.collapsed)}>
        <ChipContent attachment={attachment} />
      </span>
    </li>
  )
}
