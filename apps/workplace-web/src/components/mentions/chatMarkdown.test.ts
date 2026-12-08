import { describe, expect, it } from 'vitest';

import { emitIdentityChange } from '@/lib/auth/identityChange';

import { parseChatMarkdown, stripChatMarkdown } from './chatMarkdown';
import { messagePlainText } from './parseMessageSegments';

// 서식 기호를 뺀 평문(WP-101) — 접근 이름·복사·답장 미리보기.
describe('stripChatMarkdown', () => {
  it.each([
    ['**굵게** *기울임* <u>밑줄</u> ~~취소~~ `코드`', '굵게 기울임 밑줄 취소 코드'],
    ['- 하나\n- 둘', '하나\n둘'],
    ['1. 첫째\n2. 둘째', '첫째\n둘째'],
    ['위\n\n- a\n\n아래', '위\na\n아래'],
    ['```\nx = 1\n```', 'x = 1'],
    ['[문서](https://a.com) 참고', '문서 참고'],
    ['**<@7>** 확인', '<@7> 확인'],
    // 평문은 그대로 — 이스케이프를 풀거나 밑줄 문자를 지우지 않는다.
    ['a_b 2*3 #해시 > 인용 \\*', 'a_b 2*3 #해시 > 인용 \\*'],
    ['첫 줄\n\n셋째 줄', '첫 줄\n\n셋째 줄'],
    ['2024. 10. 25. 회의', '2024. 10. 25. 회의'],
    ['', ''],
    // 한국어 굵게(WP-1633) — 닫는 ** 앞이 문장부호이고 뒤에 조사가 붙어도 굵게로 읽는다(기호가 남지 않는다).
    ['**설정(A)**을 눌러요', '설정(A)을 눌러요'],
    ['**"허용"**으로', '"허용"으로'],
    ['**`VBR`**을', 'VBR을'],
  ])('%j', (body, plain) => {
    expect(stripChatMarkdown(body)).toBe(plain);
  });

  it('messagePlainText 는 서식을 빼고 멘션을 이름으로', () => {
    expect(messagePlainText('**<@7>** 님 `확인`', [{ id: 7, name: '김철수', kind: 'HUMAN' }])).toBe('@김철수 님 확인');
  });
});

// 파싱 결과 캐시(WP-2543) — 같은 본문을 다시 파싱하지 않는다(대화를 열 때마다 행이 새로 마운트되고, 내 메시지 접근 이름이 같은 본문을 또 읽는다).
describe('parseChatMarkdown 캐시', () => {
  it('같은 본문은 같은 결과를 돌려주고, 다른 본문은 따로 파싱한다', () => {
    const a = parseChatMarkdown('**굵게** 캐시 확인');
    expect(parseChatMarkdown('**굵게** 캐시 확인')).toBe(a);
    const b = parseChatMarkdown('다른 본문');
    expect(b).not.toBe(a);
    expect(stripChatMarkdown('**굵게** 캐시 확인')).toBe('굵게 캐시 확인');
    expect(stripChatMarkdown('다른 본문')).toBe('다른 본문');
  });

  it('신원이 바뀌면(로그아웃·다른 사람 로그인) 비운다', () => {
    const first = parseChatMarkdown('앞 사용자의 본문');
    emitIdentityChange();
    expect(parseChatMarkdown('앞 사용자의 본문')).not.toBe(first);
  });

  it('긴 본문은 담지 않아도 결과는 같다', () => {
    const long = '긴 본문 '.repeat(600);
    const first = parseChatMarkdown(long);
    expect(first.source).toBe(long);
    // 한도(2000자)를 넘는 본문은 담지 않으므로 다시 파싱해 새 객체가 나온다 — 한도가 사라지면 이 단언이 깨진다.
    expect(parseChatMarkdown(long)).not.toBe(first);
    expect(parseChatMarkdown(long).tree).toEqual(first.tree);
    // 한도 이하(2000자 정확히)는 담긴다.
    const atLimit = '가'.repeat(2000);
    expect(parseChatMarkdown(atLimit)).toBe(parseChatMarkdown(atLimit));
  });

  it('최근에 쓴 본문은 항목 수 제한을 넘겨도 남고, 안 쓴 것부터 밀려난다', () => {
    const hot = parseChatMarkdown('자주 쓰는 본문');
    const cold = parseChatMarkdown('안 쓰는 본문');
    for (let i = 0; i < 450; i++) {
      parseChatMarkdown(`채움 ${i}`);
      if (i % 50 === 0) parseChatMarkdown('자주 쓰는 본문'); // 최근 사용으로 갱신
    }
    expect(parseChatMarkdown('자주 쓰는 본문')).toBe(hot);
    expect(parseChatMarkdown('안 쓰는 본문')).not.toBe(cold);
  });

  it('항목 수 제한을 넘기면 오래 안 쓴 것부터 버려도 결과는 같다', () => {
    const first = parseChatMarkdown('맨 처음 본문');
    for (let i = 0; i < 450; i++) parseChatMarkdown(`채우기 본문 ${i}`);
    const again = parseChatMarkdown('맨 처음 본문');
    expect(again).not.toBe(first); // 밀려나 다시 파싱
    expect(again.tree).toEqual(first.tree);
  });
});
