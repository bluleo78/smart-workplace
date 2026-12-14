// AI 작업 화면 보기(WP-1277) — 관리자가 Works 가 띄운 AI 의 tmux 화면을 브라우저 터미널(xterm.js)로 본다. 거의 전체 화면 창(시안 A).
// 기본은 보기 전용, 「입력 허용」은 확인 창 뒤 키가 그대로 AI 터미널로 간다(입력은 서버가 감사 기록). 연결: 세션 열기(POST) → ticket 으로 WebSocket.
import '@xterm/xterm/css/xterm.css';

import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { AlertTriangle, RotateCw, X } from 'lucide-react';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { agentScreenSocketUrl, createAgentScreenSession } from '@/api/agentRuntime';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useIsMobile } from '@/hooks/useIsMobile';
import {
  activeScreenWindow,
  type AgentScreenFrame,
  type AgentScreenState,
  AUTO_PICK_DONE,
  AUTO_PICK_START,
  type AutoPickStep,
  INITIAL_SCREEN_STATE,
  nextAutoPick,
  parseScreenFrame,
  reduceScreen,
  screenSocketClosed,
  type ScreenTab,
  screenTabs,
  selectedScreenTab,
} from '@/lib/agentScreen';
import { extractApiError } from '@/lib/api-error';
import { HIDE_SCROLLBAR } from '@/lib/scrollStyles';
import { cn } from '@/lib/utils';

/** 소켓 열기 — 테스트·시제품에서 가짜로 바꿔 끼운다. */
export type OpenScreenSocket = (url: string) => WebSocket;

/** workingKeys 기본값 — 모듈 한 곳에 두어 렌더마다 새 배열이 되지 않게 한다. */
const NO_WORKING_KEYS: readonly string[] = [];

/** 기본 소켓 열기 — 모듈 한 곳에 두어야 렌더마다 새 함수가 되지 않는다(연결 effect 의 의존성이라 바뀌면 다시 연결한다). */
const openBrowserSocket: OpenScreenSocket = (url) => new WebSocket(url);

type Action = { kind: 'frame'; frame: AgentScreenFrame } | { kind: 'closed' } | { kind: 'reset' } | { kind: 'failed'; reason: string };

function reducer(state: AgentScreenState, a: Action): AgentScreenState {
  if (a.kind === 'frame') return reduceScreen(state, a.frame);
  if (a.kind === 'closed') return screenSocketClosed(state);
  if (a.kind === 'failed') return { ...INITIAL_SCREEN_STATE, phase: 'ended', reason: a.reason };
  return INITIAL_SCREEN_STATE;
}

/** 상태 알약 — 연결 중(회색 점) / 연결됨(초록 점, 글자는 보기 전용·입력 중) / 끊김(빨간 점). 한 개로 합쳐 머리를 한 줄에 둔다. */
function screenStatusPill(phase: AgentScreenState['phase'], inputOn: boolean): { label: string; dot: string } {
  if (phase === 'attached') return { label: inputOn ? '입력 중' : '보기 전용', dot: 'bg-success' };
  if (phase === 'ended') return { label: '끊김', dot: 'bg-destructive' };
  return { label: '연결 중', dot: 'bg-muted-foreground' };
}

/** 탭 한 개의 키 — 칸 탭은 칸 id, 창 탭은 창 index. */
const tabKey = (t: ScreenTab) => (t.kind === 'pane' ? `p${t.paneId}` : `w${t.windowIndex}`);

export function AgentScreenDialog({
  agentUserId,
  agentName,
  open,
  onOpenChange,
  workingKeys = NO_WORKING_KEYS,
  openSocket = openBrowserSocket,
}: {
  agentUserId: number;
  agentName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 일하는 칸의 key(프로젝트 키) — 탭에서 앞에 두고 초록 점을 붙이며, 처음 열 때 그 칸을 고른다. */
  workingKeys?: readonly string[];
  openSocket?: OpenScreenSocket;
}) {
  const isMobile = useIsMobile();
  const [state, dispatch] = useReducer(reducer, INITIAL_SCREEN_STATE);
  const [confirmInput, setConfirmInput] = useState(false);
  // 다시 연결할 때마다 올려 소켓·터미널을 새로 만든다.
  const [attempt, setAttempt] = useState(0);
  // 터미널 자리 — Radix Dialog 는 포털 안 내용을 다음 렌더에 그리므로 ref 가 아니라 상태로 받아, 자리가 생긴 뒤에 연결한다.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  // 이번 연결의 자동 칸 고르기 단계(nextAutoPick) — done 뒤에는 고르지 않아야 관리자가 고른 칸이 주기로 오는 panes 에 끌려가지 않는다.
  const autoPickRef = useRef<AutoPickStep>(AUTO_PICK_START);
  // 옛 runner 전용 — 창 번호 있는 칸 목록(paneWindowKnown)을 받은 연결은 pane 프레임에 window 를 실어 한 번에 보내므로 쓰지 않는다.
  // 다른 창의 칸 탭을 눌러 window 를 보낸 뒤 그 창이 지금 창이 되기를 기다리는 칸 — 옛 runner 는 exec 를 순서 없이 돌려 window·pane 을 연달아 보내면 pane 이 옛 창에서 실패할 수 있다.
  const pendingPaneRef = useRef<{ windowIndex: number; paneId: string } | null>(null);

  const send = useCallback((o: unknown) => {
    const ws = socketRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o));
  }, []);

  // 연결 — 열려 있는 동안 한 번(다시 연결이면 새로). 닫히면 소켓·터미널을 정리한다.
  useEffect(() => {
    if (!open || !host) return;
    let disposed = false;
    autoPickRef.current = AUTO_PICK_START;
    pendingPaneRef.current = null;
    dispatch({ kind: 'reset' });
    const term = new Terminal({ fontSize: 13, convertEol: false, cursorBlink: false, disableStdin: false, scrollback: 0 });
    termRef.current = term;
    term.open(host);
    // 키 입력은 바이트로 보낸다 — 보기 전용이어도 보내지만 서버가 버린다(서버 판정이 기준).
    const keys = term.onData((d) => {
      const ws = socketRef.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(d));
    });
    createAgentScreenSession(agentUserId)
      .then((s) => {
        if (disposed) return;
        const ws = openSocket(agentScreenSocketUrl(s.ticket));
        ws.binaryType = 'arraybuffer';
        socketRef.current = ws;
        ws.onmessage = (e: MessageEvent) => {
          if (typeof e.data === 'string') {
            const frame = parseScreenFrame(e.data);
            if (frame) dispatch({ kind: 'frame', frame });
          } else {
            term.write(new Uint8Array(e.data as ArrayBuffer));
          }
        };
        ws.onclose = () => !disposed && dispatch({ kind: 'closed' });
      })
      .catch((e: unknown) => !disposed && dispatch({ kind: 'failed', reason: extractApiError(e, '작업 화면을 열지 못했어요') }));
    return () => {
      disposed = true;
      keys.dispose();
      socketRef.current?.close();
      socketRef.current = null;
      term.dispose();
      termRef.current = null;
    };
  }, [open, host, attempt, agentUserId, openSocket]);

  // 창 크기에 터미널을 맞추고 tmux 클라이언트 크기로 알린다 — 보는 동안 AI 창이 이 크기를 따른다(13px 글자로 읽히게).
  const current = activeScreenWindow(state.windows);
  useEffect(() => {
    const term = termRef.current;
    if (!term || !host) return;
    const fit = new FitAddon();
    term.loadAddon(fit);
    const apply = () => {
      fit.fit();
      send({ type: 'resize', cols: term.cols, rows: term.rows });
    };
    apply();
    const ro = new ResizeObserver(() => apply());
    ro.observe(host);
    return () => {
      ro.disconnect();
      fit.dispose();
    };
  }, [host, attempt, state.phase, send]);

  const inputOn = state.input && state.phase === 'attached';
  const pill = screenStatusPill(state.phase, inputOn);
  const tabs = screenTabs(state, workingKeys);
  const selected = selectedScreenTab(tabs, state);

  // 자동 칸 고르기 — 지금 창의 칸 목록·일하는 칸·입력 상태가 바뀔 때마다 한 걸음(nextAutoPick). 일하는 칸(없으면 첫 칸)을 고르고,
  // 쉬는 중에 열었으면 일하는 칸이 처음 생길 때 한 번 다시 고른다.
  // active 는 tmux 의 포커스 칸일 뿐 확대 여부가 아니라 active 여부와 상관없이 보낸다(runner 의 zoom_pane 은 다시 불러도 안전하고 한 칸 창은 확대하지 않는다).
  // 끝난 상태의 옛 칸 목록(다시 연결 직전)으로는 하지 않는다 — 새 연결의 목록을 기다린다.
  useEffect(() => {
    if (state.phase === 'ended' || !current) return;
    const { next, paneId } = nextAutoPick(autoPickRef.current, state.panesByWindow[current.index], workingKeys, state.input);
    autoPickRef.current = next;
    if (paneId) send({ type: 'pane', id: paneId });
  }, [state.phase, state.panesByWindow, state.input, current, workingKeys, send]);

  // 대기 중인 칸 고르기(옛 runner 호환) — windows 프레임으로 그 창이 지금 창이 되면 그때 pane 을 한 번 보내고 대기를 비운다.
  useEffect(() => {
    const pending = pendingPaneRef.current;
    if (!pending || state.phase === 'ended' || current?.index !== pending.windowIndex) return;
    pendingPaneRef.current = null;
    send({ type: 'pane', id: pending.paneId });
  }, [state.phase, current, send]);

  /**
   * 탭 누름 — 같은 창 칸 탭은 pane 만, 창 탭은 창만 옮긴다.
   * 다른 창 칸 탭은 창 번호를 아는 연결이면 window 를 실은 pane 하나로 끝낸다(runner 가 창을 옮긴 뒤 칸을 확대한다).
   * 옛 runner 는 window 만 보내고 칸은 그 창이 지금 창이 된 뒤에 고른다(순서 보장). 새로 누른 탭이 이전 대기를 이긴다.
   */
  const selectTab = (t: ScreenTab) => {
    // 관리자가 고른 뒤에는 자동 고르기를 멈춘다 — 일하는 칸이 나중에 생겨도, 처음 보는 창으로 옮겨도 고른 칸을 끌어가지 않는다.
    autoPickRef.current = AUTO_PICK_DONE;
    pendingPaneRef.current = null;
    if (t.kind === 'pane') {
      if (t.windowIndex === current?.index) {
        send({ type: 'pane', id: t.paneId });
        return;
      }
      if (state.paneWindowKnown) {
        send({ type: 'pane', id: t.paneId, window: t.windowIndex });
        return;
      }
      // 옛 runner 호환 — window 프레임 뒤 그 창이 지금 창이 되면 pane 을 보낸다
      pendingPaneRef.current = { windowIndex: t.windowIndex, paneId: t.paneId };
    }
    send({ type: 'window', index: t.windowIndex });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'flex flex-col gap-0 overflow-hidden p-0',
          // 모바일은 화면 전체(주소창 높이 변화에 맞는 dvh — 기본 창의 max-h(100dvh-2rem)를 max-h-dvh 로 덮어야 위아래 여백 없이 찬다), 데스크톱은 거의 전체 화면 창
          isMobile ? 'h-dvh max-h-dvh w-full max-w-full rounded-none border-0 sm:max-w-full' : 'h-[92vh] max-w-[calc(100%-1rem)] sm:max-w-[min(96vw,1600px)]',
        )}
        showCloseButton={false}
        data-testid="agent-screen-dialog"
        // 도움말은 「AI 의 작업 화면을 본다」 절(WP-1507).
        data-help="agent.status.screen"
        // 터미널이 키(Esc 포함)를 받아야 한다 — 입력 중에는 Esc 로 창이 닫히지 않게.
        onEscapeKeyDown={(e) => inputOn && e.preventDefault()}
      >
        {/* 머리는 한 줄 — 제목(줄어듦) · 상태 알약 · 입력 허용 · 닫기. 창 탭은 아래 탭 줄로 뺐다. */}
        <div className="flex flex-nowrap items-center gap-2 border-b px-3 py-2">
          <DialogTitle className="min-w-0 truncate text-sm font-semibold">{isMobile ? agentName : `작업 화면 · ${agentName}`}</DialogTitle>
          <DialogDescription className="sr-only">AI 의 작업 칸과 알림 칸을 실시간으로 봅니다.</DialogDescription>
          <span className="flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs text-muted-foreground" data-testid="agent-screen-status">
            <span className={cn('size-1.5 rounded-full', pill.dot)} data-testid="agent-screen-status-dot" aria-hidden />
            {pill.label}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {!isMobile && state.phase === 'attached' && state.inputAllowed && !inputOn && (
              <Button size="sm" variant="outline" onClick={() => setConfirmInput(true)} data-testid="agent-screen-input-on">
                입력 허용
              </Button>
            )}
            <Button size="icon-sm" variant="ghost" aria-label="닫기" onClick={() => onOpenChange(false)}>
              <X aria-hidden />
            </Button>
          </div>
        </div>

        {/* 탭 줄 — 칸 탭(프로젝트 키)과 창 탭(알림 등). 일하는 칸은 앞에 두고 초록 점을 붙인다. 좁으면 가로로 민다.
            탭이 하나뿐이면(창 하나뿐인 옛 이미지) 누를 것이 없어 줄을 감춘다. */}
        {tabs.length > 1 && (
          <div className={cn('flex shrink-0 gap-1 overflow-x-auto border-b px-3', HIDE_SCROLLBAR)} role="tablist" aria-label="화면">
            {tabs.map((t) => {
              const isSelected = t === selected; // selectedScreenTab 은 같은 tabs 배열의 원소를 돌려준다
              return (
                <button
                  key={tabKey(t)}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  title={t.kind === 'pane' && t.working ? '작업 중' : undefined}
                  className={cn(
                    'flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isSelected ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                  onClick={() => selectTab(t)}
                >
                  {t.kind === 'pane' && t.working && <span className="size-1.5 rounded-full bg-success" data-working aria-hidden />}
                  {t.label}
                </button>
              );
            })}
          </div>
        )}

        {inputOn && (
          <div className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning-subtle px-4 py-2 text-xs text-foreground" data-testid="agent-screen-input-band">
            <AlertTriangle className="size-3.5 shrink-0 text-warning-text" aria-hidden />
            <span className="flex-1">입력 중 — 치는 키가 AI 화면에 그대로 갑니다. 입력은 기록됩니다.</span>
            <Button size="xs" variant="outline" onClick={() => send({ type: 'input', enabled: false })}>
              보기 전용으로
            </Button>
          </div>
        )}
        {state.notice && (
          <p className="border-b px-4 py-2 text-xs text-destructive" role="alert">
            {state.notice}
          </p>
        )}

        <div className={cn('relative min-h-0 flex-1 overflow-auto bg-black p-2', inputOn && 'ring-2 ring-inset ring-warning')}>
          <div ref={setHost} className="h-full" data-testid="agent-screen-terminal" />
          {state.phase === 'ended' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/90 text-sm" data-testid="agent-screen-ended">
              <p>연결이 끊겼습니다 — {state.reason}</p>
              <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
                <RotateCw aria-hidden />
                다시 연결
              </Button>
            </div>
          )}
        </div>

        <AlertDialog open={confirmInput} onOpenChange={setConfirmInput}>
          <AlertDialogContent size="sm" data-testid="agent-screen-input-confirm" data-help="agent.status.screen">
            <AlertDialogHeader>
              <AlertDialogTitle>입력을 허용할까요?</AlertDialogTitle>
              <AlertDialogDescription>
                치는 키가 AI 의 작업 화면에 그대로 갑니다. 이 AI 작업 공간에서 명령을 직접 실행하는 것과 같아 AI 가 하던 일이 바뀌거나 AI 의 비밀값에 닿을 수 있습니다. 입력한 내용은 감사 기록에 남습니다.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>취소</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  send({ type: 'input', enabled: true });
                  termRef.current?.focus();
                }}
              >
                입력 허용
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
