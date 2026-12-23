"use client"

import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { DialogCloseButtonContext } from "@/components/ui/dialog-close-context"
import { DialogModalContext, useAriaModal } from "@/components/ui/dialog-modal-context"
import { DialogOpenerProbe, useDialogFocusRestore } from "@/hooks/useDialogFocusRestore"
import { preventDismissOnExtensionUi } from "@/lib/browserExtensionUi"
import { cn } from "@/lib/utils"

function Dialog({
  modal = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return (
    <DialogModalContext.Provider value={modal}>
      <DialogPrimitive.Root data-slot="dialog" modal={modal} {...props} />
    </DialogModalContext.Provider>
  )
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
}) {
  // 닫힐 때 연 요소(메뉴에서 열었으면 그 메뉴 트리거)로 포커스를 되돌린다(#708).
  const focusRestore = useDialogFocusRestore(onOpenAutoFocus, onCloseAutoFocus)
  const ariaModal = useAriaModal()

  // 1Password 등 비밀번호 관리자가 body 에 주입한 자동완성 메뉴를 클릭하면 Radix 가 "바깥 클릭"으로 보고
  // 다이얼로그를 닫아 입력 중인 폼이 사라진다 — 확장 UI 상호작용은 닫힘 대상에서 제외한다(WP-96).
  const handleInteractOutside = React.useCallback(
    (event: Parameters<NonNullable<typeof onInteractOutside>>[0]) => {
      onInteractOutside?.(event)
      preventDismissOnExtensionUi(event)
    },
    [onInteractOutside]
  )

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        // 모달일 때만 aria-modal (dialog-modal-context.ts 참고)
        aria-modal={ariaModal}
        onOpenAutoFocus={focusRestore.onOpenAutoFocus}
        onCloseAutoFocus={focusRestore.onCloseAutoFocus}
        onInteractOutside={handleInteractOutside}
        // 높이 상한 + 창 안 스크롤(WP-1453): 내용이 화면보다 길면(예: 새 이슈 창에서 「AI 에게 맡기기」를 펼침) 가운데 정렬된 창의
        // 위·아래가 화면 밖으로 나가는데, Radix 가 body 스크롤을 잠가 제목 칸·만들기 버튼에 닿을 수 없었다. 좌우 여백(max-w 의 2rem)과
        // 같은 규칙으로 위아래 1rem 을 남기고(dvh — 모바일 주소창 변화에도 맞춤) 넘치면 창 안에서 스크롤한다. 안쪽 스크롤을 직접 만든
        // 창은 className 의 max-h·overflow 가 tailwind-merge 로 이 값을 덮는다.
        // 열 정의(WP-1605): 열을 정하지 않은 grid 는 암묵 트랙이 auto 라 자식의 min-content(예: 새 사이클 창의 date input 두 개가 놓인
        // 날짜 행)만큼 커져, 좁은 화면(390px)에서 본문이 창 안쪽 폭보다 넓어지고 overflow-y-auto 가 가로 스크롤바까지 만들었다.
        // minmax(0,1fr) 로 한 열을 창 안쪽 폭에 고정하면 내용이 그 안에서 줄어든다. 열을 직접 정한 창은 className 의 grid-cols 가
        // tailwind-merge 로 이 값을 덮는다.
        className={cn(
          "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid grid-cols-[minmax(0,1fr)] w-full max-w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 outline-none sm:max-w-lg",
          className
        )}
        {...props}
      >
        <DialogOpenerProbe onMount={focusRestore.captureOpener} />
        <DialogCloseButtonContext.Provider value={showCloseButton}>
          {children}
        </DialogCloseButtonContext.Provider>
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            // 클릭 영역을 size-8(32px)로 확장 — 아이콘 자체는 size-4 유지. 프로젝트 최소 클릭 타깃 32×32 충족(WP-3115, 앞서 #706 의 24px 는 못 미쳤다).
            // 아이콘 중심이 그대로 있게 top-3 right-3(= 예전 top-4 right-4 + 24px 상자 중심과 같은 자리).
            // 링은 키보드 초점(focus-visible)에만 그린다 — 마우스로 열거나 눌렀을 때는 보이지 않게(WP-3227).
            className="ring-offset-background focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-3 right-3 flex size-8 items-center justify-center rounded-xs opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">닫기</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  const hasCloseButton = React.useContext(DialogCloseButtonContext)

  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      // 닫기 단추 자리 비우기(WP-3306): 단추는 창 오른쪽에서 12px 떨어진 32px 폭인데 창 여백은 24px 이라 제목 칸과 20px 겹친다 → 24px 를 비운다.
      // sm 미만은 머리가 가운데 정렬이라 양쪽을 같이 비워 중심을 지키고, sm 이상(왼쪽 정렬)은 왼쪽을 되돌린다.
      // 모든 폭에서 왼쪽 정렬인 제목·flex 제목은 창이 pl-0 을, 머리가 이미 단추 자리를 비운 창은 p-0 을 준다.
      // 창 여백을 p-6 보다 줄인 창에 길어질 수 있는 제목을 넣으면 여기 여백도 그만큼 늘려야 한다.
      // 띄어쓰기 없는 긴 이름도 창 밖으로 넘치지 않게 줄바꿈(wrap-anywhere)은 늘 켠다.
      // 줄 높이는 디자인 문서 `heading-card` 와 같다 — 긴 이름이 여러 줄로 접혀도 붙지 않게(WP-3334).
      className={cn(
        "text-lg leading-7 font-semibold wrap-anywhere",
        hasCloseButton && "px-6 sm:pl-0",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
