// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MentionUser } from '@/components/mentions/types';
import { memoryStorage, storageKeys } from '@/test/memoryStorage';

import {
  beginCommentSend,
  channelMessageDraftKey,
  clearCommentDrafts,
  draftEntryOf,
  editCommentDraftKey,
  getCommentDraftGeneration,
  isCommentSending,
  newCommentDraftKey,
  readCommentDrafts,
  remainderAfterSent,
  subscribeCommentSend,
  writeCommentDrafts,
} from './issueCommentDraft';

// 코멘트 로컬 초안(WP-3472) — 저장·정리·전송 중 표시.
const owner = { userId: 1, tenantId: 10 };
const users: MentionUser[] = [
  { id: 3, name: '김철수', kind: 'HUMAN' },
  { id: 4, name: '봇', kind: 'AGENT' },
];

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

describe('초안 키', () => {
  it('새 코멘트·수정 키의 형식', () => {
    expect(newCommentDraftKey(owner, 'WP', 1)).toBe('issue-comment-draft:new:1:10:WP:1');
    expect(editCommentDraftKey(owner, 'WP', 1, 7)).toBe('issue-comment-draft:edit:1:10:WP:1:7');
    expect(newCommentDraftKey({ userId: 1, tenantId: null }, 'WP', 1)).toBe('issue-comment-draft:new:1:-:WP:1');
  });
  it('사용자·워크스페이스가 다르면 키가 다르다', () => {
    const a = newCommentDraftKey(owner, 'WP', 1);
    expect(a).not.toBe(newCommentDraftKey({ userId: 2, tenantId: 10 }, 'WP', 1));
    expect(a).not.toBe(newCommentDraftKey({ userId: 1, tenantId: 11 }, 'WP', 1));
  });
});

describe('채팅 초안(WP-3687)', () => {
  it('채널·DM 입력창 키의 형식', () => {
    expect(channelMessageDraftKey({ userId: 1, tenantId: 2 }, 7)).toBe('channel-message-draft:1:2:7');
    expect(channelMessageDraftKey({ userId: 1, tenantId: null }, 7)).toBe('channel-message-draft:1:-:7');
  });
  it('로그아웃 정리는 코멘트·채팅 초안을 모두 지우고 다른 저장값은 남긴다', () => {
    const comment = newCommentDraftKey(owner, 'WP', 1);
    const chat = channelMessageDraftKey(owner, 7);
    writeCommentDrafts(comment, [{ text: '코멘트', mentions: [] }]);
    writeCommentDrafts(chat, [{ text: '채팅', mentions: [] }]);
    localStorage.setItem('chat-format-toolbar-open', '1');
    const before = getCommentDraftGeneration();
    clearCommentDrafts();
    expect(storageKeys(localStorage)).toEqual(['chat-format-toolbar-open']);
    expect(getCommentDraftGeneration()).not.toBe(before);
  });
});

describe('읽기·쓰기', () => {
  it('글과 멘션을 저장한 대로 돌려받는다', () => {
    const entries = [{ text: '<@3> 안녕\n둘째 줄', mentions: [users[0]] }, { text: '다른 글', mentions: [] }];
    writeCommentDrafts('k', entries);
    expect(readCommentDrafts('k')).toEqual(entries);
    expect(JSON.parse(localStorage.getItem('k')!)).toEqual({ v: 1, entries });
  });
  it('빈 목록을 쓰면 키를 지운다', () => {
    writeCommentDrafts('k', [{ text: '글', mentions: [] }]);
    writeCommentDrafts('k', []);
    expect(localStorage.getItem('k')).toBeNull();
  });
  it('망가졌거나 형식이 아닌 값은 빈 목록', () => {
    for (const raw of ['{깨짐', '평문', 'null', '{"v":2,"entries":[]}', '{"v":1,"entries":"x"}']) {
      localStorage.setItem('k', raw);
      expect(readCommentDrafts('k')).toEqual([]);
    }
  });
  it('글 없는 항목과 모양이 틀린 멘션만 버린다', () => {
    localStorage.setItem('k', JSON.stringify({ v: 1, entries: [null, { mentions: [] }, { text: '글', mentions: [null, { id: 'x' }, users[0]] }, { text: '둘' }] }));
    expect(readCommentDrafts('k')).toEqual([
      { text: '글', mentions: [users[0]] },
      { text: '둘', mentions: [] },
    ]);
  });
  it('저장소가 throw 해도 예외가 없다', () => {
    const fail = () => {
      throw new Error('차단');
    };
    vi.stubGlobal('localStorage', { ...memoryStorage(), getItem: fail, setItem: fail, removeItem: fail, key: fail });
    expect(() => writeCommentDrafts('k', [{ text: '글', mentions: [] }])).not.toThrow();
    expect(() => writeCommentDrafts('k', [])).not.toThrow();
    expect(readCommentDrafts('k')).toEqual([]);
    expect(() => clearCommentDrafts()).not.toThrow();
  });
});

describe('draftEntryOf', () => {
  it('글에 있는 멘션만 담고 중복은 한 번만 담는다', () => {
    expect(draftEntryOf('<@3> 안녕 <@3>', () => [...users, users[0]])).toEqual({ text: '<@3> 안녕 <@3>', mentions: [users[0]] });
  });
});

describe('clearCommentDrafts', () => {
  it('코멘트 초안만 모두 지우고 세대를 올린다', () => {
    localStorage.setItem(newCommentDraftKey(owner, 'WP', 1), 'a');
    localStorage.setItem(editCommentDraftKey(owner, 'WP', 1, 7), 'b');
    localStorage.setItem('issue-body-draft:1:10:WP:1', 'c');
    const before = getCommentDraftGeneration();
    clearCommentDrafts();
    expect(storageKeys(localStorage)).toEqual(['issue-body-draft:1:10:WP:1']);
    expect(getCommentDraftGeneration()).toBe(before + 1);
  });
});

describe('remainderAfterSent', () => {
  it('보낸 글과 같으면(앞뒤 공백 무시) 빈 문자열', () => {
    expect(remainderAfterSent(' 글\n', '글')).toBe('');
  });
  it('보낸 글 뒤에 이어 썼으면 나머지만', () => {
    expect(remainderAfterSent('글\n이어 쓴 것', '글')).toBe('이어 쓴 것');
  });
  it('그 밖에는 null', () => {
    expect(remainderAfterSent('다른 글', '글')).toBeNull();
    expect(remainderAfterSent('글', '')).toBeNull();
  });
});

describe('전송 중 표시', () => {
  it('시작하면 전송 중이고, 끝내면 listener 가 한 번 결과를 받는다', () => {
    const listener = vi.fn();
    const sender = Symbol();
    const unsubscribe = subscribeCommentSend('s', listener);
    const end = beginCommentSend('s', '글', sender);
    expect(isCommentSending('s')).toBe(true);
    expect(isCommentSending('other')).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    end(true);
    end(true);
    expect(isCommentSending('s')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ ok: true, sent: '글', sender });
    unsubscribe();
    beginCommentSend('s', '글', sender)(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });
  it('겹친 전송은 모두 끝나야 전송 중이 풀린다', () => {
    const first = beginCommentSend('d', 'a', Symbol());
    const second = beginCommentSend('d', 'b', Symbol());
    first(false);
    expect(isCommentSending('d')).toBe(true);
    second(true);
    expect(isCommentSending('d')).toBe(false);
  });
});
