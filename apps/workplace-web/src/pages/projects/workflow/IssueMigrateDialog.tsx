// 이슈 카드의 「최신 게시 버전으로 옮기기」 한 건 창(WP-2491) — 진행 중 실행 하나를 최신 게시 버전으로 옮긴다.
// 왜: 게시해도 진행 중 실행은 시작한 버전에 남는다. 열 때 먼저 검사(dryRun)로 옮길 수 있는지 보이고, 확인하면 실제로 옮긴다.
// 열 때 받은 revision 으로 보내므로 그 사이 실행이 움직이면 STALE — 「다시 불러오기」로 새 revision 을 받아 다시 검사한다.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { apiErrorStatus, extractApiErrorCode } from '@/lib/api-error'
import { withEul, withRo } from '@/lib/utils'
import { migrationReasonsOf, useMigrateIssueWorkflow } from '@/lib/workflow'
import type { MigrationReason } from '@/lib/workflows'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  issueId: number
  projectKey: string
  /** 창을 열 때의 run.revision — 호출자가 고정해 넘긴다. STALE 뒤에는 onReload 가 준 새 값으로 바꿔 다시 검사한다. */
  revision: number
  /** 옮겨 갈 최신 게시 버전 */
  toVersionNo: number
  /** 지금 단계 이름 */
  currentNodeName: string
  /** 옮김 성공·이미 최신 — 호출자가 상세·목록을 새로 읽는다. */
  onDone: () => void
  /** STALE 뒤 「다시 불러오기」 — 이슈 실행을 새로 읽고 새 revision 을 돌려준다(읽기 실패면 undefined). 같은 revision 이어도 오류로 본다. */
  onReload?: () => Promise<number | undefined>
}

type Phase =
  | { kind: 'checking' }
  | { kind: 'ok' }
  | { kind: 'rejected'; reasons: MigrationReason[] }
  | { kind: 'stale' }
  // 안내 한 줄 — refresh: 카드의 버전 줄이 낡은 경우(이미 최신·진행 중 아님)라 호출자가 새로 읽어야 하는가
  | { kind: 'notice'; text: string; refresh: boolean }
  // retry: 다시 시도가 검사부터('check')인지 다시 불러오기부터('reload')인지
  | { kind: 'error'; text: string; retry: 'check' | 'reload' }

/** 카드의 버전 줄이 낡은 경우(이미 최신·진행 중 아님) — 호출자가 새로 읽어 줄이 사라지게 한다. */
function isStaleLine(p: Phase): boolean {
  return p.kind === 'notice' && p.refresh
}

/** 오류를 화면 상태로 — 코드·상태별 분기(STALE·이미 최신·진행 중 아님·관리자 아님·그 밖). */
function phaseOfError(e: unknown, fallbackText: string): Phase {
  const reasons = migrationReasonsOf(e)
  if (reasons) return { kind: 'rejected', reasons }
  const code = extractApiErrorCode(e)
  if (code === 'WORKFLOW_STALE') return { kind: 'stale' }
  if (code === 'WORKFLOW_ALREADY_LATEST') return { kind: 'notice', text: '이미 최신 버전입니다', refresh: true }
  if (code === 'WORKFLOW_NOT_ACTIVE') return { kind: 'notice', text: '진행 중인 실행이 아닙니다', refresh: true }
  if (apiErrorStatus(e) === 403) return { kind: 'notice', text: '관리자만 옮길 수 있습니다', refresh: false }
  return { kind: 'error', text: fallbackText, retry: 'check' }
}

/** 검사·옮기기 응답에서 읽은 최신 값 — prop 은 창을 연 때의 값이라 그 사이 바뀌었을 수 있다. */
interface Seen {
  toVersionNo: number
  nodeName: string | null
}

export function IssueMigrateDialog({ open, onOpenChange, issueId, projectKey, toVersionNo: propVersionNo, ...rest }: Props) {
  const migrate = useMigrateIssueWorkflow(issueId, projectKey)
  // 응답이 오면 서버 값, 응답 전에는 prop — 제목·설명·토스트가 낡은 버전 번호를 쓰지 않게. 닫으면 비워 다시 열 때 prop 부터 시작한다.
  const [seen, setSeen] = useState<Seen | null>(null)
  useEffect(() => { if (!open) setSeen(null) }, [open])
  const toVersionNo = seen?.toVersionNo ?? propVersionNo
  const realPending = migrate.isPending && migrate.variables?.dryRun === false
  return (
    // 실제 옮기기(dryRun:false) 요청 중에만 바깥 클릭·Esc·닫기로 닫지 않는다 — 결과 안내와 새로 읽기가 건너뛰어지지 않게.
    // 검사(dryRun) 중에는 읽기뿐이라 닫을 수 있다.
    <Dialog open={open} onOpenChange={(o) => { if (!o && realPending) return; onOpenChange(o) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`버전 ${withRo(toVersionNo)} 옮기기`}</DialogTitle>
          <DialogDescription>{`지금 단계는 그대로 두고, 지시·결과는 버전 ${withEul(toVersionNo)} 따릅니다.`}</DialogDescription>
        </DialogHeader>
        {/* 본문은 열렸을 때만 마운트 — 닫았다 열면 상태가 처음으로 돌아가 열 때마다 새로 검사한다. */}
        <MigrateBody {...rest} toVersionNo={toVersionNo} seenNodeName={seen?.nodeName ?? null} onSeen={setSeen} migrate={migrate} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function MigrateBody({
  revision, toVersionNo, currentNodeName, seenNodeName, onSeen, onDone, onReload, migrate, onClose,
}: Pick<Props, 'revision' | 'toVersionNo' | 'currentNodeName' | 'onDone' | 'onReload'> & {
  /** 응답에서 읽은 지금 단계 이름(없으면 null → prop). */
  seenNodeName: string | null
  onSeen: (s: Seen) => void
  migrate: ReturnType<typeof useMigrateIssueWorkflow>
  onClose: () => void
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })
  // 검사에 쓰는 revision — 처음엔 연 순간 값, 「다시 불러오기」 뒤엔 새 값. attempt 는 같은 revision 으로 다시 검사할 때(다시 시도) 올린다.
  const [rev, setRev] = useState(revision)
  const [attempt, setAttempt] = useState(0)
  const { mutateAsync } = migrate

  // 오류 상태를 화면에 반영 — 이미 최신·진행 중 아님이면 카드의 버전 줄이 사라지도록 새로 읽게 한다(창은 카드가 계속 렌더해 안내가 남는다).
  const applyPhase = (next: Phase) => {
    setPhase(next)
    if (isStaleLine(next)) onDone()
  }

  // 검사(dryRun) — rev·attempt 가 바뀔 때마다 한 번. 늦게 도착한 옛 응답은 버린다.
  useEffect(() => {
    let cancelled = false
    mutateAsync({ expectedRevision: rev, dryRun: true }).then(
      (r) => {
        if (cancelled) return
        onSeen({ toVersionNo: r.toVersionNo, nodeName: r.workflow.currentNode?.name ?? null })
        setPhase({ kind: 'ok' })
      },
      (e) => {
        if (cancelled) return
        applyPhase(phaseOfError(e, '옮길 수 있는지 확인하지 못했습니다'))
      },
    )
    return () => { cancelled = true }
    // onDone 은 부모가 매 렌더 새로 만들 수 있어 deps 에 두지 않는다 — 검사는 rev·attempt 로만 다시 돈다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, attempt, mutateAsync])

  async function confirm() {
    let done
    try {
      done = await mutateAsync({ expectedRevision: rev, dryRun: false })
    } catch (e) {
      applyPhase(phaseOfError(e, '옮기지 못했습니다'))
      return
    }
    // 성공 토스트도 응답의 버전 번호로 — 검사 뒤 새 버전이 게시됐을 수 있다.
    toast.success(`버전 ${withRo(done.toVersionNo)} 옮겼습니다`)
    onDone()
    onClose()
  }

  async function reload() {
    setPhase({ kind: 'checking' })
    // 새로 읽기가 실패하거나(react-query refetch 는 throw 하지 않고 undefined 를 주게 한다) 같은 revision 이면 다시 검사해도 STALE 만 되풀이된다 — 오류로 멈춘다.
    let next: number | undefined
    try {
      next = await onReload?.()
    } catch {
      next = undefined
    }
    if (next === undefined || next === rev) {
      setPhase({ kind: 'error', text: '다시 불러오지 못했습니다', retry: 'reload' })
      return
    }
    setRev(next)
    setAttempt((a) => a + 1)
  }

  return (
    <>
      <div className="space-y-2 text-sm">
        {phase.kind === 'checking' && <p className="text-muted-foreground">옮길 수 있는지 검사하는 중…</p>}
        {phase.kind === 'ok' && (
          <>
            <p className="font-medium">{`지금 단계 「${seenNodeName ?? currentNodeName}」`}</p>
            <p className="text-muted-foreground">{`바뀌는 것: 지시·결과·다음 담당이 버전 ${withEul(toVersionNo)} 따릅니다`}</p>
          </>
        )}
        {phase.kind === 'rejected' && (
          <ul aria-label="옮길 수 없는 까닭" className="list-disc space-y-1 ps-4">
            {phase.reasons.map((r, i) => <li key={i}>{r.message}</li>)}
          </ul>
        )}
        {phase.kind === 'stale' && <p role="alert">실행이 바뀌었습니다 — 다시 불러오기</p>}
        {phase.kind === 'notice' && <p role="alert">{phase.text}</p>}
        {phase.kind === 'error' && <p role="alert">{phase.text}</p>}
      </div>
      <DialogFooter>
        {phase.kind === 'ok' || phase.kind === 'checking' ? (
          <>
            <Button type="button" variant="outline" disabled={migrate.isPending && phase.kind === 'ok'} onClick={onClose}>취소</Button>
            <Button type="button" disabled={phase.kind !== 'ok' || migrate.isPending} onClick={() => void confirm()}>옮기기</Button>
          </>
        ) : phase.kind === 'stale' ? (
          <>
            <Button type="button" variant="outline" onClick={onClose}>닫기</Button>
            <Button type="button" onClick={() => void reload()}>다시 불러오기</Button>
          </>
        ) : phase.kind === 'error' ? (
          <>
            <Button type="button" variant="outline" onClick={onClose}>닫기</Button>
            <Button type="button" onClick={() => { if (phase.retry === 'reload') void reload(); else { setPhase({ kind: 'checking' }); setAttempt((a) => a + 1) } }}>다시 시도</Button>
          </>
        ) : (
          <Button type="button" variant="outline" onClick={onClose}>닫기</Button>
        )}
      </DialogFooter>
    </>
  )
}
