// 메일 상세 데스크톱 첨부 줄(WP-3154) — 첨부를 한 줄 칩으로 바로 보이고, 넘치는 것만 「+n개」 뒤로 접는다.
import { useId, useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { countVisibleAttachments } from '@/lib/mailAttachmentFit'
import { cn } from '@/lib/utils'
import type { EmailAttachmentMeta } from '@/types/mailMessage'

import { MailAttachmentChip, MailAttachmentChipMeasure } from './MailAttachmentChip'

// 「+n개」/「접기」 단추 모양 — 폭을 재는 복제 단추도 같은 값을 써서 어긋나지 않게 한다.
// 보이는 높이는 칩에 맞추고(li 를 채운다), 누르는 영역은 위아래로 넓혀 32px 를 채운다.
const TOGGLE_CLASS = "relative h-auto py-1 text-xs after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] pointer-coarse:min-h-11"
// 칩 사이 간격(px) — 목록의 gap-2 와 같아야 한다. 계산된 값을 읽지 못할 때(jsdom)만 쓴다.
const FALLBACK_GAP = 8

/**
 * 첨부 칩 줄.
 *
 * - 접힘: 보이지 않는 측정 줄에서 칩 폭을 재 한 줄에 들어가는 앞의 N개만 그리고, 숨은 게 있으면 「+n개」를 둔다.
 * - 펼침: 모두 줄바꿈해 보이고 같은 단추가 「접기」가 된다.
 * - 펼친 상태에서 칸이 넓어져 모두 한 줄에 들어가도 「접기」는 남긴다 — 누른 사람의 선택과 초점을 지킨다.
 * - 펼침은 그 메일 안에서만 — 부르는 쪽이 메일 id 를 key 로 주어, 다른 메일에 갔다 돌아오면 새로 그려져 접혀 있다.
 * - 칸 폭을 재지 못하면(폭 0) 전부 보인다.
 */
export function MailAttachmentStrip({
  attachments,
  onPreview,
}: {
  attachments: EmailAttachmentMeta[]
  onPreview: (a: EmailAttachmentMeta) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const listRef = useRef<HTMLUListElement>(null)
  const measureRef = useRef<HTMLUListElement>(null)
  const measureToggleRef = useRef<HTMLButtonElement>(null)
  // 접힌 한 줄에 들어가는 칩 개수 — 첫 그리기 전에 layout effect 가 바로잡아 깜박이지 않는다.
  const [fitCount, setFitCount] = useState(attachments.length)

  useLayoutEffect(() => {
    const list = listRef.current
    const probe = measureRef.current
    const toggleProbe = measureToggleRef.current
    if (!list || !probe || !toggleProbe) return
    const measure = () => {
      setFitCount(
        countVisibleAttachments({
          // offsetWidth 는 반올림 값이라 1px 를 더해 잡는다 — 줄이 넘치는 것보다 한 개 덜 보이는 편이 낫다.
          chipWidths: Array.from(probe.children, (el) => (el as HTMLElement).offsetWidth + 1),
          containerWidth: list.clientWidth,
          gap: parseFloat(getComputedStyle(list).columnGap) || FALLBACK_GAP,
          moreWidth: toggleProbe.offsetWidth + 1,
        }),
      )
    }
    measure()
    // 상세 칸 폭(list)과 칩 폭(probe — 글꼴이 늦게 실리면 바뀐다)이 달라지면 다시 센다.
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    observer.observe(probe)
    return () => observer.disconnect()
  }, [attachments])

  const hiddenCount = Math.max(0, attachments.length - fitCount)
  const shown = expanded ? attachments : attachments.slice(0, fitCount)

  const toggleExpanded = () => {
    // 펼친 동안 칸이 넓어져 숨길 게 없으면 「접기」와 함께 단추가 사라진다 — 초점이 body 로 떨어지지 않게 마지막 칩으로 옮긴다.
    if (expanded && hiddenCount === 0) {
      listRef.current?.children[attachments.length - 1]?.querySelector('button')?.focus()
    }
    setExpanded(!expanded)
  }

  return (
    // @container — 「+n개」가 있을 때 접힌 칩이 이 줄 폭을 보고 좁으면 크기를 숨긴다.
    <div className="@container relative mt-2">
      {/* 폭 재기용 복제 줄 — 높이 0 으로 잘라 화면·가로 스크롤에 영향을 주지 않는다. */}
      <div aria-hidden className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
        <ul ref={measureRef} className="flex w-max gap-2">
          {attachments.map((a) => (
            <MailAttachmentChipMeasure key={a.id} attachment={a} />
          ))}
        </ul>
        {/* 단추 폭도 잰다 — 숨은 수는 전체 수보다 클 수 없어 가장 긴 글자로 잡는다. 글자 크기를 키운 브라우저에서도 줄이 넘치지 않는다. */}
        <Button ref={measureToggleRef} type="button" variant="outline" size="sm" tabIndex={-1} className={TOGGLE_CLASS} data-measure-toggle>
          {`+${attachments.length}개`}
        </Button>
      </div>
      {/* overflow-hidden 을 두지 않는다 — 칩의 포커스 링이 잘린다. */}
      <ul
        ref={listRef}
        id={listId}
        data-testid="mail-attachments"
        // 「첨부 n개」 단추가 없어진 자리의 이름 — 보이는 개수가 아니라 전체 수를 읽어 준다.
        aria-label={`첨부 파일 ${attachments.length}개`}
        className={cn('flex gap-2', expanded ? 'flex-wrap' : 'flex-nowrap')}
      >
        {shown.map((a) => (
          <MailAttachmentChip
            key={a.id}
            attachment={a}
            onPreview={onPreview}
            variant={expanded ? 'expanded' : 'collapsed'}
            sharesRow={hiddenCount > 0}
          />
        ))}
        {(expanded || hiddenCount > 0) && (
          // 접힘·펼침이 같은 자리의 같은 요소 — 눌러도 초점이 남는다.
          <li className="flex shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={TOGGLE_CLASS}
              data-testid="mail-attachments-toggle"
              // 보이는 글자만으로는 무엇을 여닫는지 알 수 없어 이름에 「첨부」를 넣는다. 보이는 글자는 그대로 담아 음성 조작도 된다.
              aria-label={expanded ? '첨부 접기' : `+${hiddenCount}개 첨부 더 보기`}
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={toggleExpanded}
            >
              {expanded ? '접기' : `+${hiddenCount}개`}
            </Button>
          </li>
        )}
      </ul>
    </div>
  )
}
