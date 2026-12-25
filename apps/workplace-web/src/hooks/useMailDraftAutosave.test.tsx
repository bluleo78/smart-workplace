// useMailDraftAutosave(WP-577) — 자동 저장 순서 규칙을 브라우저 없이 지킨다. 화면 배선(입력 → 저장 → 상태 표시)은 E2E(mail-drafts.spec)가 본다.
// - 1.5초 디바운스, 첫 저장 POST → 이후 PUT+version, 저장은 차례로(첫 POST 가 끝나기 전 변경도 임시저장 하나로)
// - 빈 새 메일은 저장하지 않음, 409 충돌은 멈춤 → 닫을 때 새 임시저장(업로드는 서버가 옮겨 묶는다), 404 는 되살리지 않고 멈춘다(gone)
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMailDraft, deleteMailDraft, getMailDraft, updateMailDraft } from '@/api/mailDrafts';
import type { MailDraftDetail, MailDraftSaveRequest } from '@/types/mailDraft';

import { mailDraftKeys } from './queries/mailDraftKeys';
import {
  DRAFT_AUTOSAVE_DELAY_MS,
  DRAFT_INFLIGHT_RECHECK_MS,
  type DraftSnapshot,
  hasUnsavedDraft,
  shortSaveReason,
  useMailDraftAutosave,
} from './useMailDraftAutosave';

vi.mock('@/api/mailDrafts', () => ({
  createMailDraft: vi.fn(),
  updateMailDraft: vi.fn(),
  deleteMailDraft: vi.fn(),
  getMailDraft: vi.fn(),
}));

const create = vi.mocked(createMailDraft);
const update = vi.mocked(updateMailDraft);
const remove = vi.mocked(deleteMailDraft);
const getDetail = vi.mocked(getMailDraft);

/** 다시 확인(inflight)에서 받는 임시저장 상세 — 보내기 상태만 본다. */
const detailWith = (sendState: MailDraftDetail['sendState']) => ({ id: 9, version: 7, sendState }) as MailDraftDetail;

/** 서버 오류 응답 — ErrorResponse 모양(errors.code). */
function apiError(status: number, code?: string, errors?: Record<string, string>, message = 'x'): AxiosError {
  const response = { status, data: { status, message, errors: errors ?? (code ? { code } : undefined) } } as AxiosResponse;
  return new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, response);
}

function payload(over: Partial<MailDraftSaveRequest> = {}): MailDraftSaveRequest {
  return {
    accountId: 1,
    mode: 'new',
    to: [],
    cc: [],
    bcc: [],
    subject: '제목',
    bodyHtml: '<p>본문</p>',
    bodyText: '본문',
    sourceMessageId: null,
    quoteRemoved: false,
    attachmentIds: [],
    forwardAttachmentIds: [],
    ...over,
  };
}

/** 지연시킨 promise — 첫 POST 가 끝나기 전에 또 바뀌는 순서를 만든다. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

interface Props {
  instanceId: number | undefined;
  initialDraftId?: number;
  initialVersion?: number;
  initialUnsaved?: boolean;
}

function setup(initial: Props, snap: { current: DraftSnapshot }, extra: { onSentElsewhere?: (draftId: number) => void } = {}) {
  const qc = new QueryClient();
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  const onCreated = vi.fn();
  const onSendReleased = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const hook = renderHook(
    (p: Props) => useMailDraftAutosave({ ...p, accountId: 1, getSnapshot: () => snap.current, onCreated, onSendReleased, ...extra }),
    { wrapper, initialProps: initial },
  );
  return { hook, onCreated, onSendReleased, invalidate, qc };
}

/** 디바운스를 지나 저장 사슬이 끝날 때까지 돌린다. */
async function elapse(ms = DRAFT_AUTOSAVE_DELAY_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  // 다시 확인(inflight)은 TanStack Query 라 결과 알림을 setTimeout(0) 으로 묶어 보낸다 — 가짜 시계에서 그 시각에 끝난 결과가 훅에 닿게
  // 마이크로태스크로 보낸다(advanceTimersByTimeAsync 가 마이크로태스크는 비운다).
  notifyManager.setScheduler(queueMicrotask);
  create.mockReset();
  update.mockReset();
  remove.mockReset();
  getDetail.mockReset();
  // 다시 확인은 기본으로 「아직 대기 중」 — 시험이 풀린 상태를 따로 준다.
  getDetail.mockResolvedValue(detailWith('QUEUED'));
});
afterEach(() => {
  // 기본 스케줄러(setTimeout 0)로 되돌린다.
  notifyManager.setScheduler((cb) => setTimeout(cb, 0));
  vi.useRealTimers();
});

describe('shortSaveReason', () => {
  it('서버 문구의 첫 문장만 — 마침표는 뗀다, 비면 일반 안내', () => {
    expect(shortSaveReason('첨부 파일을 찾을 수 없습니다. 만료됐을 수 있으니 파일을 다시 올려 주세요')).toBe('첨부 파일을 찾을 수 없습니다');
    expect(shortSaveReason('제목이 너무 깁니다')).toBe('제목이 너무 깁니다');
    expect(shortSaveReason('')).toBe('내용을 확인해 주세요');
  });
});

describe('hasUnsavedDraft', () => {
  it('대기·저장 중·실패·충돌만 저장하지 않은 변경 — 다른 곳에서 보냈거나 버린 것(gone)은 경고하지 않는다', () => {
    expect(['pending', 'saving', 'error', 'conflict'].every((s) => hasUnsavedDraft(s as never))).toBe(true);
    expect(hasUnsavedDraft('idle')).toBe(false);
    expect(hasUnsavedDraft('saved')).toBe(false);
    expect(hasUnsavedDraft('gone')).toBe(false);
    // 보내는 중(inflight)은 저장할 것이 없다 — 단 멈추며 저장하지 못한 변경이 있으면 경고한다(WP-1786 코드 리뷰).
    expect(hasUnsavedDraft('inflight')).toBe(false);
    expect(hasUnsavedDraft('inflight', true)).toBe(true);
    // 다른 곳에서 보냄(sentElsewhere)도 같다 — 닫으며 새 임시저장으로 남길 변경이 있을 때만 경고한다(WP-1786 리뷰 후속).
    expect(hasUnsavedDraft('sentElsewhere')).toBe(false);
    expect(hasUnsavedDraft('sentElsewhere', true)).toBe(true);
    expect(hasUnsavedDraft('saved', true)).toBe(false);
    expect(hasUnsavedDraft('invalid')).toBe(true);
  });
});

describe('useMailDraftAutosave', () => {
  it('1.5초 뒤 첫 저장은 POST, 다음 변경은 PUT + 받은 version', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockResolvedValue({ id: 40, version: 1, updatedAt: '' });
    update.mockResolvedValue({ version: 2, updatedAt: '', attachmentCount: 0 });
    const { hook, onCreated } = setup({ instanceId: 1 }, snap);

    act(() => hook.result.current.schedule());
    expect(hook.result.current.status).toBe('pending');
    await elapse(DRAFT_AUTOSAVE_DELAY_MS - 1);
    expect(create).not.toHaveBeenCalled();
    await elapse(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(payload());
    expect(onCreated).toHaveBeenCalledWith(1, 40);
    expect(hook.result.current.status).toBe('saved');

    snap.current = { payload: payload({ subject: '고친 제목' }), empty: false };
    act(() => hook.result.current.schedule());
    await elapse();
    expect(update).toHaveBeenCalledWith(40, { ...payload({ subject: '고친 제목' }), version: 1 });
    expect(hook.result.current.status).toBe('saved');
  });

  it('첫 POST 가 끝나기 전에 또 바뀌어도 임시저장은 하나 — 끝난 뒤 그 id 로 PUT', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const first = deferred<{ id: number; version: number; updatedAt: string }>();
    create.mockReturnValue(first.promise);
    update.mockResolvedValue({ version: 2, updatedAt: '', attachmentCount: 0 });
    const { hook } = setup({ instanceId: 1 }, snap);

    act(() => hook.result.current.schedule());
    await elapse();
    act(() => hook.result.current.schedule());
    await elapse();
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();

    await act(async () => first.resolve({ id: 41, version: 1, updatedAt: '' }));
    await elapse(0);
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(41, expect.objectContaining({ version: 1 }));
  });

  it('빈 새 메일은 저장하지 않는다', async () => {
    const snap = { current: { payload: payload({ subject: '', bodyHtml: '' }), empty: true } };
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    const r = await act(() => hook.result.current.flush());
    expect(create).not.toHaveBeenCalled();
    expect(r).toEqual({ wrote: false, ok: true, draftId: null, version: null });
    expect(hook.result.current.status).toBe('idle');
  });

  it('임시보관함에서 연 작성 — 처음엔 저장됨, 비워져도 PUT(이미 있는 임시저장)', async () => {
    const snap = { current: { payload: payload({ subject: '', bodyHtml: '' }), empty: true } };
    update.mockResolvedValue({ version: 6, updatedAt: '', attachmentCount: 0 });
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    expect(hook.result.current.status).toBe('saved');
    act(() => hook.result.current.schedule());
    await elapse();
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(9, expect.objectContaining({ version: 5 }));
  });

  it('409 충돌이면 멈추고, 닫을 때 내 내용을 새 임시저장으로 — 업로드도 그대로 싣는다(서버가 옮겨 묶는다)', async () => {
    const snap = { current: { payload: payload({ attachmentIds: [501, 777] }), empty: false } };
    update.mockRejectedValue(apiError(409, 'DRAFT_CONFLICT'));
    create.mockResolvedValue({ id: 50, version: 1, updatedAt: '' });
    // 501 은 연 임시저장에 묶인 업로드, 777 은 이번에 새로 올린 것
    const { hook, onCreated } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);

    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('conflict');
    // 충돌 중에는 입력해도 서버 내용을 덮지 않는다
    act(() => hook.result.current.schedule());
    await elapse();
    expect(update).toHaveBeenCalledTimes(1);

    const r = await act(() => hook.result.current.flush());
    expect(create).toHaveBeenCalledWith(payload({ attachmentIds: [501, 777] }));
    expect(onCreated).toHaveBeenCalledWith(1, 50);
    expect(r).toEqual({ wrote: true, ok: true, draftId: 50, version: 1 });
  });

  it('PUT 404(다른 곳에서 보냈거나 버림)면 되살리지 않고 멈춘다 — 이후 저장 없음, 닫아도 저장 안 함, 보내기는 draftId 없이', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    update.mockRejectedValue(apiError(404, 'DRAFT_NOT_FOUND'));
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(update).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe('gone');
    expect(hasUnsavedDraft(hook.result.current.status)).toBe(false);

    // 더 써도 저장하지 않고 상태도 그대로
    act(() => hook.result.current.schedule());
    await elapse();
    act(() => hook.result.current.retry());
    await elapse();
    expect(update).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe('gone');

    // 닫기 — 저장하지 않고, 저장했다고 알리지 않는다
    const r = await act(() => hook.result.current.flush());
    expect(r).toEqual({ wrote: false, ok: true, draftId: null, version: null });
    expect(create).not.toHaveBeenCalled();
    // 보내기 — 없어진 draftId 를 싣지 않는다
    const ticket = await act(() => hook.result.current.beginSend());
    expect(ticket.draftId).toBeUndefined();
  });

  // WP-1786 코드 리뷰 — 409 DRAFT_SENDING 을 없어진 것(gone)처럼 다뤄 id 를 비우면, 이 창의 보내기가 draftId 없이 새 대기 행을 만들어 같은 메일이 두 번 나갔다.
  it('PUT 409 DRAFT_SENDING(다른 곳에서 보내는 중)이면 inflight 로 멈추고 id 는 그대로 둔다 — 저장·버리기 없음, 보내기는 같은 draftId', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    update.mockRejectedValue(apiError(409, 'DRAFT_SENDING'));
    const { hook, invalidate } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(update).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe('inflight');
    expect(hook.result.current.currentDraftId()).toBe(9);
    // 대기 행은 임시보관함에서 빠진다 — 목록·개수를 다시 받는다.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: mailDraftKeys.account(1) });

    // 더 써도·다시 시도해도 저장하지 않는다
    act(() => hook.result.current.schedule());
    await elapse();
    act(() => hook.result.current.retry());
    await elapse();
    expect(update).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe('inflight');
    // 보내기 — 새 행을 만들지 않게 같은 draftId 를 싣는다(서버가 409 로 거절한다)
    const ticket = await act(() => hook.result.current.beginSend());
    expect(ticket.draftId).toBe(9);
    act(() => ticket.alreadySending());
    // 버리기 — 보내는 중인 행은 지우지 않는다
    await act(() => hook.result.current.discard());
    expect(remove).not.toHaveBeenCalled();
  });

  // WP-1786 코드 리뷰 — inflight 로 넘어가며 저장하려던 변경을 dirty=false 로 조용히 버렸다(닫아도 경고·저장 없음).
  it('409 DRAFT_SENDING 으로 멈추며 저장하지 못한 변경은 남겨 알리고, 닫으면 대기 행을 건드리지 않고 새 임시저장으로 남긴다', async () => {
    const snap = { current: { payload: payload({ subject: '이 창에서 고침' }), empty: false } };
    update.mockRejectedValue(apiError(409, 'DRAFT_SENDING'));
    create.mockResolvedValue({ id: 70, version: 1, updatedAt: '' });
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('inflight');
    expect(hook.result.current.inflightUnsaved).toBe(true);
    expect(hasUnsavedDraft(hook.result.current.status, hook.result.current.inflightUnsaved)).toBe(true);

    const r = await act(() => hook.result.current.flush());
    expect(update).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].subject).toBe('이 창에서 고침');
    expect(r).toMatchObject({ wrote: true, ok: true, draftId: 70 });
  });

  it('보내기가 409 DRAFT_SENDING 으로 거절되면(alreadySending) inflight 로 멈추고, 보내기 전 저장 못 한 변경은 닫을 때 새 임시저장으로 남긴다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockResolvedValue({ id: 71, version: 1, updatedAt: '' });
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.schedule());
    const ticket = await act(() => hook.result.current.beginSend());
    expect(ticket.draftId).toBe(9);
    act(() => ticket.alreadySending());
    expect(hook.result.current.status).toBe('inflight');
    expect(hook.result.current.inflightUnsaved).toBe(true);
    act(() => hook.result.current.schedule());
    await elapse(DRAFT_AUTOSAVE_DELAY_MS * 2);
    // 멈춘 동안은 저장하지 않는다(대기 행을 고치려 하지 않는다)
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    const r = await act(() => hook.result.current.flush());
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(r.draftId).toBe(71);
  });

  it('바뀐 것 없이 보내기가 409 DRAFT_SENDING 이면 닫아도 저장하지 않는다(같은 메일을 하나 더 만들지 않는다)', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    const ticket = await act(() => hook.result.current.beginSend());
    act(() => ticket.alreadySending());
    expect(hook.result.current.status).toBe('inflight');
    expect(hook.result.current.inflightUnsaved).toBe(false);
    const r = await act(() => hook.result.current.flush());
    expect(r).toEqual({ wrote: false, ok: true, draftId: null, version: null });
    expect(create).not.toHaveBeenCalled();
  });

  // WP-1786 코드 리뷰 — inflight 가 끝나지 않아, 다른 탭이 「되돌리기」로 풀거나 대기열이 실패로 돌려놓아도 이 작성창이 영영 잠겨 있었다.
  it('보내는 중(inflight)이면 서버를 다시 확인해, 대기가 풀렸고 바뀐 것이 없으면 충돌로 넘기고 서버 내용으로 다시 열게 한다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const { hook, onSendReleased } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    const ticket = await act(() => hook.result.current.beginSend());
    act(() => ticket.alreadySending());
    // 아직 대기 중이면 그대로
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(getDetail).toHaveBeenCalledWith(9);
    expect(hook.result.current.status).toBe('inflight');
    // 다른 탭이 되돌렸다(보내기 상태가 비었다)
    getDetail.mockResolvedValue(detailWith(null));
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(hook.result.current.status).toBe('conflict');
    expect(onSendReleased).toHaveBeenCalledWith(9);
    // 더는 다시 확인하지 않는다
    const calls = getDetail.mock.calls.length;
    await elapse(DRAFT_INFLIGHT_RECHECK_MS * 2);
    expect(getDetail).toHaveBeenCalledTimes(calls);
    // 다시 열지 못한 채 닫아도 바뀐 것이 없으니 새 임시저장을 만들지 않는다
    const r = await act(() => hook.result.current.flush());
    expect(r.wrote).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it('보내기가 풀렸는데 이 창에 저장 못 한 변경이 있으면 덮지 않고 충돌로 두어 이어 쓴다 — 창으로 돌아올 때도 바로 확인한다', async () => {
    const snap = { current: { payload: payload({ subject: '내 변경' }), empty: false } };
    update.mockRejectedValueOnce(apiError(409, 'DRAFT_SENDING'));
    const { hook, onSendReleased } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('inflight');
    // 대기열이 보내지 못해 임시보관으로 돌려놓았다 — 창으로 돌아오자마자(탭이 다시 보일 때 — TanStack 의 창 포커스 다시 받기) 본다
    getDetail.mockResolvedValue(detailWith('FAILED'));
    await act(async () => {
      window.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(hook.result.current.status).toBe('conflict');
    expect(onSendReleased).not.toHaveBeenCalled();
    // 이어 써도 서버 내용을 덮지 않고, 닫으면 내 내용을 새 임시저장으로 남긴다
    act(() => hook.result.current.schedule());
    await elapse();
    expect(update).toHaveBeenCalledTimes(1);
    create.mockResolvedValue({ id: 72, version: 1, updatedAt: '' });
    const r = await act(() => hook.result.current.flush());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].subject).toBe('내 변경');
    expect(r.draftId).toBe(72);
  });

  it('보내는 중이던 임시저장이 보내고 지워졌으면(404) gone 으로 넘어가고 id 를 비운다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    const ticket = await act(() => hook.result.current.beginSend());
    act(() => ticket.alreadySending());
    getDetail.mockRejectedValue(apiError(404, 'DRAFT_NOT_FOUND'));
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(hook.result.current.status).toBe('gone');
    expect(hook.result.current.currentDraftId()).toBeNull();
  });

  // WP-1786 리뷰 후속 — 보내는 중 확인이 404 면 gone 으로 풀면 같은 내용을 새 메일로 다시 보낼 수 있다. sentElsewhere 로 넘겨 호출부에 한 번 알리고
  // 보내기 잠금을 유지한다. 그 행은 이미 없으니 간격·창 포커스 다시 확인도 멈춘다.
  it('inflight 확인이 404 면 sentElsewhere 로 넘어가 onSentElsewhere(draftId) 를 한 번만 부르고(보내기 잠금 유지) 더 확인하지 않는다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const onSentElsewhere = vi.fn();
    const { hook, invalidate } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap, { onSentElsewhere });
    const ticket = await act(() => hook.result.current.beginSend());
    act(() => ticket.alreadySending());
    getDetail.mockRejectedValue(apiError(404, 'DRAFT_NOT_FOUND'));
    invalidate.mockClear();
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(onSentElsewhere).toHaveBeenCalledTimes(1);
    // 보낸 행이 목록·개수에 남지 않게 임시보관함을 다시 받는다
    expect(invalidate).toHaveBeenCalledWith({ queryKey: mailDraftKeys.account(1) });
    expect(onSentElsewhere).toHaveBeenCalledWith(9);
    expect(hook.result.current.status).toBe('sentElsewhere');
    expect(hook.result.current.currentDraftId()).toBe(9);
    const again = await act(() => hook.result.current.beginSend());
    expect(again.draftId).toBe(9);
    // 다음 간격·창 포커스에도 그 id 를 다시 묻지 않고, 다시 알리지도 않는다
    const calls = getDetail.mock.calls.length;
    await elapse(DRAFT_INFLIGHT_RECHECK_MS * 3);
    await act(async () => {
      window.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getDetail.mock.calls.length).toBe(calls);
    expect(onSentElsewhere).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe('sentElsewhere');
  });

  it('resumeInflight(id): conflict 이고 같은 id 면 inflight 로 되돌리고 상세를 다시 확인한다 — 낡은 풀림 결과에는 반응하지 않는다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    const ticket = await act(() => hook.result.current.beginSend());
    act(() => ticket.alreadySending());
    getDetail.mockResolvedValue(detailWith(null));
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(hook.result.current.status).toBe('conflict');
    const calls = getDetail.mock.calls.length;
    // 다시 열어 보니 또 보내는 중이다
    getDetail.mockResolvedValue(detailWith('QUEUED'));
    await act(async () => {
      hook.result.current.resumeInflight(9);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(hook.result.current.status).toBe('inflight');
    expect(getDetail.mock.calls.length).toBeGreaterThan(calls);
  });

  it('resumeInflight: phase 가 conflict 가 아니거나 id 가 다르면 아무것도 안 한다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.resumeInflight(9));
    expect(hook.result.current.status).toBe('saved');
    const ticket = await act(() => hook.result.current.beginSend());
    act(() => ticket.alreadySending());
    getDetail.mockResolvedValue(detailWith(null));
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(hook.result.current.status).toBe('conflict');
    act(() => hook.result.current.resumeInflight(77));
    expect(hook.result.current.status).toBe('conflict');
  });

  it('다시 확인이 네트워크 오류면 inflight 그대로 두고 다음 확인에서 다시 본다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    const ticket = await act(() => hook.result.current.beginSend());
    act(() => ticket.alreadySending());
    getDetail.mockRejectedValueOnce(apiError(500));
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(hook.result.current.status).toBe('inflight');
    getDetail.mockResolvedValue(detailWith(null));
    await elapse(DRAFT_INFLIGHT_RECHECK_MS);
    expect(hook.result.current.status).toBe('conflict');
  });

  it('저장 실패는 「저장하지 못했습니다」 — 다시 시도하면 같은 내용을 다시 보낸다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockRejectedValueOnce(apiError(500)).mockResolvedValue({ id: 70, version: 1, updatedAt: '' });
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('error');
    expect(hasUnsavedDraft(hook.result.current.status)).toBe(true);
    act(() => hook.result.current.retry());
    await elapse(0);
    expect(create).toHaveBeenCalledTimes(2);
    expect(hook.result.current.status).toBe('saved');
  });

  it('임시저장이 아닌 404(계정 비활성 등)는 없어진 것으로 보지 않고 일반 저장 실패로 — 다시 시도할 수 있다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    update.mockRejectedValueOnce(apiError(404)).mockResolvedValue({ version: 6, updatedAt: '', attachmentCount: 0 });
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('error');
    act(() => hook.result.current.retry());
    await elapse(0);
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenLastCalledWith(9, expect.objectContaining({ version: 5 }));
    expect(hook.result.current.status).toBe('saved');
  });

  it('400 검증 오류는 원인을 짧게 보이고 같은 내용으로는 다시 시도하지 않는다 — 고치면 다시 저장한다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    // 서버 상한 검사(MailComposeLimits)는 문구를 message 에 싣는다
    create
      .mockRejectedValueOnce(apiError(400, undefined, undefined, '받는사람이 너무 많습니다'))
      .mockResolvedValue({ id: 91, version: 1, updatedAt: '' });
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('invalid');
    expect(hook.result.current.statusReason).toBe('받는사람이 너무 많습니다');
    expect(hasUnsavedDraft(hook.result.current.status)).toBe(true);
    // 다시 시도·디바운스·닫기 모두 같은 내용을 다시 보내지 않는다
    act(() => hook.result.current.retry());
    await elapse(DRAFT_AUTOSAVE_DELAY_MS * 2);
    const r = await act(() => hook.result.current.flush());
    expect(create).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(false);
    // 고치면 다시 저장
    snap.current = { payload: payload({ to: ['a@x.com'] }), empty: false };
    act(() => hook.result.current.schedule());
    await elapse();
    expect(create).toHaveBeenCalledTimes(2);
    expect(hook.result.current.status).toBe('saved');
  });

  it('만들면 목록·개수를 다시 받고, 고치면 목록의 그 행만 그 자리에서 고쳐 맨 위로(첨부 수는 서버 값) — 다시 받지 않는다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockResolvedValue({ id: 92, version: 1, updatedAt: '2026-10-21T02:00:00Z' });
    update.mockResolvedValue({ version: 2, updatedAt: '2026-10-21T03:00:00Z', attachmentCount: 1 });
    const { hook, invalidate, qc } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: mailDraftKeys.account(1) });
    invalidate.mockClear();

    const row = (id: number, updatedAt: string) => ({
      id,
      accountId: 1,
      mode: 'new' as const,
      to: [],
      subject: '옛 제목',
      preview: '옛',
      attachmentCount: 0,
      updatedAt,
    });
    qc.setQueryData(mailDraftKeys.list(1), [row(5, '2026-10-21T02:30:00Z'), row(92, '2026-10-21T02:00:00Z')]);
    snap.current = {
      payload: payload({ subject: '새 제목', to: ['a@x.com'], bodyText: '새 본문', attachmentIds: [1], forwardAttachmentIds: [2] }),
      empty: false,
    };
    act(() => hook.result.current.schedule());
    await elapse();
    expect(invalidate).not.toHaveBeenCalled();
    expect(qc.getQueryData(mailDraftKeys.list(1))).toEqual([
      // 첨부 수는 요청(2개)이 아니라 서버가 정한 값(남의 전달 원본을 버려 1개)
      { ...row(92, '2026-10-21T03:00:00Z'), subject: '새 제목', to: ['a@x.com'], preview: '새 본문', attachmentCount: 1 },
      row(5, '2026-10-21T02:30:00Z'),
    ]);

    // 목록에 그 행이 없으면(그사이 바뀜) 다시 받는다
    qc.setQueryData(mailDraftKeys.list(1), [row(5, '2026-10-21T02:30:00Z')]);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: mailDraftKeys.list(1) });
  });

  it('검증 오류 중 보내기에 실패하면 다시 저장하지 않고 사유를 그대로 둔다 — 고치면 저장하고, 그때 네트워크 오류면 「다시 시도」가 산다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create
      .mockRejectedValueOnce(apiError(400, undefined, undefined, '제목이 너무 깁니다'))
      .mockRejectedValueOnce(apiError(503))
      .mockResolvedValue({ id: 95, version: 1, updatedAt: '' });
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('invalid');

    const ticket = await act(() => hook.result.current.beginSend());
    let saving: unknown;
    act(() => {
      saving = ticket.failed();
    });
    expect(saving).toBeNull();
    await elapse(DRAFT_AUTOSAVE_DELAY_MS * 2);
    expect(create).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe('invalid');
    expect(hook.result.current.statusReason).toBe('제목이 너무 깁니다');

    // 고치면 저장 — 네트워크 오류면 「다시 시도」가 산다(앞 검증 오류가 남지 않는다)
    snap.current = { payload: payload({ subject: '짧은 제목' }), empty: false };
    act(() => hook.result.current.schedule());
    await elapse();
    expect(create).toHaveBeenCalledTimes(2);
    expect(hook.result.current.status).toBe('error');
    act(() => hook.result.current.retry());
    await elapse(0);
    expect(create).toHaveBeenCalledTimes(3);
    expect(hook.result.current.status).toBe('saved');
  });

  it('충돌 중 보내기는 draftId 를 싣지 않는다 — 다른 곳에서 더 새로 저장한 임시저장을 지우지 않게', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    update.mockRejectedValue(apiError(409, 'DRAFT_CONFLICT'));
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(hook.result.current.status).toBe('conflict');
    const ticket = await act(() => hook.result.current.beginSend());
    expect(ticket.draftId).toBeUndefined();
  });

  it('보내는 동안 닫았거나 다른 작성으로 바꾼 뒤 실패하면 — 이 작성의 내용으로만 바로 저장하고 결과를 돌려준다(지금 화면의 다른 작성 내용을 싣지 않는다)', async () => {
    const snap = { current: { payload: payload({ subject: 'A 제목' }), empty: false } };
    update.mockResolvedValue({ version: 6, updatedAt: '', attachmentCount: 0 });
    create.mockResolvedValue({ id: 300, version: 1, updatedAt: '' });
    const { hook } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);

    // A 를 보내기 시작 → 보내는 동안 A 를 고치고 닫는다(닫기는 저장하지 않고 그 순간의 A 내용을 잡아 둔다)
    const ticket = await act(() => hook.result.current.beginSend());
    snap.current = { payload: payload({ subject: 'A 제목 (보내는 중 고침)' }), empty: false };
    act(() => hook.result.current.schedule());
    const closed = await act(() => hook.result.current.flush());
    expect(closed).toEqual({ wrote: false, ok: true, draftId: null, version: null });
    expect(update).not.toHaveBeenCalled();
    // 다른 작성(B, 다른 계정)으로 바뀐다
    hook.rerender({ instanceId: 2 });
    snap.current = { payload: payload({ subject: 'B 제목', accountId: 2 }), empty: false };

    let saving: Promise<unknown> | null = null;
    act(() => {
      saving = ticket.failed();
    });
    expect(saving).not.toBeNull();
    const r = await act(() => saving as Promise<unknown>);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(9, { ...payload({ subject: 'A 제목 (보내는 중 고침)' }), version: 5 });
    expect(create).not.toHaveBeenCalled();
    expect(r).toEqual({ wrote: true, ok: true, draftId: 9, version: 6 });
    // B 의 표시는 바꾸지 않는다
    expect(hook.result.current.status).toBe('idle');
  });

  it('보내기 시작 — 기다리던 저장은 취소하고 진행 중인 POST 의 id 를 돌려준다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    const first = deferred<{ id: number; version: number; updatedAt: string }>();
    create.mockReturnValue(first.promise);
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    act(() => hook.result.current.schedule()); // 디바운스 대기 중인 변경
    const starting = hook.result.current.beginSend();
    await act(async () => first.resolve({ id: 80, version: 1, updatedAt: '' }));
    const ticket = await starting;
    expect(ticket.draftId).toBe(80);
    await elapse();
    expect(update).not.toHaveBeenCalled();
  });

  it('보내는 동안 고친 내용·닫기는 저장하지 않고, 보내기에 성공하면 끝, 실패하면 자동 저장을 다시 켠다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockResolvedValue({ id: 81, version: 1, updatedAt: '' });
    update.mockResolvedValue({ version: 2, updatedAt: '', attachmentCount: 0 });
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(create).toHaveBeenCalledTimes(1);

    const ticket = await act(() => hook.result.current.beginSend());
    expect(ticket.draftId).toBe(81);
    // 보내는 중에 고침 → 저장 안 함, 닫기(flush)도 저장 안 하고 알리지 않음
    snap.current = { payload: payload({ subject: '보내는 중 고침' }), empty: false };
    act(() => hook.result.current.schedule());
    await elapse(DRAFT_AUTOSAVE_DELAY_MS * 2);
    const r = await act(() => hook.result.current.flush());
    expect(r).toEqual({ wrote: false, ok: true, draftId: null, version: null });
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);

    // 실패 → 자동 저장 재개(같은 임시저장에 PUT)
    act(() => ticket.failed());
    expect(hook.result.current.status).toBe('pending');
    await elapse();
    expect(update).toHaveBeenCalledWith(81, expect.objectContaining({ subject: '보내는 중 고침', version: 1 }));
    expect(create).toHaveBeenCalledTimes(1);

    // 다시 보내 성공 → 이후 저장하지 않는다
    const again = await act(() => hook.result.current.beginSend());
    act(() => again.succeeded());
    act(() => hook.result.current.schedule());
    await elapse();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('「다시 열기」로 연 저장 안 된 작성 — 새 메일은 곧 POST, 기존 임시저장은 곧 PUT, 저장 전에 닫아도 저장한다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockResolvedValue({ id: 90, version: 1, updatedAt: '' });
    update.mockResolvedValue({ version: 4, updatedAt: '', attachmentCount: 0 });
    const fresh = setup({ instanceId: 1, initialUnsaved: true }, snap);
    expect(fresh.hook.result.current.status).toBe('pending');
    expect(hasUnsavedDraft(fresh.hook.result.current.status)).toBe(true);
    await elapse();
    expect(create).toHaveBeenCalledTimes(1);
    fresh.hook.unmount();

    const existing = setup({ instanceId: 2, initialDraftId: 9, initialVersion: 3, initialUnsaved: true }, snap);
    // 디바운스 전에 닫아도 저장한다
    const r = await act(() => existing.hook.result.current.flush());
    expect(update).toHaveBeenCalledWith(9, expect.objectContaining({ version: 3 }));
    expect(r).toMatchObject({ wrote: true, ok: true, draftId: 9, version: 4 });
  });

  it('버리기 — 진행 중인 저장이 끝나 id 가 정해지면 지운다, 이후 저장하지 않는다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockResolvedValue({ id: 90, version: 1, updatedAt: '' });
    remove.mockResolvedValue();
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    await act(() => hook.result.current.discard());
    expect(remove).toHaveBeenCalledWith(90);
    act(() => hook.result.current.schedule());
    await elapse();
    expect(update).not.toHaveBeenCalled();
  });

  it('다른 작성으로 바뀌면 새 세션 — 앞 작성의 id 로 PUT 하지 않는다', async () => {
    const snap = { current: { payload: payload(), empty: false } };
    create.mockResolvedValueOnce({ id: 100, version: 1, updatedAt: '' }).mockResolvedValueOnce({ id: 101, version: 1, updatedAt: '' });
    const { hook } = setup({ instanceId: 1 }, snap);
    act(() => hook.result.current.schedule());
    await elapse();
    hook.rerender({ instanceId: 2 });
    expect(hook.result.current.status).toBe('idle');
    act(() => hook.result.current.schedule());
    await elapse();
    expect(create).toHaveBeenCalledTimes(2);
    expect(update).not.toHaveBeenCalled();
  });
});

// WP-3517 리뷰 후속 — 다시 받기가 실패해도 버린 임시저장이 임시보관함에 남지 않게 캐시에서 먼저 뺀다.
describe('버린 임시저장의 행 제거', () => {
  const seed = (qc: QueryClient) => {
    qc.setQueryData(mailDraftKeys.list(1), [{ id: 9 }, { id: 10 }]);
    qc.setQueryData(mailDraftKeys.count(1), { count: 2, queued: 0, scheduled: 0 });
  };
  const notFound = () => apiError(404, 'DRAFT_NOT_FOUND');

  it.each([
    ['discard', '지우기 성공', () => remove.mockResolvedValue(undefined as never), 1],
    ['discard', '이미 없음(404)', () => remove.mockRejectedValue(notFound()), 1],
    ['detach', '지우기 성공', () => remove.mockResolvedValue(undefined as never), 1],
    ['detach', '이미 없음(404)', () => remove.mockRejectedValue(notFound()), 1],
    ['detach', '그 밖의 실패', () => remove.mockRejectedValue(apiError(500)), 2],
  ])('%s — %s', async (action, _name, arrange, left) => {
    arrange();
    const snap = { current: { payload: payload(), empty: false } };
    const { hook, qc } = setup({ instanceId: 1, initialDraftId: 9, initialVersion: 5 }, snap);
    seed(qc);
    await act(() => (action === 'discard' ? hook.result.current.discard() : hook.result.current.detach(9)));
    expect(qc.getQueryData<unknown[]>(mailDraftKeys.list(1))).toHaveLength(left);
    expect(qc.getQueryData<{ count: number }>(mailDraftKeys.count(1))?.count).toBe(left);
  });
});
