// 메일 상세의 받는 사람 한 줄 요약(WP-3537) — 데스크톱 상세와 모바일 상세가 함께 쓴다.
// 받는사람·참조가 수십 명인 메일도 주소 목록이 답장 단추·본문을 밀어내지 않게 접고, 눌러서 전체를 편다.
import { ChevronDown } from 'lucide-react'
import { useId, useMemo, useState } from 'react'

import {
  type MailRecipient,
  parseAddressList,
  recipientDisplayFull,
  summarizeRecipients,
} from '@/lib/mailRecipients'
import { cn } from '@/lib/utils'

import type { EmailMessageDetail } from '../../types/mailMessage'

/** 수신자 줄 — 받는사람/참조/숨은참조 묶음 하나(펼친 목록의 한 행). */
function RecipientGroup({ label, people }: { label: string; people: MailRecipient[] }) {
  if (people.length === 0) return null
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">
        <ul className="flex flex-col gap-0.5">
          {people.map((p, i) => (
            // 같은 주소가 두 번 들어올 수 있어 순번을 키에 섞는다.
            <li key={`${p.address}-${i}`} className="break-all">
              {recipientDisplayFull(p)}
            </li>
          ))}
        </ul>
      </dd>
    </>
  )
}

/**
 * 수신자 한 줄 요약 「받는사람 홍길동 외 2명 · 참조 7명」 — 누르면 전체 목록을 펼치고 다시 누르면 접는다.
 * 펼침 상태를 안에 들고 있으므로, 메일이 바뀌면 호출부가 key 로 새로 그려야 한다.
 */
export function MailRecipientSummary({
  detail,
}: {
  detail: Pick<EmailMessageDetail, 'toAddresses' | 'ccAddresses' | 'bccAddresses'>
}) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const groups = useMemo(
    () => ({
      to: parseAddressList(detail.toAddresses),
      cc: parseAddressList(detail.ccAddresses),
      bcc: parseAddressList(detail.bccAddresses),
    }),
    [detail.toAddresses, detail.ccAddresses, detail.bccAddresses],
  )
  const line = summarizeRecipients(groups.to, groups.cc, groups.bcc)
  if (!line) return null
  return (
    <div className="mt-0.5">
      {/* 글자 줄은 작지만 터치에서는 탭 영역이 44px — 음수 세로 마진으로 줄 간격은 그대로 둔다(AiContent 요약 줄과 같은 방식).
          마우스에서는 위아래 4px 만 넓힌다(after) — 44px 영역은 위 보낸 사람 줄의 글자 선택을 가린다. */}
      <button
        type="button"
        data-testid="mail-recipients-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        className="relative flex min-w-0 max-w-full items-center gap-1 text-left text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] pointer-coarse:-my-3 pointer-coarse:min-h-11 pointer-coarse:w-full"
      >
        <span className="min-w-0 truncate">{line}</span>
        <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <dl
          id={listId}
          data-testid="mail-recipients-full"
          className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-md bg-muted/50 px-3 py-2 text-xs"
        >
          <RecipientGroup label="받는사람" people={groups.to} />
          <RecipientGroup label="참조" people={groups.cc} />
          <RecipientGroup label="숨은참조" people={groups.bcc} />
        </dl>
      )}
    </div>
  )
}
