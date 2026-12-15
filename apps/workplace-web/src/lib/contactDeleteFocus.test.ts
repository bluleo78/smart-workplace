import { describe, expect, it } from 'vitest';

import { pickContactAfterDelete } from './contactDeleteFocus';

// WP-2875: 연락처 삭제 뒤 초점을 받을 인접 행 고르기 검증
const list = [
  { type: 'MEMBER', id: 1 },
  { type: 'EXTERNAL', id: 1 },
  { type: 'EXTERNAL', id: 2 },
];

describe('pickContactAfterDelete', () => {
  it('가운데를 지우면 다음 행', () => {
    expect(pickContactAfterDelete(list, { type: 'EXTERNAL', id: 1 })).toBe(list[2]);
  });
  it('마지막을 지우면 이전 행', () => {
    expect(pickContactAfterDelete(list, { type: 'EXTERNAL', id: 2 })).toBe(list[1]);
  });
  it('하나뿐이면 null', () => {
    expect(pickContactAfterDelete([list[0]], { type: 'MEMBER', id: 1 })).toBeNull();
  });
  it('목록에 없으면 null', () => {
    expect(pickContactAfterDelete(list, { type: 'EXTERNAL', id: 9 })).toBeNull();
  });
  it('type 이 다르면 같은 id 라도 다른 항목', () => {
    expect(pickContactAfterDelete(list, { type: 'MEMBER', id: 1 })).toBe(list[1]);
    expect(pickContactAfterDelete(list, { type: 'EXTERNAL', id: 1 })).toBe(list[2]);
  });
});
