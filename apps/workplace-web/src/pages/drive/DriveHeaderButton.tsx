/**
 * 드라이브 머리 줄용 접히는 단추(WP-3514) — 머리 줄(`@container/drive-header`)이 30rem(480px)보다 좁으면
 * 글자 단추가 아이콘 단추로 모양만 바뀐다.
 *
 * 왜 줄이는가: 본문이 좁아지면 AI·검색·「?」가 헤더로 들어와 글자 단추가 넘쳐 잘린다.
 * 왜 컨테이너 쿼리인가: 옆 패널의 docked 상태를 보고 JS 로 바꾸면 단추 폭이 다시 판정에 되먹임돼 깜빡인다.
 * 모양은 CSS 만으로 바꾸므로 다시 마운트가 없고, 컨테이너가 없는 곳(모바일·채널 서랍)에서는 글자 단추 그대로다.
 * 접힌 때만 마우스·키보드 초점에 이름 툴팁이 뜬다 — 툴팁은 포털이라 컨테이너 쿼리를 받지 못해, 열릴 때 글자 칸의 폭을 재서 가린다.
 */
import { Loader2, type LucideIcon } from 'lucide-react'
import { type ComponentProps, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useResetOnChange } from '@/hooks/useResetOnChange'
import { isKeyboardFocused } from '@/hooks/useRestoreFocusOnExit'
import { cn } from '@/lib/utils'

type DriveHeaderButtonProps = Omit<ComponentProps<typeof Button>, 'size' | 'children' | 'asChild'> & {
  /** 좁을 때 글자 대신 보이는 아이콘 */
  icon: LucideIcon
  /** 단추 글자 — 좁아져도 접근 이름으로 남고, 눈으로는 툴팁으로 본다 */
  label: string
  /** 처리 중 — 좁으면 글자(「업로드 중…」)가 안 보이므로 아이콘을 도는 표시로 바꿔 평소와 가린다 */
  busy?: boolean
}

/** 넓으면 글자, 좁으면 아이콘으로 보이는 size sm 단추. 나머지 props 는 Button 에 그대로 넘긴다. */
export function DriveHeaderButton({ icon: Icon, label, busy = false, className, ...props }: DriveHeaderButtonProps) {
  const labelRef = useRef<HTMLSpanElement>(null)
  // 막히거나 풀리는 순간 닫는다 — 초점을 쥔 단추가 비활성이 되면 blur 가 오지 않는 브라우저가 있어, 파일을 고르고 돌아온 뒤 툴팁이 남는다.
  const [open, setOpen] = useResetOnChange(props.disabled, false)
  // 글자 칸이 접힌(sr-only, 폭 1px) 때만 연다 — 글자가 보이면 같은 말을 되풀이하고, 단추가 화면에 없으면(폭 0) 엉뚱한 자리에 뜬다.
  const openWhenFolded = (next: boolean) => setOpen(next && labelRef.current?.offsetWidth === 1)
  // class 는 Tailwind 가 소스의 리터럴만 읽으므로 조합해 만들지 않는다.
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip open={open} onOpenChange={openWhenFolded}>
        {/* 트리거는 바깥 span — 비활성 단추는 마우스를 받지 않아(pointer-events-none) 올리는 중·보관된 공간에서 이름을 볼 수 없었다. */}
        <TooltipTrigger
          asChild
          // 파일 고르기 창을 닫을 때처럼 저절로 돌아온 초점에는 열지 않는다 — 마우스를 치워도 툴팁이 남는다.
          onFocus={(e) => {
            if (!isKeyboardFocused(e.target)) e.preventDefault()
          }}
        >
          <span className="inline-flex shrink-0">
            <Button
              type="button"
              size="sm"
              className={cn('relative @max-[30rem]/drive-header:w-8 @max-[30rem]/drive-header:px-0', className)}
              {...props}
            >
              {/* 아이콘 칸 — 이름은 아래 글자 칸이 맡아 읽기 도구에는 숨긴다. */}
              <span
                aria-hidden="true"
                className="absolute inset-0 hidden place-items-center @max-[30rem]/drive-header:grid"
              >
                {busy ? <Loader2 className="animate-spin" /> : <Icon />}
              </span>
              {/* 글자 칸 — 좁으면 화면에서만 숨기고 접근 이름으로 남긴다 */}
              <span ref={labelRef} className="@max-[30rem]/drive-header:sr-only">
                {label}
              </span>
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
