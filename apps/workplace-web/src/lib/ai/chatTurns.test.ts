import { describe, expect, it } from 'vitest';

import type { ChatTurn, HomeMessage, MemoryBlock, MessageTurn, ToolStep } from '@/types/home';

import {
  appendDelta,
  appendProgress,
  applyDoneMessageId,
  applyDoneWidgets,
  applyTool,
  FAILED_EMPTY,
  isRenderableMemoryBlock,
  markInterrupted,
  markMemoryUndone,
  memoryLinesBelow,
  messageToTurn,
  STOPPED_EMPTY,
  toMemoryBlock,
  userFacingFailReason,
  webSourcesOf,
} from './chatTurns';

const base = (): ChatTurn[] => [{ role: 'user', content: '질문' }, { role: 'assistant', content: '' }];
const msg = (p: Partial<HomeMessage>): HomeMessage => ({
  id: 1, role: 'ASSISTANT', content: '답', widgets: null, toolCalls: null, createdAt: '2026-10-05T00:00:00Z', ...p,
});

describe('messageToTurn', () => {
  it('STOPPED·FAILED 는 interrupted 로, COMPLETE·없음은 표시 없음', () => {
    expect(messageToTurn(msg({ status: 'STOPPED' }))).toMatchObject({ role: 'assistant', interrupted: 'stopped' });
    expect(messageToTurn(msg({ status: 'FAILED' }))).toMatchObject({ interrupted: 'failed' });
    expect(messageToTurn(msg({ status: 'COMPLETE' }))).not.toHaveProperty('interrupted');
    expect(messageToTurn(msg({}))).not.toHaveProperty('interrupted');
  });
  it('WP-234: 첨부를 화면 턴 첨부로 되살리고, 첨부만 보낸 메시지(content null)는 빈 문자열로', () => {
    const extraction = { status: 'NONE' as const, totalChars: null, truncated: null, reasonCode: null, reason: null };
    const t = messageToTurn(msg({
      role: 'USER', content: null,
      attachments: [{ fileId: 3, messageId: 1, originalName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 5, extraction }],
    }));
    expect(t).toEqual({ role: 'user', content: '', attachments: [{ fileId: 3, originalName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 5 }] });
  });
  it('ACTION_* 는 결과 줄', () => {
    expect(messageToTurn(msg({ role: 'ACTION_DONE', content: '승인 완료' }))).toEqual({ role: 'action', outcome: 'done', content: '승인 완료' });
  });
  it('WP-139: ASSISTANT 의 후속 질문을 턴에 싣고, 없으면 키를 두지 않는다', () => {
    expect(messageToTurn(msg({ followups: ['a 알려줘'] }))).toMatchObject({ role: 'assistant', followups: ['a 알려줘'] });
    expect(messageToTurn(msg({ followups: null }))).not.toHaveProperty('followups');
    expect(messageToTurn(msg({ role: 'USER', followups: ['x'] }))).not.toHaveProperty('followups');
  });
});

describe('스트림 누적', () => {
  it('delta 는 마지막 어시스턴트 턴에 이어 붙이고 텍스트 블록을 연다', () => {
    const t = appendDelta(appendDelta(base(), '안녕'), '하세요');
    expect(t[1]).toMatchObject({ content: '안녕하세요', contentBlocks: [{ kind: 'text', textStart: 0 }] });
  });
  it('progress·tool 은 단계와 도구 블록을 쌓고, result 가 상태를 바꾼다', () => {
    let t = appendProgress(base(), '메일 확인 중');
    t = applyTool(t, { seq: 1, phase: 'start', toolName: 'list_mail' });
    t = applyTool(t, { seq: 1, phase: 'result', toolName: 'list_mail', isError: false });
    const last = t[1] as MessageTurn;
    expect(last.steps).toEqual([
      { kind: 'delegation', label: '메일 확인 중' },
      { kind: 'tool', seq: 1, toolName: 'list_mail', args: undefined, status: 'done' },
    ]);
  });
  it('show_* 도구는 위젯을 즉시 누적', () => {
    const t = applyTool(base(), { seq: 2, phase: 'start', toolName: 'mcp__workplace__show_issue_list', args: { params: { q: 'x' } } });
    expect((t[1] as { widgets?: unknown[] }).widgets).toEqual([{ type: 'issue_list', params: { q: 'x' } }]);
  });
  it('done 위젯이 비어 있으면 라이브 위젯을 보존', () => {
    const t = applyTool(base(), { seq: 2, phase: 'start', toolName: 'show_issue_list', args: {} });
    expect(applyDoneWidgets(t, [])).toBe(t);
    expect(applyDoneWidgets(t, null)).toBe(t);
  });
  it('done 위젯이 있으면 tool 로 누적한 같은 위젯을 덮어써 한 번만 남긴다(#461 — 중복 렌더 금지)', () => {
    const params = { from: '2026-06-22', to: '2026-06-22' };
    const t = applyTool(base(), { seq: 1, phase: 'start', toolName: 'mcp__workplace__show_calendar', args: { params } });
    const last = applyDoneWidgets(t, [{ type: 'calendar', params }])[1] as MessageTurn;
    expect(last.widgets).toEqual([{ type: 'calendar', params }]);
    expect(last.contentBlocks?.filter((b) => b.kind === 'widget')).toHaveLength(1);
  });
  it('마지막 턴이 어시스턴트가 아니면 그대로', () => {
    const t: ChatTurn[] = [{ role: 'user', content: 'q' }];
    expect(appendDelta(t, 'x')).toBe(t);
  });
});

describe('markInterrupted', () => {
  it('본문이 있으면 interrupted 표시만', () => {
    const t = markInterrupted(appendDelta(base(), '부분'), 'stopped');
    expect(t[1]).toMatchObject({ content: '부분', interrupted: 'stopped' });
  });
  it('빈 말풍선이면 안내 문구로 바꾼다(라벨 없음)', () => {
    expect(markInterrupted(base(), 'stopped')[1]).toEqual({ role: 'assistant', content: STOPPED_EMPTY });
    expect(markInterrupted(base(), 'failed')[1]).toEqual({ role: 'assistant', content: FAILED_EMPTY });
  });
  // WP-2175: 서버가 오류 종결에 싣는 실패 사유가 있으면 그 문구로 — 개인 비서 Gen:iA 로그인 만료 안내가 화면에 보이게 한다.
  it('빈 말풍선이면 서버가 준 실패 사유를 문구로 쓴다', () => {
    const message = 'Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.';
    expect(markInterrupted(base(), 'failed', message)[1]).toEqual({ role: 'assistant', content: message });
    // 비어 있지 않은 본문에는 간섭하지 않는다 — 지금처럼 "오류로 중단됨" 를 남긴다.
    expect(markInterrupted(appendDelta(base(), '부분'), 'failed', message)[1]).toMatchObject({ content: '부분', interrupted: 'failed' });
    // 빈 문자열·공백만 온 사유는 안내 문구로 되돌린다.
    expect(markInterrupted(base(), 'failed', '   ')[1]).toEqual({ role: 'assistant', content: FAILED_EMPTY });
  });
});

// WP-2175 리뷰: 모든 오류의 원문을 화면에 쓰지 않는다 — 앱이 만든 사용자용 실패 사유일 때만 문구를 그대로 쓴다.
describe('userFacingFailReason', () => {
  it('앱이 만든 실패 사유는 그대로 돌려준다', () => {
    expect(userFacingFailReason('Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.')).toBe(
      'Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.',
    );
    expect(userFacingFailReason('AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.')).toBe(
      'AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.',
    );
    // 앞뒤 공백이 붙어 와도 trim 한 문구를 돌려준다
    expect(userFacingFailReason('  AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.  ')).toBe(
      'AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.',
    );
    expect(userFacingFailReason('AI 응답이 완료되지 않았습니다. 잠시 후 다시 시도해주세요.')).toBe(
      'AI 응답이 완료되지 않았습니다. 잠시 후 다시 시도해주세요.',
    );
    // 배포 사이 옛 서버가 보내는 해요체 문구도 그대로 돌려준다(WP-2948·WP-2952 — 다음 릴리스에서 지움).
    expect(userFacingFailReason('AI 구성 요청에 실패했어요. 잠시 후 다시 시도해주세요.')).toBe(
      'AI 구성 요청에 실패했어요. 잠시 후 다시 시도해주세요.',
    );
    expect(userFacingFailReason('AI 홈 컴포저가 아직 설정되지 않았어요. 관리자에게 문의해주세요.')).toBe(
      'AI 홈 컴포저가 아직 설정되지 않았어요. 관리자에게 문의해주세요.',
    );
    expect(userFacingFailReason('Gen:iA 로그인이 만료됐어요 — 설정 › 개인 비서에서 다시 로그인해 주세요.')).toBe(
      'Gen:iA 로그인이 만료됐어요 — 설정 › 개인 비서에서 다시 로그인해 주세요.',
    );
    expect(userFacingFailReason('AI 응답이 완료되지 않았어요. 잠시 후 다시 시도해주세요.')).toBe(
      'AI 응답이 완료되지 않았어요. 잠시 후 다시 시도해주세요.',
    );
    expect(userFacingFailReason('채팅 처리 중 오류가 발생했습니다')).toBe('채팅 처리 중 오류가 발생했습니다');
    // 홈 컴포저 미설정(503) — 관리자 문의가 안내라 재시도 문구로 바뀌면 안 된다.
    expect(userFacingFailReason('AI 홈 컴포저가 아직 설정되지 않았습니다. 관리자에게 문의해주세요.')).toBe(
      'AI 홈 컴포저가 아직 설정되지 않았습니다. 관리자에게 문의해주세요.',
    );
  });
  // 앞의 것이 현재 서버 문구(합니다체), 뒤의 것은 배포 사이 옛 서버 문구(해요체) — 옛 앞머리를 지울 때 이 배열에서 한 줄만 뺀다.
  it.each(['사용 한도에 걸렸습니다(', '사용 한도에 걸렸어요('])('한도 문구 %s… 는 사용자용 실패 사유로 돌려준다', (prefix) => {
    const m = `${prefix}오후 3:20 이후 다시 시도해 주세요)`;
    expect(userFacingFailReason(m)).toBe(m);
  });
  it.each(['사용 한도에 걸렸습니다', '사용 한도에 걸렸어요'])('괄호(남은 시간)가 없는 한도 문구 %s 는 사용자용 실패 사유로 보지 않는다', (m) => {
    expect(userFacingFailReason(m)).toBeUndefined();
  });
  it('프로바이더 원문·내부 예외 메시지는 undefined — 화면에 쓰지 않는다', () => {
    expect(userFacingFailReason('실패')).toBeUndefined();
    expect(userFacingFailReason('500 Server Error: connection reset')).toBeUndefined();
    expect(userFacingFailReason('자격 조회 실패(시험이 유도한 예외)')).toBeUndefined();
    expect(userFacingFailReason(undefined)).toBeUndefined();
    expect(userFacingFailReason(null)).toBeUndefined();
    expect(userFacingFailReason('   ')).toBeUndefined();
    expect(userFacingFailReason('')).toBeUndefined();
  });
});

describe('메모리 결과 줄 (WP-55)', () => {
  const memory = { action: 'saved' as const, memoryId: 12, kind: 'PREFERENCE' as const, content: '짧은 목록', source: 'AI' as const };
  const savedBlock = { kind: 'memory' as const, action: 'saved' as const, memoryId: 12, memoryKind: 'PREFERENCE' as const, content: '짧은 목록', source: 'AI' as const, undone: false };

  it('성공 result 의 memory 는 결과 줄(memoryBlocks)로, 오류 result 는 무시한다 — 표시 블록(contentBlocks)에는 넣지 않는다', () => {
    let t = applyTool(base(), { seq: 1, phase: 'start', toolName: 'remember_memory', args: {} });
    t = applyTool(t, { seq: 1, phase: 'result', toolName: 'remember_memory', isError: false, memory });
    t = applyTool(t, { seq: 2, phase: 'result', toolName: 'remember_memory', isError: true, memory: { ...memory, memoryId: 13 } });
    const last = t[1] as MessageTurn;
    expect(last.memoryBlocks).toEqual([savedBlock]);
    expect(last.contentBlocks).toEqual([]);
  });

  it('toMemoryBlock: 종류는 memoryKind, source 없으면 AI, 고침의 이전 종류는 있을 때만', () => {
    expect(toMemoryBlock({ ...memory, source: undefined })).toEqual(savedBlock);
    const updated = { action: 'updated' as const, memoryId: 9, kind: 'CONTEXT' as const, content: '백엔드 팀', previousContent: '짧은 목록', previousKind: 'PREFERENCE' as const };
    expect(toMemoryBlock(updated)).toMatchObject({ memoryKind: 'CONTEXT', previousContent: '짧은 목록', previousKind: 'PREFERENCE' });
    expect(toMemoryBlock(memory)).not.toHaveProperty('previousKind');
  });

  it('WP-386 toMemoryBlock: 공용 결과는 공용 블록(changeId·공간 이름, 개인 필드 없음)', () => {
    const shared = { action: 'shared' as const, changeId: 41, memoryId: 9, spaceName: 'Smart Workplace(WP)', content: '배포는 API 먼저 한다' };
    expect(toMemoryBlock(shared)).toEqual({ kind: 'memory', ...shared, undone: false });
  });

  it('WP-379 toMemoryBlock: 범위·이전 범위는 앱일 때만 싣는다(null = 공통 → 키 없음, 서버 블록과 같은 모양)', () => {
    expect(toMemoryBlock({ ...memory, scope: 'ISSUE' })).toEqual({ ...savedBlock, scope: 'ISSUE' });
    expect(toMemoryBlock({ ...memory, scope: null })).toEqual(savedBlock);
    expect(
      toMemoryBlock({ ...memory, action: 'updated', previousContent: 'a', scope: null, previousScope: 'MAIL' }),
    ).toEqual({ ...savedBlock, action: 'updated', previousContent: 'a', previousScope: 'MAIL' });
  });

  it('WP-380 toMemoryBlock: 기한·이전 기한은 있을 때만', () => {
    expect(toMemoryBlock({ ...memory, expiresOn: '2026-10-24' })).toEqual({ ...savedBlock, expiresOn: '2026-10-24' });
    expect(toMemoryBlock({ ...memory, expiresOn: null, previousExpiresOn: null })).toEqual(savedBlock);
  });

  // I1: 서버는 memory 블록을 memoryBlocks 로 따로 보낸다(구 웹 보호) — 이력 턴은 그대로 memoryBlocks 로 옮긴다(순번 유지).
  it('이력의 memoryBlocks 를 순서대로 옮기고 contentBlocks 는 건드리지 않는다', () => {
    const saved = { ...savedBlock, undone: true };
    const forgotten = { ...savedBlock, action: 'forgotten' as const, memoryId: 7, content: '표로', source: 'USER' as const };
    const t = messageToTurn(msg({ contentBlocks: [{ kind: 'text', textStart: 0 }], memoryBlocks: [saved, forgotten] })) as MessageTurn;
    expect(t.contentBlocks).toEqual([{ kind: 'text', textStart: 0 }]);
    expect(t.memoryBlocks).toEqual([saved, forgotten]);
  });

  it('표시 블록 없이(null) memoryBlocks 만 오면 contentBlocks 는 없다(폴백 렌더) — 결과 줄만 따로', () => {
    const t = messageToTurn(msg({ contentBlocks: null, memoryBlocks: [savedBlock] })) as MessageTurn;
    expect(t.contentBlocks).toBeUndefined();
    expect(t.memoryBlocks).toEqual([savedBlock]);
  });

  it('WP-386: 깨진 공용 결과 줄은 그리지 않되 목록에서 빼지 않아 뒤 줄의 되돌리기 순번이 그대로다', () => {
    const sharedOk = { kind: 'memory', action: 'shared', changeId: 41, memoryId: 9, spaceName: 'Smart Workplace(WP)', content: '배포는 API 먼저 한다', undone: false } as const;
    const broken = [
      { ...sharedOk, changeId: undefined },
      { ...sharedOk, memoryId: 0 },
      { ...sharedOk, spaceName: '  ' },
      { ...sharedOk, content: '' },
    ] as unknown as MemoryBlock[];
    for (const b of broken) expect(isRenderableMemoryBlock(b)).toBe(false);
    expect(isRenderableMemoryBlock(sharedOk as MemoryBlock)).toBe(true);
    expect(isRenderableMemoryBlock(savedBlock as MemoryBlock)).toBe(true);
    // 목록은 서버 순번 그대로 — 깨진 줄 뒤의 온전한 줄은 원래 자리(5번)에 남는다.
    const all = [savedBlock, ...broken, sharedOk] as unknown as HomeMessage['memoryBlocks'];
    const t = messageToTurn(msg({ memoryBlocks: all })) as MessageTurn;
    expect(t.memoryBlocks).toBe(all);
    expect(t.memoryBlocks?.[5]).toEqual(sharedOk);
  });

  it('memoryBlocks 가 없으면 기존과 같다', () => {
    expect(messageToTurn(msg({ contentBlocks: null, memoryBlocks: null }))).not.toHaveProperty('memoryBlocks');
    expect(messageToTurn(msg({}))).not.toHaveProperty('memoryBlocks');
  });

  it('메시지 id 는 이력(ASSISTANT)과 종결 이벤트에서 채운다', () => {
    expect(messageToTurn(msg({ id: 7 }))).toMatchObject({ messageId: 7 });
    expect(messageToTurn(msg({ id: 7, role: 'USER' }))).not.toHaveProperty('messageId');
    expect(applyDoneMessageId(base(), 9)[1]).toMatchObject({ messageId: 9 });
    expect(applyDoneMessageId(base(), null)).toEqual(base());
  });

  it('markMemoryUndone 은 그 메시지의 blockIndex 번째 결과 줄만 되돌림으로', () => {
    const turns: ChatTurn[] = [
      {
        role: 'assistant',
        content: '답',
        messageId: 5,
        contentBlocks: [{ kind: 'text', textStart: 0 }],
        memoryBlocks: [
          { kind: 'memory', action: 'saved', memoryId: 1, memoryKind: 'PREFERENCE', content: 'a', source: 'AI', undone: false },
          { kind: 'memory', action: 'forgotten', memoryId: 2, memoryKind: 'CONTEXT', content: 'b', source: 'USER', undone: false },
        ],
      },
    ];
    const next = markMemoryUndone(turns, 5, 1);
    const blocks = (next[0] as MessageTurn).memoryBlocks!;
    expect(blocks[0]).toMatchObject({ undone: false });
    expect(blocks[1]).toMatchObject({ undone: true });
    expect(markMemoryUndone(next, 5, 1)).toBe(next); // 이미 되돌림
    expect(markMemoryUndone(turns, 6, 0)).toBe(turns); // 다른 메시지
    expect(markMemoryUndone(turns, 5, 9)).toBe(turns); // 순번 밖
  });

  // S13: 텍스트 전에 오류·정지로 끝난 메모리 턴은 서버가 빈 본문으로 저장한다 — 다시 열어도 라이브와 같이 안내 문구 + 결과 줄.
  it('빈 본문으로 저장된 중단 답은 라이브처럼 안내 문구로 복원하고 라벨은 붙이지 않는다', () => {
    const failed = messageToTurn(msg({ content: '', status: 'FAILED', contentBlocks: null, memoryBlocks: [savedBlock] })) as MessageTurn;
    expect(failed).toMatchObject({ content: FAILED_EMPTY, memoryBlocks: [savedBlock] });
    expect(failed).not.toHaveProperty('interrupted');
    expect(messageToTurn(msg({ content: '', status: 'STOPPED', memoryBlocks: [savedBlock] }))).toMatchObject({ content: STOPPED_EMPTY });
    // 본문이 있으면 그대로 + 라벨
    expect(messageToTurn(msg({ content: '반쯤', status: 'FAILED' }))).toMatchObject({ content: '반쯤', interrupted: 'failed' });
  });

  // R6: 빈 본문이어도 보이는 도구 단계가 있으면 빈 답이 아니다 — 안내 문구로 바꾸지 않고 중단됨·실패 라벨을 남긴다(숨김 메모리 도구는 단계로 치지 않는다).
  it('빈 본문이어도 보이는 도구 단계가 있으면 라벨을 남기고, 숨김 도구 단계뿐이면 안내 문구로 복원한다', () => {
    const visible: ToolStep = { kind: 'tool', seq: 1, toolName: 'workplace_list_issues', status: 'error' };
    const hidden: ToolStep = { kind: 'tool', seq: 2, toolName: 'remember_memory', status: 'done' };
    const stopped = messageToTurn(
      msg({ content: '', status: 'STOPPED', contentBlocks: null, toolCalls: [visible, hidden], memoryBlocks: [savedBlock] }),
    ) as MessageTurn;
    expect(stopped).toMatchObject({ content: '', interrupted: 'stopped', steps: [visible, hidden] });
    const failed = messageToTurn(msg({ content: '', status: 'FAILED', toolCalls: [visible] })) as MessageTurn;
    expect(failed).toMatchObject({ content: '', interrupted: 'failed' });
    const hiddenOnly = messageToTurn(
      msg({ content: '', status: 'FAILED', toolCalls: [hidden], memoryBlocks: [savedBlock] }),
    ) as MessageTurn;
    expect(hiddenOnly).toMatchObject({ content: FAILED_EMPTY });
    expect(hiddenOnly).not.toHaveProperty('interrupted');
  });

  it('첫 토큰 전 중단돼도 결과 줄은 남는다', () => {
    const t = applyTool(base(), { seq: 1, phase: 'result', toolName: 'remember_memory', isError: false, memory });
    const stopped = markInterrupted(t, 'stopped')[1] as MessageTurn;
    expect(stopped.content).toBe(STOPPED_EMPTY);
    expect(stopped.memoryBlocks).toEqual([savedBlock]);
  });
});

describe('결과 줄 자리 (WP-581)', () => {
  const memory = { action: 'saved' as const, memoryId: 12, kind: 'PREFERENCE' as const, content: '짧은 목록', source: 'AI' as const };
  const block = (at?: number): MemoryBlock => ({
    kind: 'memory', action: 'saved', memoryId: 12, memoryKind: 'PREFERENCE', content: '짧은 목록', source: 'AI', undone: false,
    ...(at === undefined ? {} : { at }),
  });
  const tool = (t: ChatTurn[], seq: number, toolName: string) =>
    applyTool(applyTool(t, { seq, phase: 'start', toolName, args: {} }), { seq, phase: 'result', toolName, isError: false });
  const remember = (t: ChatTurn[], seq: number) =>
    applyTool(applyTool(t, { seq, phase: 'start', toolName: 'remember_memory', args: {} }), { seq, phase: 'result', toolName: 'remember_memory', isError: false, memory });

  it('도구 뒤 결과 줄은 흐름에 끼고, 뒤이은 도구·텍스트는 새 블록으로 시작한다', () => {
    let t = appendProgress(base(), '노트 전문가에게 위임 중');
    t = tool(t, 1, 'update_wiki_page');
    t = remember(t, 2);
    t = remember(t, 3);
    t = tool(t, 4, 'move_wiki_page');
    t = appendDelta(t, '정리했어요.');
    const last = t[1] as MessageTurn;
    expect(last.contentBlocks).toEqual([
      { kind: 'tools', stepStart: 0 },
      { kind: 'memories', memoryStart: 0 }, // 연속 결과 줄은 한 묶음
      { kind: 'tools', stepStart: 4 }, // 웹 steps 엔 숨김 단계(메모리 도구)도 있다
      { kind: 'text', textStart: 0 },
    ]);
    expect(memoryLinesBelow(last)).toEqual([]);
  });

  it('앞에 블록이 없으면(답보다 먼저 기억) 끼우지 않고 답 아래에 둔다 — 다음 결과 줄부터는 흐름에 낀다', () => {
    let t = remember(base(), 1);
    t = appendDelta(t, '알겠어요.');
    t = remember(t, 2);
    const last = t[1] as MessageTurn;
    expect(last.contentBlocks).toEqual([{ kind: 'text', textStart: 0 }, { kind: 'memories', memoryStart: 1 }]);
    expect(memoryLinesBelow(last)).toHaveLength(1); // 첫 줄만 답 아래(순번 0 그대로)
  });

  it('이력: at 자리에 끼우고, at 0 은 답 아래, 끝을 넘는 at 은 마지막 블록 뒤로', () => {
    const t = messageToTurn(
      msg({
        contentBlocks: [{ kind: 'tools', stepStart: 0 }, { kind: 'tools', stepStart: 1 }, { kind: 'text', textStart: 0 }],
        memoryBlocks: [block(0), block(1), block(1), block(9)],
      }),
    ) as MessageTurn;
    expect(t.contentBlocks).toEqual([
      { kind: 'tools', stepStart: 0 },
      { kind: 'memories', memoryStart: 1 },
      { kind: 'tools', stepStart: 1 },
      { kind: 'text', textStart: 0 },
      { kind: 'memories', memoryStart: 3 },
    ]);
    expect(memoryLinesBelow(t)).toEqual([block(0)]);
  });

  it('이력: 위젯이 걸러져도 결과 줄 자리가 함께 움직인다', () => {
    const t = messageToTurn(
      msg({
        widgets: [],
        contentBlocks: [{ kind: 'widget', widget: { type: 'issue_list' } }, { kind: 'text', textStart: 0 }],
        memoryBlocks: [block(2)],
      }),
    ) as MessageTurn;
    expect(t.contentBlocks).toEqual([{ kind: 'text', textStart: 0 }, { kind: 'memories', memoryStart: 0 }]);
  });

  it('이력: at 이 없는 줄이 하나라도 있으면(구 이력) 끼우지 않고 전부 답 아래', () => {
    const t = messageToTurn(msg({ contentBlocks: [{ kind: 'text', textStart: 0 }], memoryBlocks: [block(1), block()] })) as MessageTurn;
    expect(t.contentBlocks).toEqual([{ kind: 'text', textStart: 0 }]);
    expect(memoryLinesBelow(t)).toHaveLength(2);
  });
});

describe('웹 출처 (WP-3188)', () => {
  const asst = (steps: ToolStep[]): MessageTurn => ({ role: 'assistant', content: '답', steps });

  it('라이브 result 이벤트의 webSources 가 단계에 붙는다', () => {
    let turns = applyTool(base(), { seq: 1, phase: 'start', toolName: 'WebSearch', args: { query: 'q' } });
    turns = applyTool(turns, { seq: 1, phase: 'result', toolName: 'WebSearch', webSources: [{ title: 'T', url: 'https://example.com/' }] });
    const step = (turns[1] as MessageTurn).steps![0];
    expect(step.status).toBe('done');
    expect(step.webSources).toEqual([{ title: 'T', url: 'https://example.com/' }]);
    expect(webSourcesOf(turns[1] as MessageTurn)).toEqual([{ title: 'T', url: 'https://example.com/' }]);
  });

  it('오류 결과에는 출처를 붙이지 않는다', () => {
    let turns = applyTool(base(), { seq: 1, phase: 'start', toolName: 'WebSearch', args: { query: 'q' } });
    turns = applyTool(turns, { seq: 1, phase: 'result', toolName: 'WebSearch', isError: true, webSources: [{ url: 'https://example.com/' }] });
    expect((turns[1] as MessageTurn).steps![0].webSources).toBeUndefined();
  });

  it('단계들에서 모으되 http(s) 만, URL 중복 없이, 최대 10개', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ url: `https://example.com/${i}` }));
    const t = asst([
      { kind: 'tool', seq: 1, toolName: 'WebSearch', status: 'done', webSources: [{ url: 'javascript:alert(1)' }, { url: 'https://example.com/0' }] },
      { kind: 'tool', seq: 2, toolName: 'WebSearch', status: 'done', webSources: many },
    ]);
    const out = webSourcesOf(t);
    expect(out.map((s) => s.url)).not.toContain('javascript:alert(1)');
    expect(out.filter((s) => s.url === 'https://example.com/0')).toHaveLength(1);
    expect(out).toHaveLength(10);
  });

  it('출처가 없는 턴은 빈 목록', () => {
    expect(webSourcesOf(asst([{ kind: 'tool', seq: 1, toolName: 'update_issue', status: 'done' }]))).toEqual([]);
    expect(webSourcesOf({ role: 'assistant', content: '답' })).toEqual([]);
  });
});
