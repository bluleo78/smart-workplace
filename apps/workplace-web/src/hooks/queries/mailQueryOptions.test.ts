// 메일 쿼리 정의 함수(WP-3212) — 화면 훅과 첫 진입 미리 받기가 같은 키를 쓰는지 본다.
import { describe, expect, it } from 'vitest';

import { mailMessageKeys } from './mailMessageKeys';
import { mailAccountKeys, mailAccountsQuery } from './useMailAccounts';
import { mailFoldersQuery, mailMessagesInfiniteQuery, unreadCountsQuery } from './useMailMessages';
import { mailSettingsKey, mailSettingsQuery } from './useMailSettings';

describe('메일 쿼리 정의', () => {
  it('mailMessagesInfiniteQuery_키가_목록_키_팩토리와_같다', () => {
    expect(mailMessagesInfiniteQuery(7, 'INBOX', '', false, 'PRIMARY', false).queryKey).toEqual(
      mailMessageKeys.list(7, 'INBOX', '', false, 'PRIMARY', false, null, false, undefined),
    );
  });

  it('mailMessagesInfiniteQuery_대화로_묶기면_키_끝이_conversation', () => {
    const key = mailMessagesInfiniteQuery(7, 'INBOX', '', false, '', false, { view: 'conversation' }).queryKey;
    expect(key[key.length - 1]).toBe('conversation');
  });

  it('unreadCountsQuery_키가_안_읽은_수_키와_같다', () => {
    expect(unreadCountsQuery(7).queryKey).toEqual(mailMessageKeys.unreadCounts(7));
  });

  it('mailFoldersQuery_키가_메일함_키와_같다', () => {
    expect(mailFoldersQuery(7).queryKey).toEqual(mailMessageKeys.folders(7));
  });

  it('mailAccountsQuery_키가_계정_목록_키와_같다', () => {
    expect(mailAccountsQuery().queryKey).toEqual(['mail-accounts']);
    expect(mailAccountsQuery().queryKey).toEqual(mailAccountKeys.all);
  });

  it('mailSettingsQuery_키가_설정_키와_같다', () => {
    expect(mailSettingsQuery().queryKey).toEqual(['mail', 'settings']);
    expect(mailSettingsQuery().queryKey).toEqual(mailSettingsKey);
  });
});
