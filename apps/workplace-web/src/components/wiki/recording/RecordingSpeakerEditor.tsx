// 화자 이름 고치기 창(WP-3232) — 직접 입력하거나 이 워크스페이스 구성원을 골라 이름과 구성원을 함께 붙인다.
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { MemberSearchPopover } from '@/pages/projects/components/MemberSearchPopover'

/** 서버 상한 — 화자 이름은 1~80자. */
const NAME_MAX = 80

/** 구성원 없이 이름만 고를 때 쓰는 빈 집합(이미 멤버 표시가 필요 없다). */
const NO_EXISTING = new Set<number>()

interface Props {
  open: boolean
  /** 화자 칸에 지금 보이는 이름 — 입력 초기값. */
  initialName: string
  pending: boolean
  onClose: () => void
  /** 저장 — userId 는 구성원을 골랐고 이름을 그대로 둔 때만 있다. */
  onSave: (v: { name: string; userId?: number }) => void
}

/** 화자 한 명의 이름 고치기. 공백만이면 저장 단추를 잠근다. */
export function RecordingSpeakerEditor({ open, initialName, pending, onClose, onSave }: Props) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-sm">
        {/* 열릴 때마다 입력 상태를 새로 시작하도록 안쪽 폼을 열림에만 마운트한다. */}
        {open && <SpeakerForm initialName={initialName} pending={pending} onClose={onClose} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  )
}

function SpeakerForm({ initialName, pending, onClose, onSave }: Omit<Props, 'open'>) {
  const [name, setName] = useState(initialName)
  // 구성원을 고른 직후의 이름과 id — 이름을 손으로 고치면 구성원 연결을 버린다(이름과 구성원이 어긋나지 않게).
  const [picked, setPicked] = useState<{ id: number; name: string } | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const trimmed = name.trim()
  const userId = picked && picked.name === name ? picked.id : undefined

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (trimmed && !pending) onSave(userId == null ? { name: trimmed } : { name: trimmed, userId })
      }}
      className="space-y-4"
    >
      <DialogHeader>
        <DialogTitle>화자 이름</DialogTitle>
        <DialogDescription>이 화자의 모든 발화에 같은 이름이 보입니다.</DialogDescription>
      </DialogHeader>
      <Input aria-label="화자 이름" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus />
      <MemberSearchPopover
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        existingMemberIds={NO_EXISTING}
        onSelect={(u) => {
          setName(u.name.slice(0, NAME_MAX))
          setPicked({ id: u.id, name: u.name.slice(0, NAME_MAX) })
          setPickerOpen(false)
        }}
        trigger={
          <Button type="button" variant="outline" size="sm">
            구성원에서 고르기
          </Button>
        }
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          취소
        </Button>
        <Button type="submit" disabled={!trimmed || pending}>
          저장
        </Button>
      </DialogFooter>
    </form>
  )
}
