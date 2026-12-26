// 구성원이 아닌 공개 채널의 본문(WP-3635) — 메시지·입력창 대신 참여 안내와 「참여」 단추를 보인다.
import { Hash } from 'lucide-react'

import { emptyStateIconClass } from '@/components/layout/empty-state'
import { Button } from '@/components/ui/button'
import { useJoinChannel } from '@/hooks/queries/useJoinChannel'
import { busyPrimaryProps } from '@/lib/busyControl'

import { ChatEmptyState } from './ChatEmptyState'

interface ChannelJoinNoticeProps {
  channelId: number
  /** 참여에 성공한 뒤 부른다. */
  onJoined?: () => void
}

export function ChannelJoinNotice({ channelId, onJoined }: ChannelJoinNoticeProps) {
  const join = useJoinChannel()

  const onJoin = () => {
    if (join.isPending) return
    // mutate 의 onSuccess 는 이 안내가 먼저 사라지면(실시간 이벤트로 상세가 응답보다 먼저 바뀜) 불리지 않아 mutateAsync 로 잇는다. 실패 토스트는 훅이 띄운다.
    void join.mutateAsync(channelId).then(() => onJoined?.(), () => {})
  }

  return (
    <div
      role="status"
      data-testid="channel-join-notice"
      className="flex min-h-0 flex-1 flex-col items-center justify-center"
    >
      <ChatEmptyState
        icon={<Hash className={emptyStateIconClass} aria-hidden />}
        title="참여 중인 채널이 아닙니다"
        description="참여하면 대화를 보고 메시지를 보낼 수 있습니다."
        action={
          <Button
            type="button"
            size="sm"
            data-testid="channel-join-notice-btn"
            onClick={onJoin}
            // disabled 로 끄면 키보드로 누른 뒤 실패했을 때 초점을 잃는다 — 보내는 동안의 누르기는 onJoin 이 무시한다.
            {...busyPrimaryProps(join.isPending)}
          >
            참여
          </Button>
        }
      />
    </div>
  )
}
