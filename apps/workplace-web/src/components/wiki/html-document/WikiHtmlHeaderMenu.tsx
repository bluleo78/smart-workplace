import { Check, MoreHorizontal } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { Switch } from '@/components/ui/switch'

/** 「페이지 메뉴」 항목 하나 — 좁은 머리 줄에서 빠진 단추를 대신하므로 testid·막힘·동작은 그 단추와 같은 값을 받는다. */
export interface HtmlHeaderMenuItem {
  key: string
  label: string
  icon: ReactNode
  onSelect: () => void
  disabled?: boolean
  /** 막힌 까닭 — 터치엔 title 이 없어 항목 안 작은 글자로 보인다. */
  reason?: string
  /** 'radio'·'switch' 의 지금 상태. */
  checked?: boolean
  /** radio = 여럿 중 하나(보기 방식), switch = 켜고 끄기(수정 잠금), 생략 = 한 번 실행. */
  kind?: 'action' | 'radio' | 'switch'
  testId: string
}

const ITEM_ROLE = { action: 'menuitem', radio: 'menuitemradio', switch: 'menuitemcheckbox' } as const

/**
 * 좁은 「HTML 문서」 머리 줄의 「페이지 메뉴」(WP-3644) — 머리 줄에 둘 수 없는 단추를 담는다. 종류가 바뀌는 곳에 구분선을 둔다.
 * 「수정 잠금」(switch)은 노트 메뉴와 같이 눌러도 메뉴를 닫지 않고, 나머지는 메뉴가 닫힌 뒤에 실행한다(창·파일 고르기가 메뉴의 초점 복귀와 겹치지 않게).
 */
export function WikiHtmlHeaderMenu({ items }: { items: HtmlHeaderMenuItem[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="페이지 메뉴"
        data-testid="wiki-html-menu"
        // 머리 줄의 다른 단추(size="sm")와 같은 32px, 터치에선 44px.
        className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-11"
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {items.map((item, i) => {
          const kind = item.kind ?? 'action'
          return (
            <Fragment key={item.key}>
              {i > 0 && (items[i - 1].kind ?? 'action') !== kind && <DropdownMenuSeparator />}
              <DropdownMenuItem
                role={ITEM_ROLE[kind]}
                aria-checked={kind === 'action' ? undefined : (item.checked ?? false)}
                aria-description={item.reason}
                disabled={item.disabled}
                onSelect={(e) => {
                  if (kind === 'switch') {
                    e.preventDefault()
                    item.onSelect()
                  } else setTimeout(item.onSelect, 0)
                }}
                data-testid={item.testId}
              >
                {/* 아이콘이 없는 항목(보기·소스)도 자리는 둬 글자 시작을 맞춘다. */}
                <span className="mr-2 flex size-4 shrink-0 [&_svg]:size-4" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span>{item.label}</span>
                  {item.reason && <span className="text-xs text-muted-foreground">{item.reason}</span>}
                </span>
                {/* 상태는 역할·aria-checked 가 알린다 — 스위치·체크는 보이기만 하는 장식이다. */}
                {kind === 'switch' && <Switch size="sm" checked={item.checked} tabIndex={-1} aria-hidden="true" className="pointer-events-none ml-auto" />}
                {kind === 'radio' && item.checked && <Check className="ml-auto size-4" aria-hidden="true" />}
              </DropdownMenuItem>
            </Fragment>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
