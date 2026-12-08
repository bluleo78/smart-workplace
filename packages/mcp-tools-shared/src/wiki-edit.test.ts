import { describe, expect, it } from 'vitest';
import { applyWikiEdits, buildMergeDiff, countChangedLines, diffLines, parseHeadings, sectionRange } from './wiki-edit.js';

const lines = (s: string) => s.split('\n');

describe('parseHeadings (WP-2505)', () => {
  it('코드 펜스 밖의 ATX 제목만 줄 번호(1부터)와 함께 찾는다', () => {
    const body = ['# 제목', '본문', '```', '# 펜스 안', '```', '## 둘째 ##', '    # 들여쓰기 4칸은 코드', '~~~md', '# 물결 펜스 안', '~~~', '### 셋째'].join('\n');
    expect(parseHeadings(lines(body))).toEqual([
      { level: 1, title: '제목', line: 1 },
      { level: 2, title: '둘째', line: 6 },
      { level: 3, title: '셋째', line: 11 },
    ]);
  });

  it('여는 펜스보다 짧은 줄은 펜스를 닫지 못한다', () => {
    const body = ['````', '```', '# 아직 펜스 안', '````', '# 밖'].join('\n');
    expect(parseHeadings(lines(body)).map((h) => h.title)).toEqual(['밖']);
  });
});

describe('sectionRange', () => {
  it('같은 단계 이하 다음 제목 전까지, 하위 제목은 포함한다', () => {
    const ls = ['# A', '## B', 'x', '### C', 'y', '## D', 'z'];
    const hs = parseHeadings(ls);
    expect(sectionRange(ls, hs, hs[1])).toEqual([1, 5]);
    expect(sectionRange(ls, hs, hs[0])).toEqual([0, 7]);
  });
});

describe('applyWikiEdits (WP-2505)', () => {
  it('oldText 가 한 번 나오면 그 글만 바꾼다', () => {
    expect(applyWikiEdits('계약 기간은 1년\n다음', [{ oldText: '계약 기간은 1년', newText: '계약 기간은 2년' }])).toBe('계약 기간은 2년\n다음');
  });

  it('newText 의 $& 같은 패턴을 풀지 않는다', () => {
    expect(applyWikiEdits('a b', [{ oldText: 'a', newText: '$&$1' }])).toBe('$&$1 b');
  });

  it('찾지 못함·여러 번 나옴·빈 oldText 는 던진다', () => {
    expect(() => applyWikiEdits('abc', [{ oldText: 'x', newText: 'y' }])).toThrow('찾지 못했습니다');
    expect(() => applyWikiEdits('a a', [{ oldText: 'a', newText: 'b' }])).toThrow('2번 나옵니다');
    expect(() => applyWikiEdits('a', [{ oldText: '', newText: 'b' }])).toThrow('비어 있습니다');
  });

  it('여러 edit 은 앞에서부터 차례로 적용해 앞 edit 이 만든 글을 뒤가 찾는다', () => {
    expect(
      applyWikiEdits('one', [
        { oldText: 'one', newText: 'two' },
        { oldText: 'two', newText: 'three' },
      ]),
    ).toBe('three');
  });

  it('섹션 교체: 제목부터 같은 단계 이하 다음 제목 전까지를 갈아 끼운다', () => {
    const body = ['# 문서', '## 일정', '- 12월 1일', '### 세부', '- x', '## 비용', '- 3원'].join('\n');
    const out = applyWikiEdits(body, [{ section: '## 일정', content: '## 일정\n- 12월 15일 오픈' }]);
    expect(out).toBe(['# 문서', '## 일정', '- 12월 15일 오픈', '## 비용', '- 3원'].join('\n'));
  });

  it('섹션 교체: 단계 없이 제목 글자만 써도 되고 마지막 섹션은 끝까지 간다', () => {
    expect(applyWikiEdits('# A\n본문\n# B\n끝', [{ section: 'B', content: '# B\n새 끝\n' }])).toBe('# A\n본문\n# B\n새 끝');
  });

  it('섹션 교체: 제목이 없으면 오류, 둘 이상이면 후보 줄 번호를 알려 준다', () => {
    expect(() => applyWikiEdits('# A', [{ section: '## 없음', content: 'x' }])).toThrow('찾지 못했습니다');
    const dup = '## 일정\nx\n# 다른\n## 일정\ny';
    expect(() => applyWikiEdits(dup, [{ section: '일정', content: 'z' }])).toThrow('줄 1, 4');
    // 단계를 붙이면 구분되지 않는 같은 단계 둘은 여전히 모호하다
    expect(() => applyWikiEdits(dup, [{ section: '## 일정', content: 'z' }])).toThrow('2곳');
  });

  it('섹션 교체: content 가 비면 섹션을 지우고, CRLF 본문도 제목을 찾는다', () => {
    expect(applyWikiEdits('# A\n## 비용\n- 3원\n## 끝', [{ section: '## 비용', content: '' }])).toBe('# A\n## 끝');
    expect(applyWikiEdits('# A\r\n## 일정\r\nx\r\n## 끝', [{ section: '일정', content: '## 일정\ny' }])).toBe('# A\r\n## 일정\r\ny\r\n## 끝');
  });

  it('섹션 교체: 코드 펜스 안의 # 줄은 제목이 아니다', () => {
    const body = ['## 일정', '```', '# 주석', '```', '## 끝'].join('\n');
    expect(applyWikiEdits(body, [{ section: '일정', content: '## 일정\n새' }])).toBe('## 일정\n새\n## 끝');
    expect(() => applyWikiEdits(body, [{ section: '주석', content: 'x' }])).toThrow('찾지 못했습니다');
  });
});

describe('diffLines·countChangedLines', () => {
  it('한 줄을 고치면 1, 같으면 0, 덩어리 둘이면 합이다', () => {
    expect(countChangedLines('a\nb\nc', 'a\nb\nc')).toBe(0);
    expect(countChangedLines('a\nb\nc', 'a\nB\nc')).toBe(1);
    expect(countChangedLines('a\nb\nc\nd\ne', 'A\nb\nc\nd\nE')).toBe(2);
    expect(countChangedLines('a\nb', 'a\nb\nc\nd')).toBe(2);
  });

  it('3,000줄에서 한 줄만 바뀐 것을 덩어리 하나로 찾는다', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`);
    const after = [...before];
    after[1500] = '계약 기간은 2년';
    expect(diffLines(before, after)).toEqual([{ beforeStart: 1500, beforeEnd: 1501, afterStart: 1500, afterEnd: 1501 }]);
  });

  it('멀리 떨어진 두 곳도 가운데를 통째로 바뀐 것으로 세지 않는다', () => {
    const before = Array.from({ length: 2000 }, (_, i) => `줄 ${i}`).join('\n');
    const afterLines = before.split('\n');
    afterLines[10] = 'X';
    afterLines[1990] = 'Y';
    expect(countChangedLines(before, afterLines.join('\n'))).toBe(2);
  });
});

describe('buildMergeDiff', () => {
  const original = 'a\nb\nc\nd\ne\nf\ng';
  it('내 edit 이 바꾼 줄만 다른 것은 빈 차이, 남이 바꾼 줄은 앞뒤 2줄과 함께 싣는다', () => {
    const submitted = 'a\nB\nc\nd\ne\nf\ng'; // 내가 b → B
    expect(buildMergeDiff(original, submitted, submitted)).toBe('');
    const saved = 'a\nB\nc\nd\nE\nf\ng'; // 남이 e → E
    const diff = buildMergeDiff(original, submitted, saved);
    expect(diff).toContain('@@ 줄 5 @@');
    expect(diff).toContain('- e');
    expect(diff).toContain('+ E');
    expect(diff).toContain('  c');
    expect(diff).not.toContain('  a');
  });

  it('4,000자에서 자른다', () => {
    const big = Array.from({ length: 400 }, (_, i) => `줄 ${i} ${'x'.repeat(20)}`).join('\n');
    const changed = big.split('\n').map((l, i) => (i % 2 ? l : `남 ${l}`)).join('\n');
    const diff = buildMergeDiff(big, big, changed);
    expect(diff.length).toBeLessThanOrEqual(4000 + 20);
    expect(diff).toContain('(잘림)');
  });
});

describe('리뷰 반영 (WP-2505)', () => {
  it('겹치는 일치도 센다 — \'ab ab ab\' 의 \'ab ab\' 는 두 번이라 거절한다', () => {
    expect(() => applyWikiEdits('ab ab ab', [{ oldText: 'ab ab', newText: 'x' }])).toThrow('2번 나옵니다');
  });

  it('섹션 교체는 다음 제목 앞 빈 줄을 남긴다(CRLF 본문은 줄 끝도 맞춘다)', () => {
    expect(applyWikiEdits('## A\n- 1\n\n## B\n- 2', [{ section: '## A', content: '## A\n- 9' }])).toBe('## A\n- 9\n\n## B\n- 2');
    expect(applyWikiEdits('## A\r\n- 1\r\n\r\n## B', [{ section: '## A', content: '## A\n- 9\n' }])).toBe('## A\r\n- 9\r\n\r\n## B');
  });

  it('닫는 # 이 붙은 제목을 section 으로 줘도 찾고, 본문 제목에 닫는 # 이 있어도 찾는다', () => {
    expect(applyWikiEdits('## 일정 ##\nx\n## 끝', [{ section: '## 일정 ##', content: '## 일정\ny' }])).toBe('## 일정\ny\n## 끝');
    expect(applyWikiEdits('## 일정\nx\n## 끝', [{ section: '## 일정 ##', content: '## 일정\ny' }])).toBe('## 일정\ny\n## 끝');
  });

  it('빈 ATX 제목도 구간 경계이고 #태그 는 제목이 아니다', () => {
    expect(parseHeadings(['## A', 'x', '##', 'y', '#태그']).map((h) => [h.level, h.title, h.line])).toEqual([
      [2, 'A', 1],
      [2, '', 3],
    ]);
    expect(applyWikiEdits('## A\nx\n##\ny', [{ section: '## A', content: '## A\nz' }])).toBe('## A\nz\n##\ny');
  });

  it('setext 제목(===·---)을 제목으로 읽고 구간 경계로 본다 — 목록·가로줄은 아니다', () => {
    expect(parseHeadings(['일정', '===', 'x', '비용', '---', '- 목록', '---', '', '글', '']).map((h) => [h.level, h.title, h.line])).toEqual([
      [1, '일정', 1],
      [2, '비용', 4],
    ]);
    expect(applyWikiEdits('## 일정\nx\n비용\n---\ny', [{ section: '## 일정', content: '## 일정\nz' }])).toBe('## 일정\nz\n비용\n---\ny');
  });
});
