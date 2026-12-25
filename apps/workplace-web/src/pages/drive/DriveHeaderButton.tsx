/**
 * 드라이브 머리 줄용 접히는 단추(WP-3514) — 머리 줄(`@container/drive-header`)이 30rem(480px)보다 좁으면
 * 글자 단추가 아이콘 단추로 모양만 바뀐다.
 *
 * 왜 줄이는가: 본문이 좁아지면 AI·검색·「?」가 헤더로 들어와 글자 단추가 넘쳐 잘린다.
 * 왜 컨테이너 쿼리인가: 옆 패널의 docked 상태를 보고 JS 로 바꾸면 단추 폭이 다시 판정에 되먹임돼 깜빡인다.
 * CSS 만으로 바꾸므로 상태·다시 마운트가 없고, 컨테이너가 없는 곳(모바일·채널 서랍)에서는 글자 단추 그대로다.
 */
import { Loader2, type LucideIcon } from 'lucide-react'
import type { ComponentProps } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

type DriveHeaderButtonProps = Omit<ComponentProps<typeof Button>, 'size' | 'children' | 'asChild'> & {
  /** 좁을 때 글자 대신 보이는 아이콘 */
  icon: LucideIcon
  /** 단추 글자 — 좁아져도 접근 이름으로 남고, 마우스 사용자는 title 로 본다 */
  label: string
  /** 처리 중 — 좁으면 글자(「업로드 중…」)가 안 보이므로 아이콘을 도는 표시로 바꿔 평소와 가린다 */
  busy?: boolean
}

/** 넓으면 글자, 좁으면 아이콘으로 보이는 size sm 단추. 나머지 props 는 Button 에 그대로 넘긴다. */
export function DriveHeaderButton({ icon: Icon, label, busy = false, className, ...props }: DriveHeaderButtonProps) {
  // class 는 Tailwind 가 소스의 리터럴만 읽으므로 조합해 만들지 않는다.
  return (
    <Button
      type="button"
      size="sm"
      className={cn('relative @max-[30rem]/drive-header:w-8 @max-[30rem]/drive-header:px-0', className)}
      {...props}
    >
      {/* 아이콘 칸 — 단추 전체를 덮어 title 이 어디서나 뜬다. 이름은 아래 글자 칸이 맡아 읽기 도구에는 숨긴다. */}
      <span
        aria-hidden="true"
        title={label}
        className="absolute inset-0 hidden place-items-center @max-[30rem]/drive-header:grid"
      >
        {busy ? <Loader2 className="animate-spin" /> : <Icon />}
      </span>
      {/* 글자 칸 — 좁으면 화면에서만 숨기고 접근 이름으로 남긴다 */}
      <span className="@max-[30rem]/drive-header:sr-only">{label}</span>
    </Button>
  )
}
