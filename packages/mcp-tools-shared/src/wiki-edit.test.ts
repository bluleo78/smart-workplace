import { describe, expect, it } from 'vitest';
import { applyWikiEdits, buildMergeDiff, buildOutline, countChangedLines, countEditLines, applyWikiEditsWithCount, diffLines, myersHunks, parseHeadings, readLineRange, readSection, sectionRange } from './wiki-edit.js';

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

  it('줄바꿈이 섞인 원본: LF·CRLF 구간 어디서든 줄바꿈을 맞춰 찾고 원래 줄끝을 살린다(WP-2631)', () => {
    const src = '<head>\r\n<meta>\r\n</head>\n<body>\n<p>a</p>\n</body>';
    expect(applyWikiEdits(src, [{ oldText: '<body>\n<p>a</p>', newText: '<body>\n<p>b</p>' }])).toBe('<head>\r\n<meta>\r\n</head>\n<body>\n<p>b</p>\n</body>');
    // CRLF 부분은 예전처럼 LF 로 보내도 CRLF 로 맞춰 찾는다
    expect(applyWikiEdits(src, [{ oldText: '<head>\n<meta>', newText: '<head>\n<meta charset="utf-8">' }])).toBe('<head>\r\n<meta charset="utf-8">\r\n</head>\n<body>\n<p>a</p>\n</body>');
  });

  it('줄바꿈이 섞인 원본: 같은 구절이 CRLF·LF 구간에 하나씩 있으면 두 번으로 세어 거절한다(WP-2631 리뷰)', () => {
    const src = '<p>\r\nfoo\r\nbar\r\n</p>\n<p>\nfoo\nbar\n</p>';
    expect(() => applyWikiEdits(src, [{ oldText: 'foo\nbar', newText: 'x' }])).toThrow('2번 나옵니다');
    expect(() => applyWikiEdits(src, [{ oldText: 'foo\r\nbar', newText: 'x' }])).toThrow('2번 나옵니다');
  });

  it('줄바꿈이 섞인 원본: CRLF·LF 경계를 걸친 여러 줄 oldText 도 찾고, 바꾼 글은 줄마다 원래 줄끝을 쓴다(WP-2631 리뷰)', () => {
    const src = 'a\r\nb\nc';
    expect(applyWikiEdits(src, [{ oldText: 'a\nb\nc', newText: 'A\nB\nC' }])).toBe('A\r\nB\nC');
    // 원래보다 줄이 많으면 남는 줄은 마지막 줄끝(\n)을 쓴다
    expect(applyWikiEdits(src, [{ oldText: 'a\nb\nc', newText: 'A\nB\nB2\nC' }])).toBe('A\r\nB\nB2\nC');
    // 한 줄을 여러 줄로 바꾸면 일치 뒤(없으면 앞) 줄끝을 쓴다 — LF 구간이면 LF, CRLF 구간이면 CRLF
    expect(applyWikiEdits(src, [{ oldText: 'c', newText: 'c1\nc2' }])).toBe('a\r\nb\nc1\nc2');
    expect(applyWikiEdits(src, [{ oldText: 'a', newText: 'a1\na2' }])).toBe('a1\r\na2\r\nb\nc');
  });

  it('줄바꿈으로 시작하는 oldText 는 CRLF 하나를 두 번 세지 않는다(WP-2631 리뷰)', () => {
    expect(applyWikiEdits('a\r\nfoo', [{ oldText: '\nfoo', newText: '\nbar' }])).toBe('a\r\nbar');
    expect(applyWikiEdits('x\r\n\r\ny', [{ oldText: '\n\n', newText: '\n' }])).toBe('x\r\ny');
    // 진짜 두 번이면 여전히 거절한다
    expect(() => applyWikiEdits('a\r\nfoo\nb\nfoo', [{ oldText: '\nfoo', newText: 'x' }])).toThrow('2번 나옵니다');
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

  it('LCS 상한을 넘는 3,000줄에서 1줄째·3,000줄째만 바꾸면 2다 (WP-2677)', () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`);
    const after = [...lines];
    after[0] = 'A';
    after[2999] = 'Z';
    expect(countChangedLines(lines.join('\n'), after.join('\n'))).toBe(2);
    expect(diffLines(lines, after)).toEqual([
      { beforeStart: 0, beforeEnd: 1, afterStart: 0, afterEnd: 1 },
      { beforeStart: 2999, beforeEnd: 3000, afterStart: 2999, afterEnd: 3000 },
    ]);
  });

  it('상한을 넘는 가운데에서 더하기·지우기가 섞여도 덩어리 위치가 맞다 (WP-2677)', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`);
    // 0줄째 고침, 1000줄째 앞에 두 줄 더함, 2000줄째 지움, 2999줄째 고침
    const after = ['A', ...before.slice(1, 1000), 'N1', 'N2', ...before.slice(1000, 2000), ...before.slice(2001, 2999), 'Z'];
    expect(diffLines(before, after)).toEqual([
      { beforeStart: 0, beforeEnd: 1, afterStart: 0, afterEnd: 1 },
      { beforeStart: 1000, beforeEnd: 1000, afterStart: 1000, afterEnd: 1002 },
      { beforeStart: 2000, beforeEnd: 2001, afterStart: 2002, afterEnd: 2002 },
      { beforeStart: 2999, beforeEnd: 3000, afterStart: 3000, afterEnd: 3001 },
    ]);
    expect(countChangedLines(before.join('\n'), after.join('\n'))).toBe(5);
  });

  it('앞뒤 같은 줄을 걷은 뒤 상한을 넘어도 head 만큼 밀린 위치를 돌려준다 (WP-2677)', () => {
    const before = Array.from({ length: 3200 }, (_, i) => `줄 ${i}`);
    const after = [...before];
    after[100] = 'A';
    after[3099] = 'Z';
    expect(diffLines(before, after)).toEqual([
      { beforeStart: 100, beforeEnd: 101, afterStart: 100, afterEnd: 101 },
      { beforeStart: 3099, beforeEnd: 3100, afterStart: 3099, afterEnd: 3100 },
    ]);
  });

  it('빈 줄이 반복되는 긴 문서에서도 멀리 떨어진 두 곳은 2다 (WP-2677)', () => {
    const before = Array.from({ length: 4000 }, (_, i) => (i % 2 === 0 ? '' : `줄 ${i}`));
    const after = [...before];
    after[1] = 'A';
    after[3999] = 'Z';
    expect(countChangedLines(before.join('\n'), after.join('\n'))).toBe(2);
  });

  it('상한을 넘는 가운데가 전부 바뀌면 폭주 없이 한 덩어리다 (WP-2677)', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `a${i}`);
    const after = Array.from({ length: 3000 }, (_, i) => `b${i}`);
    // 편집 거리 6000 이 Myers 상한(2000)을 넘어 myersHunks 가 포기하고, diffLines 는 가운데 전체를 한 덩어리로 본다 — 시간 대신 결정적인 결과로 확인한다.
    expect(myersHunks(before, after, 0, 3000, 3000)).toBeNull();
    expect(diffLines(before, after)).toEqual([{ beforeStart: 0, beforeEnd: 3000, afterStart: 0, afterEnd: 3000 }]);
  });

  it('줄 수 차이만으로 Myers 상한을 넘으면 탐색 없이 null 이다 (WP-2677 리뷰 후속)', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`);
    const after = [...before.slice(0, 1500), ...Array.from({ length: 2500 }, (_, i) => `새 ${i}`), ...before.slice(1500)];
    // 비교 상한을 넉넉히 줘도(탐색했다면 2500 회차 전에 상한 2000 에서 멈춘다) 줄 수 차이 2500 > 2000 이라 곧바로 포기한다.
    expect(myersHunks(before, after, 0, 3000, 5500, Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(diffLines(before, after)).toEqual([{ beforeStart: 1500, beforeEnd: 1500, afterStart: 1500, afterEnd: 4000 }]);
  });

  it('Myers 줄 비교 횟수가 상한을 넘으면 null 로 포기한다 (WP-2677 리뷰)', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`);
    const after = [...before];
    after[0] = 'A';
    after[2999] = 'Z';
    // 기본 상한이면 두 덩어리를 찾지만, 비교 상한을 아주 작게 주면 끝까지 가지 못하고 포기한다.
    expect(myersHunks(before, after, 0, 3000, 3000)).toHaveLength(2);
    expect(myersHunks(before, after, 0, 3000, 3000, 10)).toBeNull();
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
      [2, 'x 비용', 3], // 여러 줄 문단은 첫 줄부터 제목이다(WP-2505 -2)
    ]);
    expect(applyWikiEdits('## 일정\nx\n비용\n---\ny', [{ section: '## 일정', content: '## 일정\nz' }])).toBe('## 일정\nz\nx\n비용\n---\ny'); // 두 줄 문단 'x 비용' 이 제목이라 그 첫 줄부터 다음 섹션
  });
});

describe('리뷰 후속 (WP-2505 -2)', () => {
  it('CRLF 본문의 마지막 섹션 교체는 줄 끝을 본문 전체로 맞추고 끝에 \\r 만 남기지 않는다', () => {
    expect(applyWikiEdits('# A\r\nold\r\n# B\r\nlast', [{ section: '# B', content: '# B\nnew\n' }])).toBe('# A\r\nold\r\n# B\r\nnew');
    // 첫 줄이 \r 이 없어도 본문에 CRLF 가 있으면 새 줄은 \r 을 붙인다(끝 줄 제외).
    expect(applyWikiEdits('x\r\n# B\r\nlast\r\n', [{ section: '# B', content: '# B\nn1\nn2' }])).toBe('x\r\n# B\r\nn1\r\nn2\r\n');
  });
  it('여러 줄 문단 setext 제목은 문단 첫 줄부터 제목이다', () => {
    const hs = parseHeadings(lines('앞\n\n첫째 줄\n둘째 줄\n=====\n본문'));
    expect(hs).toEqual([{ level: 1, title: '첫째 줄 둘째 줄', line: 3 }]);
    expect(applyWikiEdits('앞\n\n첫째 줄\n둘째 줄\n=====\n본문', [{ section: '첫째 줄 둘째 줄', content: 'X\n=\n새' }])).toBe('앞\n\nX\n=\n새');
  });
  it('목록·인용의 게으른 이어짐 줄 뒤 --- 는 setext 제목이 아니다', () => {
    expect(parseHeadings(lines('- 항목\n이어짐\n---\n'))).toEqual([]);
    expect(parseHeadings(lines('> 인용\n이어짐\n---\n'))).toEqual([]);
    // 빈 줄 뒤의 새 문단은 다시 제목 후보다.
    expect(parseHeadings(lines('- 항목\n\n문단\n---'))).toEqual([{ level: 2, title: '문단', line: 3 }]);
  });
  it('섹션 지우기(content 빈 문자열)는 뒤 빈 줄까지 지운다', () => {
    expect(applyWikiEdits('# A\n내용\n\n## B\n지움\n\n## C\n끝', [{ section: '## B', content: '' }])).toBe('# A\n내용\n\n## C\n끝');
  });
  it("'## #' 는 닫는 # 만 있는 빈 제목이다", () => {
    expect(parseHeadings(lines('## #\n본문\n## 일정 ##'))).toEqual([
      { level: 2, title: '', line: 1 },
      { level: 2, title: '일정', line: 3 },
    ]);
  });
});

describe('buildOutline (WP-2506)', () => {
  it('코드 펜스 안 # 은 빼고 제목마다 줄 번호와 섹션 줄 수(하위 포함)를 돌려준다', () => {
    const body = ['# A', '```', '# 펜스', '```', '## B', 'x', '# C'].join('\n');
    expect(buildOutline(body)).toEqual({
      totalLines: 7,
      headings: [
        { level: 1, title: 'A', line: 1, lines: 6 },
        { level: 2, title: 'B', line: 5, lines: 2 },
        { level: 1, title: 'C', line: 7, lines: 1 },
      ],
    });
  });
  it('빈 본문은 totalLines 0, 제목 없음', () => {
    expect(buildOutline('')).toEqual({ totalLines: 0, headings: [] });
  });
});

describe('readSection (WP-2506)', () => {
  const body = ['# A', '## B', 'x', '### C', 'y', '## D', 'z'].join('\n');
  it('제목 줄부터 구간 끝까지(하위 제목 포함)와 줄 범위를 돌려준다', () => {
    expect(readSection(body, '## B')).toEqual({ startLine: 2, endLine: 5, text: '## B\nx\n### C\ny' });
    expect(readSection(body, 'D')).toEqual({ startLine: 6, endLine: 7, text: '## D\nz' });
  });
  it('제목이 없으면 던진다', () => {
    expect(() => readSection(body, '없음')).toThrow(/찾지 못했습니다/);
  });
  it('제목이 둘 이상이면 줄 번호를 알리며 던진다', () => {
    expect(() => readSection('## A\n## A\n### A', 'A')).toThrow(/줄 1, 2, 3/);
    expect(() => readSection('## A\n## A\n### A', 'A')).toThrow(/^(?!.*저장하지 않았습니다)/);
  });
});

describe('CRLF 본문 부분 수정 (WP-2506 리뷰 후속 2차)', () => {
  it('부분 읽기로 받은(\\r 없는) 여러 줄 글을 oldText 로 보내도 CRLF 본문에서 찾아 바꾼다', () => {
    const crlf = '# 제목\r\n## 일정\r\n월 회의\r\n## 비용\r\n100원';
    const got = readSection(crlf, '일정').text; // '## 일정\n월 회의\n' — \r 없음
    const out = applyWikiEdits(crlf, [{ oldText: got.trimEnd(), newText: '## 일정\n화 회의' }]);
    expect(out).toBe('# 제목\r\n## 일정\r\n화 회의\r\n## 비용\r\n100원');
  });

  it('LF 본문은 줄바꿈을 건드리지 않고, CRLF 로 보낸 oldText 도 CRLF 본문에서 그대로 맞는다', () => {
    expect(applyWikiEdits('a\nb', [{ oldText: 'a\nb', newText: 'x\ny' }])).toBe('x\ny');
    expect(applyWikiEdits('a\r\nb', [{ oldText: 'a\r\nb', newText: 'x\r\ny' }])).toBe('x\r\ny');
  });
});

describe('CRLF 본문 읽기 (WP-2506 리뷰 후속)', () => {
  it('readSection·readLineRange 가 돌려주는 줄 끝의 \\r 을 지운다', () => {
    const crlf = '# 제목\r\n소개\r\n## 일정\r\n월 회의\r\n';
    expect(readSection(crlf, '일정').text).toBe('## 일정\n월 회의\n');
    expect(readLineRange(crlf, 1, 2).text).toBe('# 제목\n소개');
  });
});

describe('readLineRange (WP-2506)', () => {
  it('offset(1부터)에서 limit 줄을 돌려준다', () => {
    expect(readLineRange('a\nb\nc', 2, 1)).toEqual({ totalLines: 3, startLine: 2, endLine: 2, text: 'b' });
  });
  it('끝을 넘기면 끝까지만', () => {
    expect(readLineRange('a\nb\nc', 2, 10)).toEqual({ totalLines: 3, startLine: 2, endLine: 3, text: 'b\nc' });
  });
  it('범위 밖이면 text 가 빈 문자열', () => {
    expect(readLineRange('a\nb\nc', 5, 2).text).toBe('');
    expect(readLineRange('a\nb\nc', 5, 2).totalLines).toBe(3);
  });
  it('빈 본문은 totalLines 0', () => {
    expect(readLineRange('', 1, 5)).toMatchObject({ totalLines: 0, text: '' });
  });
});

describe('countEditLines (WP-2631 리뷰 후속)', () => {
  it('edit 마다 oldText→newText 줄 diff 를 더한다 — 앞뒤 문맥 줄은 세지 않는다', () => {
    expect(countEditLines([{ oldText: '2025', newText: '2026' }])).toBe(1);
    expect(countEditLines([{ oldText: '<li>a</li>\n<li>b</li>\n<li>2025</li>', newText: '<li>a</li>\n<li>b</li>\n<li>2026</li>' }])).toBe(1);
    expect(countEditLines([{ oldText: 'a', newText: 'a\nb\nc' }, { oldText: 'x\r\ny', newText: 'z' }])).toBe(4);
  });
  it('같은 글·줄끝만 다른 edit 는 세지 않는다', () => {
    expect(countEditLines([{ oldText: 'a', newText: 'a' }])).toBe(0);
    expect(countEditLines([{ oldText: '<p>a</p>\r\n<p>b</p>', newText: '<p>a</p>\n<p>b</p>' }])).toBe(0);
    });
  });

describe('applyWikiEditsWithCount (WP-2668)', () => {
  const long = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`).join('\n');
  const count = (body: string, edits: Parameters<typeof applyWikiEditsWithCount>[1]) => applyWikiEditsWithCount(body, edits).changedLines;
  it('3000줄 노트의 1줄째와 3000줄째를 고치면 2', () => {
    expect(count(long, [{ oldText: '줄 0\n', newText: 'X\n' }, { oldText: '\n줄 2999', newText: '\nY' }])).toBe(2);
  });
  it('앞뒤 문맥 3줄을 넣은 한 줄 수정은 1', () => {
    expect(count(long, [{ oldText: '줄 10\n줄 11\n줄 12\n줄 13\n줄 14\n줄 15\n줄 16', newText: '줄 10\n줄 11\n줄 12\nZ\n줄 14\n줄 15\n줄 16' }])).toBe(1);
  });
  it('섹션 교체와 먼 찾아 바꾸기를 섞으면 바뀐 줄만 센다', () => {
    const body = ['## 일정', '- 1일', '- 2일', '## 메모', ...Array.from({ length: 2500 }, (_, i) => `본문 ${i}`), '## 비용', '- 3원'].join('\n');
    expect(count(body, [{ section: '## 일정', content: '## 일정\n- 15일' }, { oldText: '- 3원', newText: '- 5원' }])).toBe(3);
  });
  it('CRLF 본문에 LF 로 보낸 여러 줄 edit 는 바뀐 줄만 센다', () => {
    const crlf = Array.from({ length: 3000 }, (_, i) => `줄 ${i}`).join('\r\n');
    expect(count(crlf, [{ oldText: '줄 5\n줄 6', newText: '줄 5\nW' }, { oldText: '줄 2990', newText: 'V' }])).toBe(2);
  });
  it('같은 글로 바꾸면 0', () => {
    expect(count(long, [{ oldText: '\n줄 7\n', newText: '\n줄 7\n' }])).toBe(0);
  });
  it('뒤 edit 가 앞 edit 가 넣은 줄을 다시 고쳐도 최종 바뀐 한 줄만 센다(1)', () => {
    expect(count(long, [{ oldText: '줄 100\n', newText: 'A\n' }, { oldText: 'A\n', newText: 'B\n' }])).toBe(1);
  });
  it('짧은 노트에서 고쳤다 되돌린 줄은 세지 않는다', () => {
    expect(count('a\nb\nc', [{ oldText: 'b', newText: 'B' }, { oldText: 'B', newText: 'b' }, { oldText: 'c', newText: 'C' }])).toBe(1);
  });
  it('적용한 본문을 함께 돌려준다 — applyWikiEdits 와 같다', () => {
    const edits = [{ oldText: '줄 3\n', newText: 'X\n' }, { oldText: '줄 2000', newText: 'Y' }];
    expect(applyWikiEditsWithCount(long, edits).text).toBe(applyWikiEdits(long, edits));
  });
  it('전체 diff 가 상한을 넘어 한 덩어리로 떨어지면 edit 마다 센 합을 쓴다', () => {
    // 5000줄 노트의 앞 1100줄을 모두 바꾸고(편집 거리 2200 > Myers 상한) 끝 줄도 바꾼다 — 전체 diff 는 5000줄 한 덩어리, edit 별로는 1100 + 1.
    const lines = Array.from({ length: 5000 }, (_, i) => `줄 ${i}`);
    const body = lines.join('\n');
    const head = lines.slice(0, 1100).join('\n');
    const replaced = lines.slice(0, 1100).map((_, i) => `새 ${i}`).join('\n');
    expect(count(body, [{ oldText: head + '\n', newText: replaced + '\n' }, { oldText: '\n줄 4999', newText: '\n끝' }])).toBe(1101);
  });
  it('뒤 edit 가 실패하면 그 edit 번호로 던진다', () => {
    expect(() => applyWikiEditsWithCount(long, [{ oldText: '줄 1\n', newText: 'X\n' }, { oldText: '없는 글', newText: 'Y' }])).toThrow(/^edits\[1\]/);
  });
});

describe('applyWikiEdits 오류 이름·다시 읽는 도구 옵션 (WP-3059)', () => {
  it('label 을 주면 오류 접두사가 edits[i] 대신 그 이름이 된다', () => {
    expect(() => applyWikiEdits('a\n', [{ oldText: 'x', newText: 'y' }], { label: 'bodyEdits', rereadHint: 'get_issue_detail 로 다시 읽고 맞춰 보세요' })).toThrow(
      /^bodyEdits\[0\]: oldText 를 본문에서 찾지 못했습니다.*get_issue_detail 로 다시 읽고 맞춰 보세요/,
    );
  });
  it('rereadTool 을 주면 섹션 못 찾음 문구의 도구 이름이 바뀐다', () => {
    expect(() => applyWikiEdits('# A\n', [{ section: 'B', content: 'x' }], { label: 'bodyEdits', rereadTool: 'get_issue_detail' })).toThrow(
      new Error("bodyEdits[0]: 제목 'B' 을 찾지 못했습니다 — get_issue_detail 로 본문을 다시 읽고 제목 줄을 그대로 옮기세요. 저장하지 않았습니다."),
    );
  });
  it('옵션이 없으면 지금 문구 그대로다', () => {
    expect(() => applyWikiEdits('# A\n', [{ section: 'B', content: 'x' }])).toThrow(
      new Error("edits[0]: 제목 'B' 을 찾지 못했습니다 — get_wiki_page 로 본문을 다시 읽고 제목 줄을 그대로 옮기세요. 저장하지 않았습니다."),
    );
  });
});
