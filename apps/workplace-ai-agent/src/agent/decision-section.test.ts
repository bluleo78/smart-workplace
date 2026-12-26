import { describe, expect, it } from 'vitest';
import { buildDecisionHeadingRe, clipQuestion, hasDecisionSection } from './decision-section.js';

// WP-1376: 「정해 주세요」 절 판별 — 제목 모양은 관대하게, 결과 맨 끝 절이어야 하고, 비었거나 「없음」뿐이면 질문이 아니다.
describe('hasDecisionSection', () => {
  it('#~#### 제목, 앞 공백, 굵게 감싼 제목, 띄어쓰기 빠짐, 끝 콜론을 받는다', () => {
    for (const h of [
      '# 정해 주세요', '## 정해 주세요', '### 정해 주세요', '#### 정해 주세요', '  ## 정해 주세요  ', '## **정해 주세요**',
      '##정해주세요', '## 정해 주세요:',
    ]) {
      expect(hasDecisionSection(`결과\n\n${h}\n1. 회신할까요?`), h).toBe(true);
    }
  });

  it('굵게만 쓴 줄(**정해 주세요**, 콜론 포함)도 절 제목으로 본다', () => {
    for (const h of ['**정해 주세요**', '**정해 주세요:**', '**정해 주세요**:', '__정해주세요__']) {
      expect(hasDecisionSection(`## 정리\n- 메일 3건\n\n${h}\n1. 회신할까요?`), h).toBe(true);
    }
  });

  it('##### 이상 제목이나 본문 속 「정해 주세요」는 절로 보지 않는다', () => {
    expect(hasDecisionSection('##### 정해 주세요\n1. 회신할까요?')).toBe(false);
    expect(hasDecisionSection('아래를 정해 주세요\n1. 회신할까요?')).toBe(false);
    expect(hasDecisionSection('**정해 주세요** 회신 여부\n1. 회신할까요?')).toBe(false);
  });

  it('글머리표 항목도 항목으로 본다', () => {
    expect(hasDecisionSection('## 정해 주세요\n- 회신할까요?')).toBe(true);
  });

  it('절이 없거나, 비었거나, 「없음」뿐이거나, 항목이 다음 절에만 있으면 질문이 아니다', () => {
    expect(hasDecisionSection('## 정리\n1. 회신 완료')).toBe(false);
    expect(hasDecisionSection('## 정리\n- 없음\n\n## 정해 주세요\n')).toBe(false);
    expect(hasDecisionSection('## 정해 주세요\n\n   \n')).toBe(false);
    expect(hasDecisionSection('## 정해 주세요\n1. 없음')).toBe(false);
    expect(hasDecisionSection('## 정해 주세요\n- (해당 없음)')).toBe(false);
    expect(hasDecisionSection('## 정해 주세요\n## 제안\n1. 폴더를 나누면 좋겠습니다')).toBe(false);
  });

  it('굵게만 쓴 이름표 줄(**제안**)도 절을 끝낸다 — 그 뒤 항목은 정할 항목이 아니고, 정해 주세요가 마지막 절도 아니다', () => {
    expect(hasDecisionSection('## 정해 주세요\n**제안**\n1. 폴더를 나누면 좋겠습니다')).toBe(false);
    expect(hasDecisionSection('## 정해 주세요\n1. 회신할까요?\n\n**제안**:\n- 폴더를 나누면 좋겠습니다')).toBe(false);
  });

  it('결과 맨 끝 절이어야 한다 — 중간의 「정해 주세요」(인용한 메일 글 등) 뒤에 다른 절이 이어지면 질문이 아니다', () => {
    const quoted = '## 받은 메일\n> 아래 중 하나를 골라 주세요\n\n### 정해 주세요\n1. 회의 시간 A / B\n\n## 오늘 정리\n- 메일 1건 분류';
    expect(hasDecisionSection(quoted)).toBe(false);
    // 뒤에 오는 제목이 비어 있으면(내용 없음) 정해 주세요가 여전히 마지막 절이다. 가로줄도 내용이 아니다.
    expect(hasDecisionSection('## 정해 주세요\n1. 회신할까요?\n\n---\n\n## \n')).toBe(true);
    // 정해 주세요 절이 두 번이면 마지막 것만 본다.
    expect(hasDecisionSection('## 정해 주세요\n1. 회신?\n\n## 정리\n- 끝\n\n## 정해 주세요\n')).toBe(false);
  });

  it('코드 울타리 안 줄은 제목·경계·항목으로 보지 않는다', () => {
    // 울타리 안 「정해 주세요」 제목은 절이 아니다(울타리는 내용이라 마지막 절은 「정리」).
    expect(hasDecisionSection('## 정리\n```\n## 정해 주세요\n1. 회신?\n```')).toBe(false);
    expect(hasDecisionSection('## 정리\n~~~md\n## 정해 주세요\n1. 회신?\n~~~')).toBe(false);
    // 목록 표지와 같은 줄에서 연 울타리도 닫힌 뒤의 절을 가리지 않는다. 그 줄은 여전히 항목이다.
    expect(hasDecisionSection('1. ```\n   npm i\n   ```\n\n## 정해 주세요\n1. 회신?')).toBe(true);
    expect(hasDecisionSection('## 정해 주세요\n1. ```\n   npm i\n   ```')).toBe(true);
    // 닫는 줄은 항목 내용보다 3칸 더 들여 쓴 것까지 받고, 닫지 않아도 항목이 끝나면 코드 블록도 끝난다. 두 자리 번호도 같다.
    for (const mark of ['1. ', '- ', '10. ', '2) ']) {
      const pad = ' '.repeat(mark.length);
      for (const close of [`${pad}\`\`\`\n`, `${pad}   \`\`\`\n`, '']) {
        const text = `${mark}\`\`\`\n${pad}## 정해 주세요\n${pad}npm i\n${close}\n`;
        expect(hasDecisionSection(`${text}## 정해 주세요\n1. 할까요?`), JSON.stringify(text)).toBe(true);
        // 코드 블록 안의 「정해 주세요」는 여전히 절이 아니다.
        expect(hasDecisionSection(`${text}1. 할까요?`), JSON.stringify(text)).toBe(false);
      }
    }
    // 4칸 더 들여 쓴 표지는 코드 글자다.
    expect(hasDecisionSection('1. ```\n   npm i\n       ```\n   ## 정해 주세요\n   1. 회신?')).toBe(false);
    // 울타리 안 항목은 세지 않는다.
    expect(hasDecisionSection('## 정해 주세요\n```\n1. 회신?\n```')).toBe(false);
    // 울타리 안 제목은 절을 끝내지 않는다 — 그 뒤 울타리 밖 항목은 여전히 정해 주세요 절의 항목이다.
    expect(hasDecisionSection('## 정해 주세요\n```\n## 예시\n```\n1. 위 예시대로 보낼까요?')).toBe(true);
  });
});

// 제목 상수에 정규식 특수 문자가 있어도 글자 그대로 맞는다(낱말마다 감싸고 사이 공백은 선택).
describe('buildDecisionHeadingRe', () => {
  it('특수 문자를 글자 그대로 맞추고 낱말 사이 공백은 있어도 없어도 된다', () => {
    const re = buildDecisionHeadingRe('골라 (주세요)?');
    expect(re.test('## 골라 (주세요)?')).toBe(true);
    expect(re.test('## 골라(주세요)?')).toBe(true);
    expect(re.test('## 골라 주세요')).toBe(false);
    expect(re.test('## 골라 (주세요)')).toBe(false);
  });
});

// WP-3626: 긴 질문을 줄여도 「정해 주세요」 절이 온전해야 한다 — 제목이 빠지면 이어 처리 규칙이 달라지고, 항목이 빠지면 보이지 않는 항목을 고른다.
describe('clipQuestion', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. ${i + 1}번 일을 할까요?`).join('\n');

  it('절을 통째로 남기고 앞 글을 줄인다 — 앞 글이 코드 블록이어도 어느 한도에서나', () => {
    const section = `## 정해 주세요\n${items(20)}`;
    for (const before of ['처음 문장'.repeat(200), `처음\n\`\`\`\n${'코드\n'.repeat(300)}\`\`\``]) {
      const text = `${before}\n\n${section}`;
      for (let max = section.length; max < section.length + 300; max++) {
        const out = clipQuestion(text, max);
        expect(out.length).toBeLessThanOrEqual(max);
        expect(out.endsWith(section)).toBe(true);
        expect(hasDecisionSection(out)).toBe(true);
      }
      expect(clipQuestion(text, section.length + 100).startsWith('처음')).toBe(true);
    }
  });

  it('절만으로 한도를 넘으면 제목과 앞 항목을 온전히 남기고 뺐다고 적는다', () => {
    const out = clipQuestion(`앞 글\n\n## 정해 주세요\n${items(100)}`, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out.startsWith('## 정해 주세요\n1. 1번 일을 할까요?\n')).toBe(true);
    expect(out).toMatch(/번 일을 할까요\?\n\n…\(글이 길어 뒤 내용은 넣지 못했습니다/);
    expect(hasDecisionSection(out)).toBe(true);
  });

  it('첫 항목 하나가 한도를 넘거나 절 안의 코드 블록에서 잘려도 절로 남는다', () => {
    for (const body of ['가'.repeat(1000), `이 글을 보낼까요?\n\`\`\`\n${'본문\n'.repeat(300)}\`\`\``]) {
      const out = clipQuestion(`## 정해 주세요\n1. ${body}`, 300);
      expect(out.length).toBeLessThanOrEqual(300);
      expect(hasDecisionSection(out)).toBe(true);
      expect(out.split('```').length % 2).toBe(1);
      expect(out.endsWith('넣지 못했습니다.)')).toBe(true);
      expect(out).toContain('…\n');
    }
  });

  it('항목 가운데에서 자르지 않는다 — 하위 선택지·조건 줄이 빠진 항목은 통째로 뺀다', () => {
    const text = `## 정해 주세요\n1. 하나?\n   - A안: 보낸다\n   - B안: 미룬다\n2. 둘?\n   - A안: 보낸다\n   - B안: ${'가'.repeat(400)}\n3. 셋?`;
    expect(clipQuestion(text, 300)).toBe('## 정해 주세요\n1. 하나?\n   - A안: 보낸다\n   - B안: 미룬다\n\n…(글이 길어 뒤 내용은 넣지 못했습니다.)');
  });

  it('들여 쓰지 않은 선택지 사이에서 자르지 않는다 — 첫 항목과 표지 종류가 같은 줄만 맨 위 항목이다', () => {
    const text = `## 정해 주세요\n1. 하나?\n2. 둘?\n- A안: 보낸다\n- B안: ${'가'.repeat(400)}\n3. 셋?`;
    expect(clipQuestion(text, 300)).toBe('## 정해 주세요\n1. 하나?\n\n…(글이 길어 뒤 내용은 넣지 못했습니다.)');
  });

  it('마지막 항목 뒤의 긴 글만 넘치면 마지막 항목까지 남긴다', () => {
    const text = `## 정해 주세요\n1. 하나?\n2. 둘?\n   - A안\n\n${'참고 '.repeat(200)}`;
    expect(clipQuestion(text, 300)).toBe('## 정해 주세요\n1. 하나?\n2. 둘?\n   - A안\n\n…(글이 길어 마지막 항목 뒤의 글은 넣지 못했습니다. 선택지나 조건이 있었을 수 있습니다.)');
  });

  it('마지막 항목 뒤 글에 선택지 목록이 이어지면 그 앞에서 자르지 않는다 — 선택지가 빠진 항목은 통째로 뺀다', () => {
    const text = `## 정해 주세요\n1. 하나?\n2. 둘?\n\n아래에서 골라 주세요.\n- A안\n- B안: ${'가'.repeat(400)}`;
    expect(clipQuestion(text, 300)).toBe('## 정해 주세요\n1. 하나?\n\n…(글이 길어 뒤 내용은 넣지 못했습니다.)');
  });

  it('표지가 같은 선택지 사이에서도 자르지 않는다 — 구분 기호가 다르거나 번호가 다시 시작하면 하위 선택지다', () => {
    const long = '가'.repeat(400);
    for (const options of [`1) A안\n2) B안 ${long}`, `1. A안\n2. B안 ${long}`]) {
      const out = clipQuestion(`## 정해 주세요\n1. 하나?\n${options}\n2. 둘?`, 300);
      expect(out.length).toBeLessThanOrEqual(300);
      // 선택지 B 의 앞부분이 보이고 「…」로 잘린 것을 알린다.
      expect(out).toMatch(/A안\n2[.)] B안 가+…\n/);
    }
  });

  it('번호 항목 앞의 글머리표 메모는 항목으로 보지 않는다', () => {
    const text = `## 정해 주세요\n- 참고1\n- 참고2\n\n1. 하나?\n2. 둘?\n3. ${'가'.repeat(400)}`;
    expect(clipQuestion(text, 300)).toBe('## 정해 주세요\n- 참고1\n- 참고2\n\n1. 하나?\n2. 둘?\n\n…(글이 길어 뒤 내용은 넣지 못했습니다.)');
  });

  it('첫 항목이 「없음」이면 정할 것이 있는 첫 항목을 남긴다', () => {
    const out = clipQuestion(`## 정해 주세요\n1. 없음\n2. 할까요? ${'가'.repeat(400)}`, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out).toContain('2. 할까요? 가');
    expect(hasDecisionSection(out)).toBe(true);
  });

  it('첫 항목을 자를 때 들여 쓴 코드 블록은 같은 들여쓰기로 닫고, 반쪽 인라인 코드가 있어도 한도를 넘지 않는다', () => {
    const fenced = `1. 보낼까요?\n   \`\`\`\n${'   본문\n'.repeat(300)}   \`\`\``;
    const inline = `1. 실행할까요?\n   \`\`\`${'npm run build '.repeat(80)}\`\`\``;
    for (const item of [fenced, inline]) {
      for (let max = 120; max < 600; max++) {
        const out = clipQuestion(`## 정해 주세요\n${item}`, max);
        const fences = out.split('\n').filter((l) => l.includes('```'));
        expect(out.length).toBeLessThanOrEqual(max);
        expect(out.endsWith('넣지 못했습니다.)')).toBe(true);
        expect(fences).toEqual(item === fenced ? ['   ```', '   ```'] : []);
        // 「…」는 닫는 울타리 뒤에 둔다 — 코드 안의 들여 쓰지 않은 줄은 목록 항목을 끝낸다.
        if (item === fenced) expect(out).toContain('   ```\n…\n');
      }
    }
  });

  it('항목 앞 글이 한도를 채워도 첫 항목은 남는다', () => {
    const out = clipQuestion(`## 정해 주세요\n${'설명 '.repeat(300)}\n\n1. 할까요?\n2. 둘`, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out).toContain('\n1. 할까요?\n');
    expect(hasDecisionSection(out)).toBe(true);
  });

  it('항목 앞 글이 길면 그 글을 줄여 들어가는 항목을 모두 남긴다 — 항목이 다 남으면 뺐다고 적지 않는다', () => {
    const lead = '설명 '.repeat(1500);
    const all = clipQuestion(`## 정해 주세요\n${lead}\n\n${items(5)}`, 3000);
    expect(all.length).toBeLessThanOrEqual(3000);
    expect(all.endsWith(items(5))).toBe(true);
    const some = clipQuestion(`## 정해 주세요\n${lead}\n\n${items(300)}`, 1000);
    expect(some.length).toBeLessThanOrEqual(1000);
    expect(some).toMatch(/\n30\. 30번 일을 할까요\?\n[^]*번 일을 할까요\?\n\n…\(글이 길어 뒤 내용은/);
  });

  it('첫 항목이 긴 인라인 코드로 시작해도 항목이 사라지지 않는다', () => {
    const out = clipQuestion(`## 정해 주세요\n1. \`\`\`${'npm run '.repeat(100)}\`\`\` 실행할까요?\n2. 둘?`, 600);
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out.startsWith('## 정해 주세요\n1. npm run npm run')).toBe(true);
    expect(hasDecisionSection(out)).toBe(true);
  });

  it('절이 없으면 가운데를 줄인다', () => {
    const out = clipQuestion(`처음${'다'.repeat(500)}보낼까요?`, 100);
    expect(out).toMatch(/^처음다+…다+보낼까요\?$/);
    expect(out).toHaveLength(100);
  });
});
