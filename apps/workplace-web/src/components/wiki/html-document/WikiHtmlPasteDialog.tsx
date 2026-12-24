import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useSaveSession } from '@/hooks/useSaveSession'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { busyPrimaryProps, lockedFieldProps } from '@/lib/busyControl'

import { htmlDocumentTitle } from './wikiHtmlDocument'

/**
 * 「소스 붙여 넣기」 대화상자(WP-1307) — HTML 소스를 붙여 넣어 「HTML 문서」 페이지를 만든다.
 * 제목은 비워 두면 소스의 <title> 을 쓴다(그것도 없으면 빈 제목 = 「제목 없음」). 소스가 비면 만들 수 없다(빈 문서는 메뉴의 「빈 문서」).
 * onCreate 가 true 를 돌려주면(만들고 이동함) 닫는다 — 실패(413 등)면 입력을 남긴 채 열어 둔다.
 */
export function WikiHtmlPasteDialog({
  open,
  onOpenChange,
  onCreate,
  pending,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (doc: { title: string; html: string }) => Promise<boolean>
  pending: boolean
}) {
  const [title, setTitle] = useState('')
  const [html, setHtml] = useState('')
  // 열 때마다 비운다 — 지난번 입력이 남지 않게(렌더 중 갱신 패턴).
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setTitle('')
      setHtml('')
    }
  }
  const hasSource = html.trim().length > 0
  // 제목 칸 Enter 제출 — 한글 조합·자동 반복 Enter 를 거른다(WP-3427). 소스 칸(여러 줄)에는 걸지 않는다.
  const enterKey = useSingleLineEnter()
  // 저장 회차(WP-3427) — 만들기를 한 번만 시작하고, 만드는 중 취소하고 다시 연 창을 앞 만들기가 닫지 않게 한다.
  // 닫히는 애니메이션 중(open 이 false)의 제출도 begin 이 거른다.
  const { saving, begin } = useSaveSession(open)
  const submit = async () => {
    // pending — 다른 노트를 만드는 중이거나 앞 창의 만들기가 아직 도는 중이다.
    if (!hasSource || pending) return
    const attempt = begin()
    if (!attempt) return
    let ok = false
    try {
      ok = await onCreate({ title: title.trim() || htmlDocumentTitle(html) || '', html })
    } finally {
      if (!ok) attempt.release()
    }
    if (ok && attempt.isCurrent()) onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" data-testid="wiki-html-paste-dialog">
        <DialogHeader>
          <DialogTitle>HTML 소스 붙여 넣기</DialogTitle>
          <DialogDescription>붙여 넣은 HTML 을 바꾸지 않고 그대로 보관해 보여 줍니다. 5MB 까지 넣을 수 있습니다.</DialogDescription>
        </DialogHeader>
        <Input
          value={title}
          {...lockedFieldProps(saving)}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="제목(비우면 소스의 <title>)"
          aria-label="제목"
          maxLength={255}
          data-testid="wiki-html-paste-title"
          onCompositionEnd={enterKey.onCompositionEnd}
          onKeyDown={(e) => enterKey.handleEnter(e, () => void submit())}
        />
        <Textarea
          value={html}
          onChange={(e) => setHtml(e.target.value)}
          placeholder="<!doctype html>…"
          aria-label="HTML 소스"
          spellCheck={false}
          {...lockedFieldProps(saving, 'h-72 resize-y font-mono text-xs')}
          data-testid="wiki-html-paste-source"
        />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!hasSource} {...busyPrimaryProps(saving || pending)} data-testid="wiki-html-paste-create">
            만들기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
