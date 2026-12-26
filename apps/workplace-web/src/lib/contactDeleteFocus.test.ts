import { describe, expect, it } from 'vitest';

import { contactNeighbors } from './contactDeleteFocus';

// WP-2875·WP-3661: 목록에서 빠진 연락처의 이웃 행 고르기 검증
const list = ['MEMBER-1', 'EXTERNAL-1', 'EXTERNAL-2'];

describe('contactNeighbors', () => {
  it('뒤 행이 먼저, 그다음 앞 행', () => {
    expect(contactNeighbors(list, 'EXTERNAL-1')).toEqual(['EXTERNAL-2', 'MEMBER-1']);
  });
  it('마지막이 빠지면 앞 행을 가까운 것부터', () => {
    expect(contactNeighbors(list, 'EXTERNAL-2')).toEqual(['EXTERNAL-1', 'MEMBER-1']);
  });
  it('하나뿐이면 없다', () => {
    expect(contactNeighbors(['MEMBER-1'], 'MEMBER-1')).toEqual([]);
  });
  it('목록에 없으면 없다', () => {
    expect(contactNeighbors(list, 'EXTERNAL-9')).toEqual([]);
  });
  it('type 이 다르면 같은 id 라도 다른 항목', () => {
    expect(contactNeighbors(list, 'MEMBER-1')).toEqual(['EXTERNAL-1', 'EXTERNAL-2']);
  });
});
