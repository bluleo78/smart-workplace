// 「최신 게시 버전으로 옮기기」 일괄 창(WP-2491) — 이전 버전에서 진행 중인 실행을 최신 게시 버전으로 한꺼번에 옮긴다.
// 왜: 게시해도 진행 중 실행은 시작한 버전에 남는다. 옮길 수 있는 것과 없는 것을 먼저 검사(dryRun)로 보여 주고, 확인하면 실제로 옮긴다.
// 열 때마다 새로 검사해야 목록이 낡지 않으므로 gcTime 0 의 쿼리로 부른다.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { apiErrorStatus, handleApiError } from '@/lib/api-error'
import { withEul, withRo } from '@/lib/utils'
import { invalidateWorkflowRunViews } from '@/lib/workflow'
import { type MigrateRunsItem, workflowApi } from '@/lib/workflows'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  workflowId: number
  /** 옮길 출발 버전 — null 이면 이전 버전 전체. */
  fromVersionNo: number | null
  /** 옮겨 갈 최신 게시 버전 — 0 이면 게시 버전이 없다. */
  toVersionNo: number
}

/** 실행 한 줄 — 이슈 키·제목·지금 단계, 옮길 수 없으면 까닭을 아래에 보인다. */
function RunRow({ item }: { item: MigrateRunsItem }) {
  return (
    <li data-testid={`migrate-row-${item.runId}`} className="py-1 text-sm">
      <span className="font-medium">{item.issueKey}</span> · {item.title} · {item.currentNodeName}
      {item.reasons.map((r, i) => <p key={i} className="ps-2 text-xs text-muted-foreground">{r.message}</p>)}
    </li>
  )
}

export function MigrateRunsDialog({ open, onOpenChange, workflowId, fromVersionNo, toVersionNo }: Props) {
  const queryClient = useQueryClient()
  // 옮겨 갈 버전의 기준 — 검사 응답이 오면 서버 값(prop 이 낡았을 수 있다), 응답 전에는 prop.
  // 열 때마다 새로 검사 — 캐시를 남기지 않고 재시도도 하지 않아 실패는 「다시 시도」로 알린다.
  const preview = useQuery({
    // 확인 뒤 ['workflows'] 무효화가 검사를 다시 부르지 않도록 그 밖의 키를 쓴다.
    queryKey: ['workflow-migrate-preview', workflowId, fromVersionNo, toVersionNo],
    queryFn: () => workflowApi.migrateRuns(workflowId, { fromVersionNo, dryRun: true }),
    enabled: open && toVersionNo > 0,
    gcTime: 0,
    retry: false,
  })
  const targetNo = preview.data?.toVersionNo ?? toVersionNo
  const hasTarget = targetNo > 0
  const confirm = useMutation({
    mutationFn: () => workflowApi.migrateRuns(workflowId, { fromVersionNo, dryRun: false }),
    onSuccess: (result) => {
      const failed = result.rejected.length
      // 하나도 못 옮겼으면 성공이라 하지 않는다 — 그 사이 실행이 모두 끝나거나 상태가 바뀐 경우(rejected 가 비어도 마찬가지).
      // rejected 에는 그 사이 상태가 바뀐 실행뿐 아니라 처음부터 옮길 수 없던 실행도 있어 까닭을 단정하지 않는다.
      if (result.migrated.length === 0) toast.warning('옮긴 실행이 없습니다' + (failed > 0 ? ` · ${failed}건은 옮기지 못했습니다` : ''))
      else toast.success(`실행 ${result.migrated.length}건을 버전 ${withRo(result.toVersionNo)} 옮겼습니다` + (failed > 0 ? ` · ${failed}건은 옮기지 못했습니다` : ''))
      // 한 건 옮기기와 같은 무효화 집합 — 기다리지 않고 바로 닫는다(새로 읽기는 뒤에서 돈다). 프로젝트·이슈를 몰라 전체를 고른다.
      invalidateWorkflowRunViews(queryClient, {})
      onOpenChange(false)
    },
    onError: (e) => {
      if (apiErrorStatus(e) === 403) toast.error('관리자만 옮길 수 있습니다')
      else handleApiError(e, '실행을 옮기지 못했습니다')
    },
  })
  // 검사 중에는 지난 결과를 보이지 않고 확인도 막는다 — 낡은 목록으로 옮기지 않게.
  const data = preview.isFetching ? undefined : preview.data
  const movable = data?.migrated.length ?? 0

  return (
    // 요청 중에는 바깥 클릭·Esc·닫기로 닫지 않는다 — 결과 안내와 캐시 갱신이 건너뛰어지지 않게.
    <Dialog open={open} onOpenChange={(o) => { if (!o && confirm.isPending) return; onOpenChange(o) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{fromVersionNo === null ? '이전 버전 실행 옮기기' : `버전 ${fromVersionNo} 실행 옮기기`}</DialogTitle>
          <DialogDescription>
            {hasTarget ? `지금 단계는 그대로 두고, 지시·결과는 버전 ${withEul(targetNo)} 따릅니다.` : '옮길 게시 버전이 없습니다'}
          </DialogDescription>
        </DialogHeader>
        {hasTarget && preview.isFetching && <p className="text-sm text-muted-foreground">옮길 수 있는지 검사하는 중…</p>}
        {hasTarget && !preview.isFetching && preview.isError && (
          // 403 은 다시 해도 같으므로 안내만 하고 「다시 시도」는 숨긴다.
          apiErrorStatus(preview.error) === 403 ? (
            <p role="alert" className="text-sm">관리자만 옮길 수 있습니다</p>
          ) : (
            <p role="alert" className="text-sm">
              검사하지 못했습니다. <Button variant="link" size="sm" onClick={() => void preview.refetch()}>다시 시도</Button>
            </p>
          )
        )}
        {data && (
          <div className="max-h-80 space-y-3 overflow-y-auto">
            <section>
              <h3 className="text-sm font-medium">옮길 수 있음 {data.migrated.length}건</h3>
              <ul data-testid="migrate-ok-list" className="divide-y">{data.migrated.map((i) => <RunRow key={i.runId} item={i} />)}</ul>
            </section>
            {data.rejected.length > 0 && (
              <section>
                <h3 className="text-sm font-medium">옮길 수 없음 {data.rejected.length}건</h3>
                <ul data-testid="migrate-rejected-list" className="divide-y">{data.rejected.map((i) => <RunRow key={i.runId} item={i} />)}</ul>
              </section>
            )}
            {data.remaining > 0 && (
              <p className="text-sm text-muted-foreground">
                {movable === 0
                  ? `앞의 200건이 모두 옮길 수 없는 실행이라 남은 ${data.remaining}건은 여기서 옮길 수 없습니다`
                  : `한 번에 처리하는 수를 넘어 남은 ${data.remaining}건은 이어서 다시 옮겨 주세요.`}
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={confirm.isPending} onClick={() => onOpenChange(false)}>닫기</Button>
          <Button disabled={!hasTarget || movable === 0 || confirm.isPending} onClick={() => confirm.mutate()}>{movable}건 옮기기</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
