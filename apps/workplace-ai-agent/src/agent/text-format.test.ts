import { describe, expect, it } from 'vitest';
import { clip, clipMiddle, formatEventRange, formatKstShort, headUtf16, openFence } from './text-format.js';

// WP-1375: 지시문 글 다듬기 도우미 — 서로게이트 쌍을 쪼개지 않는 자르기와 KST 짧은 시각.
describe('text-format', () => {
  it('headUtf16 — max 이하면 그대로, 넘으면 앞 max 글자', () => {
    expect(headUtf16('abc', 3)).toBe('abc');
    expect(headUtf16('abcd', 3)).toBe('abc');
  });

  it('headUtf16 — 자르는 자리가 서로게이트 쌍 가운데면 그 쌍 앞에서 자른다', () => {
    expect(headUtf16('ab😀c', 3)).toBe('ab');
  });

  it('clip — 넘으면 앞부분에 「…」, 서로게이트 쌍은 쪼개지 않는다', () => {
    expect(clip('abc', 3)).toBe('abc');
    expect(clip('abcd', 3)).toBe('abc…');
    expect(clip('ab😀c', 3)).toBe('ab…');
  });

  it('formatKstShort — UTC 시각을 KST yyyy-MM-dd HH:mm 로, 못 읽으면 원문', () => {
    expect(formatKstShort('2026-11-04T15:30:00Z')).toBe('2026-11-05 00:30');
    expect(formatKstShort('nope')).toBe('nope');
  });

  // WP-3627: 확인 카드의 일정 시각 줄.
  it.each([
    ['같은 날', '2026-06-26T01:00:00Z', '2026-06-26T02:00:00Z', false, '2026-06-26(금) 10:00~11:00 KST'],
    ['자정을 넘김', '2026-06-26T23:00:00+09:00', '2026-06-27T01:00:00+09:00', false, '2026-06-26(금) 23:00 ~ 2026-06-27(토) 01:00 KST'],
    ['종일 하루(한국 자정 저장)', '2026-06-25T15:00:00Z', '2026-06-26T15:00:00Z', true, '2026-06-26(금) 종일'],
    ['종일 하루(M365 — UTC 자정 저장)', '2026-06-26T00:00:00Z', '2026-06-27T00:00:00Z', true, '2026-06-26(금) 종일'],
    ['종일 여러 날', '2026-06-25T15:00:00Z', '2026-06-28T15:00:00Z', true, '2026-06-26(금)~2026-06-28(일) 종일'],
    ['종일 여러 날(끝이 23:59)', '2026-06-26T00:00:00+09:00', '2026-06-28T23:59:00+09:00', true, '2026-06-26(금)~2026-06-28(일) 종일'],
    ['종일인데 끝이 시작과 같음', '2026-06-25T15:00:00Z', '2026-06-25T15:00:00Z', true, '2026-06-26(금) 종일'],
    ['읽을 수 없는 값은 원문', 'x', 'y', false, 'x ~ y'],
  ])('formatEventRange %s', (_n, s, e, allDay, expected) => {
    expect(formatEventRange(s, e, allDay)).toBe(expected);
  });

  it('clipMiddle — 한도 안이면 그대로, 넘으면 한도를 꽉 채워 앞과 끝을 남긴다', () => {
    expect(clipMiddle('abc', 3)).toBe('abc');
    expect(clipMiddle('앞'.repeat(50) + '끝'.repeat(50), 31)).toBe(`${'앞'.repeat(10)}…${'끝'.repeat(20)}`);
  });

  it('clipMiddle — 끝부분이 줄 처음에서 시작하면 새 줄에 둔다', () => {
    const tail = '## 제목\n1. 할까요?';
    // 끝에 남는 글이 정확히 tail 이 되는 한도(앞 7 + 「…」 + 끝 14).
    expect(clipMiddle(`${'가'.repeat(50)}\n${tail}`, 1 + tail.length + Math.floor(tail.length / 2))).toBe(`${'가'.repeat(5)}…\n${tail}`);
  });

  // WP-3626: 여는 울타리만 남으면 뒤의 물음이 코드로 보이고, 닫는 울타리만 남아도 뒤 글이 코드가 된다.
  it('clipMiddle — 코드 블록을 어디서 잘라도 물음은 코드 밖, 코드 속 글은 코드 안에 남고 한도를 넘지 않는다', () => {
    const code = '코드속 글\n'.repeat(30);
    for (const mark of ['```', '~~~~']) {
      const text = `앞 글\n${mark}ts\n${code}${mark}\n중간 글\n${mark}\n${code}${mark}\n\n보낼까요?`;
      for (let max = 40; max < text.length; max++) {
        const out = clipMiddle(text, max);
        expect(out.length).toBeLessThanOrEqual(max);
        expect(out.endsWith('보낼까요?')).toBe(true);
        expect(openFence(out)).toBeNull();
        let before = '';
        for (const line of out.split('\n')) {
          if (line.includes('코드속')) expect(openFence(before)).not.toBeNull();
          before += `${line}\n`;
        }
      }
    }
  });

  it('clipMiddle — 줄 처음의 인라인 코드(```npm i```)는 울타리로 보지 않아 물음이 코드가 되거나 사라지지 않는다', () => {
    const inline = '```npm i``` 를 실행했습니다.';
    const short = clipMiddle(`${'요약'.repeat(200)}\n${inline}\n${'설명\n'.repeat(150)}보낼까요?`, 400);
    expect(short).not.toContain('```');
    expect(short.endsWith('보낼까요?')).toBe(true);
    const longLine = clipMiddle(`${'요약'.repeat(200)}\n${inline}${'설명 '.repeat(200)}보낼까요?`, 400);
    expect(longLine).toHaveLength(400);
    expect(longLine.endsWith('보낼까요?')).toBe(true);
  });

  // 들여 쓰지 않은 울타리로 닫으면 목록 항목이 끝나고 새 코드 블록이 열려 뒤의 짝이 모두 어긋난다. 다시 열 때는 반대로 항목을 끝내야
  // 들여 쓰지 않은 「…」 줄이 코드 안에 남는다. openFence 는 들여쓰기를 견주지 않으므로 줄을 직접 본다.
  it('clipMiddle — 목록 항목 안에 들여 쓴 코드 블록은 같은 들여쓰기로 닫고, 다시 여는 울타리는 들여 쓰지 않는다', () => {
    const text = `1. 메일 본문:\n   \`\`\`\n${'   본문 줄\n'.repeat(100)}   \`\`\`\n\n보낼까요?`;
    for (let max = 60; max < text.length; max++) {
      const out = clipMiddle(text, max);
      const fences = out.split('\n').filter((l) => l.includes('```'));
      expect(out.length).toBeLessThanOrEqual(max);
      expect(out.endsWith('보낼까요?')).toBe(true);
      const [close, open] = ['   ```', '```'];
      // 앞쪽이 울타리 앞에서 잘리면 뒤쪽 짝만, 뒤쪽이 울타리 뒤에서 시작하면 앞쪽 짝만 남는다.
      expect([[], [open, close], [close, close], [close, close, open, close]]).toContainEqual(fences);
    }
  });

  it('clipMiddle — 목록 표지와 같은 줄에서 연 울타리도 짝을 맞춘다', () => {
    const text = `1. \`\`\`\n   npm i\n   \`\`\`\n${'설명\n'.repeat(300)}보낼까요?`;
    const out = clipMiddle(text, 300);
    expect(out.split('```')).toHaveLength(3);
    expect(out.endsWith('보낼까요?')).toBe(true);
  });

  it('clipMiddle — 목록 표지와 같은 줄에서 연 울타리를 깊게 닫거나 닫지 않아도, 어디서 자르든 물음이 코드 밖에 남는다', () => {
    for (const close of ['      ```\n', '']) {
      const text = `1. \`\`\`\n${'   코드\n'.repeat(60)}${close}\n보낼까요?`;
      for (let max = 60; max < text.length; max++) {
        const out = clipMiddle(text, max);
        expect(out.length).toBeLessThanOrEqual(max);
        expect(out.endsWith('\n보낼까요?')).toBe(true);
        // 들여 쓰지 않고 다시 연 울타리는 들여 쓰지 않은 울타리로 닫는다.
        expect(out.split('\n').filter((l) => l.startsWith('```')), out).toHaveLength(2);
      }
    }
  });

  it('clipMiddle — 「…」 바로 뒤에 2번 이후 항목이 오면 빈 줄을 두어 목록으로 남긴다', () => {
    const text = `1. ${'가'.repeat(100)}\n2. 둘\n3. 셋`;
    // 줄 처음에서 자른 경우와 앞 항목 가운데에서 자른 경우
    expect(clipMiddle(text, 14)).toMatch(/…\n\n2\. 둘\n3\. 셋$/);
    expect(clipMiddle(text, 40)).toMatch(/…가+\n\n2\. 둘\n3\. 셋$/);
    expect(clipMiddle(text, 40).length).toBeLessThanOrEqual(40);
  });

  it('clipMiddle — 줄 처음의 인라인 코드 가운데를 잘라도 반쪽이 울타리가 되지 않고 끝의 물음이 남는다', () => {
    const text = `요약\n\`\`\`${'npm run build '.repeat(30)}\`\`\` 를 실행했습니다.\n${'설명\n'.repeat(300)}보낼까요?`;
    for (let max = 20; max < text.length; max++) {
      const out = clipMiddle(text, max);
      expect(out.length).toBeLessThanOrEqual(max);
      expect(out.endsWith('보낼까요?')).toBe(true);
      expect(openFence(out)).toBeNull();
    }
  });
});
