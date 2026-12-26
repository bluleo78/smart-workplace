// 코멘트 로컬 초안(WP-3472) — 등록하지 않은 새 코멘트·고치던 코멘트를 localStorage 에 두어 화면 이동·새로고침 뒤에도 남긴다.
// 채팅(채널·DM) 입력창의 초안도 같은 저장 형식·전송 중 표시·로그아웃 정리를 쓴다(WP-3687).
// 본문 초안(issueBodyDraft)과 같이, 키에 사용자·워크스페이스를 넣고 로그아웃 때 모두 지운다(WP-699).

import type { MentionUser } from '@/components/mentions/types';

import { removeLocalStorageByPrefix } from './removeLocalStorageByPrefix';
import { userScopedKey } from './userScopedKey';

const PREFIX = 'issue-comment-draft:';
const CHANNEL_BASE = 'channel-message-draft';

/** 초안 주인 — 로그인 사용자 id 와 지금 워크스페이스 id(없으면 null). */
export interface CommentDraftOwner {
  userId: number;
  tenantId: number | null;
}

/** 초안 한 건 — 원문과, 원문의 <@id> 를 이름으로 되살릴 멘션 정보. */
export interface CommentDraftEntry {
  text: string;
  mentions: MentionUser[];
}

/** 키의 주인·이슈 부분 — 새 작성칸과 수정칸이 같이 쓴다. */
function scope(owner: CommentDraftOwner, projectKey: string, issueNumber: number): string {
  return `${owner.userId}:${owner.tenantId ?? '-'}:${projectKey}:${issueNumber}`;
}

/** 새 코멘트 작성칸의 초안 키. */
export function newCommentDraftKey(owner: CommentDraftOwner, projectKey: string, issueNumber: number): string {
  return `${PREFIX}new:${scope(owner, projectKey, issueNumber)}`;
}

/** 코멘트 수정칸의 초안 키. */
export function editCommentDraftKey(
  owner: CommentDraftOwner,
  projectKey: string,
  issueNumber: number,
  commentId: number,
): string {
  return `${PREFIX}edit:${scope(owner, projectKey, issueNumber)}:${commentId}`;
}

/** 채널·DM 입력창의 초안 키(DM 도 channelId 를 가진다). */
export function channelMessageDraftKey(owner: CommentDraftOwner, channelId: number): string {
  return `${userScopedKey(CHANNEL_BASE, owner)}:${channelId}`;
}

/** 저장된 멘션 하나가 모양에 맞는지 — 망가진 값이 에디터까지 가지 않게. */
function isMentionUser(value: unknown): value is MentionUser {
  const m = value as Partial<MentionUser> | null;
  return typeof m?.id === 'number' && typeof m.name === 'string' && (m.kind === 'HUMAN' || m.kind === 'AGENT');
}

/**
 * 초안 목록 읽기 — 없거나 망가졌으면 빈 목록. 글 없는 항목과 모양이 틀린 멘션은 그것만 버린다.
 * localStorage 는 프라이빗 모드·사이트 데이터 차단에서 throw 할 수 있어 전부 try/catch — 못 써도 작성·등록은 그대로다.
 */
export function readCommentDrafts(key: string): CommentDraftEntry[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { v?: unknown; entries?: unknown } | null;
    if (parsed?.v !== 1 || !Array.isArray(parsed.entries)) return [];
    return parsed.entries.flatMap((value: unknown) => {
      const entry = value as { text?: unknown; mentions?: unknown } | null;
      if (typeof entry?.text !== 'string') return [];
      const mentions = Array.isArray(entry.mentions) ? entry.mentions.filter(isMentionUser) : [];
      return [{ text: entry.text, mentions }];
    });
  } catch {
    return [];
  }
}

/** 초안 목록 쓰기 — 빈 목록이면 키를 지운다. 저장에 실패하면 앞서 저장한 것이 남는다. */
export function writeCommentDrafts(key: string, entries: CommentDraftEntry[]): void {
  try {
    if (entries.length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify({ v: 1, entries }));
  } catch {
    // 무시 — 초안 저장은 보완책일 뿐 필수 기능이 아니다.
  }
}

/** 저장할 초안 만들기 — 멘션은 글에 남아 있는 <@id> 것만 한 번씩 담는다(지운 멘션 정보를 쌓지 않는다). */
export function draftEntryOf(text: string, mentionUsers: () => MentionUser[]): CommentDraftEntry {
  const ids = new Set(Array.from(text.matchAll(/<@(\d+)>/g), (match) => Number(match[1])));
  // 같은 id 가 여러 번 들어와도 ids 에서 빼며 한 번만 담는다.
  // 멘션 정보는 편집기 문서를 훑어 만들므로, 글에 멘션이 있을 때만 읽는다(글자마다 불리는 경로).
  return { text, mentions: ids.size > 0 ? mentionUsers().filter((user) => ids.delete(user.id)) : [] };
}

// 전체 삭제를 한 횟수 — 로그아웃 뒤에도 마운트돼 있는 칸이 초안을 되살리지 않게 가린다.
let clearGeneration = 0;

/** 마운트 때 읽어 두고, 쓸 때 값이 바뀌었으면 쓰지 않는다. */
export function getCommentDraftGeneration(): number {
  return clearGeneration;
}

/** 로그아웃 정리 — 이 기기의 코멘트·채팅 초안을 모두 지운다. 다른 저장값은 건드리지 않는다. */
export function clearCommentDrafts(): void {
  clearGeneration += 1;
  removeLocalStorageByPrefix(PREFIX);
  removeLocalStorageByPrefix(`${CHANNEL_BASE}:`);
}

/**
 * 전송에 성공한 뒤 저장된 초안에 남길 글(앞뒤 공백 무시).
 * 보낸 글 그대로면 '', 보낸 글 뒤에 이어 썼으면 그 나머지, 그 밖이면 null(다른 글이므로 손대지 않는다).
 */
export function remainderAfterSent(stored: string, sent: string): string | null {
  const current = stored.trim();
  const base = sent.trim();
  if (current === base) return '';
  if (base === '' || !current.startsWith(base)) return null;
  return current.slice(base.length).trimStart();
}

// 전송 중 표시 — 모듈 메모리에 둔다. 응답 전에 떠났다 돌아온 새 작성칸이 중복 등록을 막고 결과를 받는다.
type CommentSendResult = { ok: boolean; sent: string; sender: symbol };
const sendingCounts = new Map<string, number>();
const sendListeners = new Map<string, Set<(result: CommentSendResult) => void>>();

/** 전송 시작 — 돌려주는 함수를 결과와 함께 한 번 호출해 끝낸다(두 번째부터는 무시). */
export function beginCommentSend(key: string, sent: string, sender: symbol): (ok: boolean) => void {
  sendingCounts.set(key, (sendingCounts.get(key) ?? 0) + 1);
  let done = false;
  return (ok) => {
    if (done) return;
    done = true;
    const left = (sendingCounts.get(key) ?? 1) - 1;
    if (left > 0) sendingCounts.set(key, left);
    else sendingCounts.delete(key);
    sendListeners.get(key)?.forEach((listener) => listener({ ok, sent, sender }));
  };
}

/** 이 키의 전송이 아직 끝나지 않았는지. */
export function isCommentSending(key: string): boolean {
  return sendingCounts.has(key);
}

/** 전송 결과 구독 — 시작은 isCommentSending 으로 확인하고, 끝만 알려 준다. 반환값은 구독 해제. */
export function subscribeCommentSend(key: string, listener: (result: CommentSendResult) => void): () => void {
  const listeners = sendListeners.get(key) ?? new Set();
  sendListeners.set(key, listeners.add(listener));
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && sendListeners.get(key) === listeners) sendListeners.delete(key);
  };
}
