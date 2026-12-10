// workflow-yaml-edits 의 단위 테스트(WP-2232) — 원문 접합이 편집 구간 밖의 줄을 1바이트도 바꾸지 않는지,
// path·set·remove·replace 규칙과 실패 문구가 spec 「핵심 규칙」대로인지 합성 픽스처와 고정 정의로 확인한다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  applyWorkflowEdits,
  countWorkflowNodes,
  outlineWorkflow,
  readWorkflowPath,
  workflowEditInput,
  type WorkflowEdit,
} from './workflow-yaml-edits.js';

const src = readFileSync(new URL('./__fixtures__/edits-sample.yaml', import.meta.url), 'utf8');

/** edit 들을 적용한 결과 YAML 만 돌려준다 — 테스트를 짧게 쓰려는 도우미. */
function apply(...edits: WorkflowEdit[]): string {
  return applyWorkflowEdits(src, edits).yaml;
}

/** 앞 headCount 줄과, 원문 tailFrom 번 줄(1부터)부터 끝까지가 결과의 앞·뒤와 그대로 같은지 본다 — 「편집 구간 밖은 그대로」. */
function expectEdgesKept(before: string, after: string, headCount: number, tailFrom: number): void {
  const b = before.split('\n');
  const a = after.split('\n');
  expect(a.slice(0, headCount)).toEqual(b.slice(0, headCount));
  const tail = b.slice(tailFrom - 1);
  expect(a.slice(a.length - tail.length)).toEqual(tail);
}

/** 두 텍스트의 줄 배열에서 달라진 줄 번호(1부터)를 돌려준다 — 줄 수가 같을 때만 쓴다. */
function changedLines(before: string, after: string): number[] {
  const b = before.split('\n');
  const a = after.split('\n');
  expect(a.length).toBe(b.length);
  return b.flatMap((line, i) => (line === a[i] ? [] : [i + 1]));
}

describe('outline·path 읽기', () => {
  it('outline 은 구역과 key 줄 범위', () => {
    const outline = outlineWorkflow(src);
    expect(outline).toContainEqual({
      path: 'nodes.develop',
      startLine: 14,
      endLine: 20,
    });
    expect(outline).toContainEqual({
      path: 'nodes.done',
      startLine: 27,
      endLine: 27,
    });
    expect(outline).toContainEqual({
      path: 'roles.lead',
      startLine: 4,
      endLine: 4,
    });
    expect(outline).toContainEqual({
      path: 'shared.rules',
      startLine: 7,
      endLine: 9,
    });
    expect(outline).toContainEqual({
      path: 'start',
      startLine: 28,
      endLine: 29,
    });
    expect(outline).toContainEqual({
      path: 'schema',
      startLine: 2,
      endLine: 2,
    });
  });

  it('path 읽기 — 칸까지', () => {
    expect(readWorkflowPath(src, 'nodes.develop.instructions')).toMatchObject({
      startLine: 18,
      text: '    instructions: |\n      첫 줄 지시\n      둘째 줄 지시',
    });
  });

  it('path 읽기 — 없는 key 는 형제 목록', () => {
    expect(() => readWorkflowPath(src, 'nodes.nope')).toThrow(/start, develop, review, done/);
  });
});

describe('set', () => {
  const replacedReview = '  review:\n    type: agent\n    name: 검토\n  done: { type: end, name: 끝 }';

  it('set 기존 노드 교체 — 블록 맵', () => {
    const out = apply({
      op: 'set',
      path: 'nodes.review',
      yaml: 'type: agent\nname: 검토',
    });
    expect(out).toContain(replacedReview);
    expectEdgesKept(src, out, 21, 27);
  });

  it('set 한 줄 블록 맵도 다음 줄로', () => {
    const out = apply({ op: 'set', path: 'nodes.done', yaml: 'type: end' });
    expect(out).toContain('  done:\n    type: end\n');
    expect(out).not.toContain('done: type: end');
  });

  it('set 흐름 맵은 한 줄', () => {
    const out = apply({
      op: 'set',
      path: 'nodes.review',
      yaml: '{ type: end, name: 끝2 }',
    });
    expect(out).toContain('  review: { type: end, name: 끝2 }\n  done:');
  });

  it('set key 까지 보낸 스니펫은 key 를 벗긴다', () => {
    const stripped = apply({
      op: 'set',
      path: 'nodes.review',
      yaml: 'review:\n  type: agent\n  name: 검토',
    });
    const plain = apply({
      op: 'set',
      path: 'nodes.review',
      yaml: 'type: agent\nname: 검토',
    });
    expect(stripped).toBe(plain);
  });

  it('set 새 노드는 구역 끝', () => {
    const out = apply({
      op: 'set',
      path: 'nodes.extra',
      yaml: 'type: end\nname: 추가',
    });
    expect(out).toContain('  done: { type: end, name: 끝 }\n  extra:\n    type: end\n    name: 추가\nstart:');
  });

  it('set after 로 위치 지정', () => {
    const out = apply({
      op: 'set',
      path: 'nodes.extra',
      yaml: 'type: end',
      after: 'start',
    });
    expect(out).toContain('  start: { type: start, name: 시작 }\n  extra:\n    type: end\n  # develop 설명 주석');
  });

  it('set after 는 기존 key 에 거절', () => {
    expect(() =>
      apply({
        op: 'set',
        path: 'nodes.done',
        yaml: 'type: end',
        after: 'start',
      }),
    ).toThrow();
  });

  it('set 칸 교체 — 블록 스칼라', () => {
    const out = apply({
      op: 'set',
      path: 'nodes.develop.instructions',
      yaml: '|\n  새 지시\n  둘째',
    });
    expect(out).toContain('    instructions: |\n      새 지시\n      둘째\n\n  review:');
  });

  it('set 칸 추가', () => {
    const out = apply({ op: 'set', path: 'nodes.review.owner', yaml: 'dev' });
    expect(out).toContain('      accept: { to: done }\n    owner: dev\n  done:');
  });

  it('set 블록 스칼라 마지막 칸인 노드 교체', () => {
    const out = apply({
      op: 'set',
      path: 'nodes.develop',
      yaml: 'type: agent\nname: 개발2',
    });
    expect(out).toContain('  # develop 설명 주석\n  develop:\n    type: agent\n    name: 개발2\n\n  review:');
  });

  it('set 흐름 맵 부모의 칸은 거절', () => {
    expect(() => apply({ op: 'set', path: 'nodes.done.name', yaml: 'x' })).toThrow(/failedEdit 0.*nodes\.done/);
  });

  it('set 여러 줄 일반 스칼라는 거절', () => {
    expect(() =>
      apply({
        op: 'set',
        path: 'nodes.develop.instructions',
        yaml: '한 줄\n두 줄',
      }),
    ).toThrow();
  });

  it('set 구역 start 교체', () => {
    const out = apply({
      op: 'set',
      path: 'start',
      yaml: '- { when: { assigneeRole: lead }, to: review }',
    });
    expect(out.endsWith('start:\n  - { when: { assigneeRole: lead }, to: review }\n')).toBe(true);
  });

  it('set roles 흐름 맵 교체는 이웃 정렬을 건드리지 않는다', () => {
    const out = apply({
      op: 'set',
      path: 'roles.dev',
      yaml: '{ name: 개발팀, members: [c@x.kr] }',
    });
    expect(out.split('\n')[3]).toBe(src.split('\n')[3]);
    expect(out).toContain('  dev: { name: 개발팀, members: [c@x.kr] }');
  });
});

describe('remove', () => {
  it('remove 노드 — 위 주석은 남긴다', () => {
    const out = apply({ op: 'remove', path: 'nodes.develop' });
    expect(out).not.toContain('첫 줄 지시');
    expect(out).toContain('  # develop 설명 주석\n');
    const tail = src.slice(src.indexOf('  review:'));
    expect(out.endsWith(tail)).toBe(true);
  });

  it('remove 칸', () => {
    const out = apply({ op: 'remove', path: 'nodes.develop.use' });
    const lines = src.split('\n');
    lines.splice(16, 1);
    expect(out).toBe(lines.join('\n'));
  });

  it('remove 없는 path 는 형제 목록', () => {
    expect(() => apply({ op: 'remove', path: 'nodes.nope' })).toThrow(
      /failedEdit 0.*nope.*start, develop, review, done.*아무것도 저장하지 않았습니다/,
    );
  });

  it('remove 구역은 거절', () => {
    expect(() => apply({ op: 'remove', path: 'start' })).toThrow();
  });
});

describe('replace', () => {
  it('replace 한 곳', () => {
    const out = apply({
      op: 'replace',
      oldString: '둘째 줄 지시',
      newString: '둘째 줄 고침',
    });
    expect(changedLines(src, out)).toEqual([20]);
  });

  it('replace 0곳이면 가장 비슷한 줄', () => {
    let message = '';
    try {
      apply({ op: 'replace', oldString: '둘째 줄 지사', newString: 'x' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('0곳');
    expect(message).toContain('20');
    expect(message).toContain('둘째 줄 지시');
  });

  it('replace 여러 곳이면 줄 번호', () => {
    let message = '';
    try {
      apply({ op: 'replace', oldString: 'type: agent', newString: 'x' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('2곳');
    expect(message).toContain('15');
    expect(message).toContain('23');
  });

  it('replace path 범위로 좁히면 한 곳', () => {
    const out = apply({
      op: 'replace',
      path: 'nodes.review',
      oldString: 'type: agent',
      newString: 'type: human',
    });
    expect(changedLines(src, out)).toEqual([23]);
  });

  it('replaceAll', () => {
    const out = apply({
      op: 'replace',
      oldString: 'type: agent',
      newString: 'type: human',
      replaceAll: true,
    });
    expect(out).not.toContain('type: agent');
    expect(() =>
      apply({
        op: 'replace',
        oldString: '없는 글자',
        newString: 'x',
        replaceAll: true,
      }),
    ).toThrow();
  });
});

describe('여러 edit·스키마', () => {
  it('차례로 적용', () => {
    const out = apply(
      { op: 'replace', oldString: '첫 줄 지시', newString: '새 지시' },
      { op: 'replace', oldString: '새 지시', newString: '최종 지시' },
    );
    expect(out).toContain('최종 지시');
  });

  it('원자성 — 뒤 edit 실패 번호', () => {
    expect(() =>
      apply({ op: 'replace', oldString: '첫 줄 지시', newString: 'a' }, { op: 'remove', path: 'nodes.nope' }),
    ).toThrow(/failedEdit 1/);
  });

  it('op 별 필수 칸', () => {
    expect(workflowEditInput.safeParse({ op: 'set', path: 'nodes.a' }).success).toBe(false);
    expect(workflowEditInput.safeParse({ op: 'replace', oldString: 'a' }).success).toBe(false);
    expect(workflowEditInput.safeParse({ op: 'remove' }).success).toBe(false);
  });
});

describe('그 밖', () => {
  it('문법 오류 원문에도 path 없는 replace 는 된다', () => {
    const broken = 'a: [1\nb: 2\n';
    const { yaml } = applyWorkflowEdits(broken, [{ op: 'replace', oldString: '[1', newString: '[1]' }]);
    expect(yaml).toBe('a: [1]\nb: 2\n');
    expect(() => applyWorkflowEdits(broken, [{ op: 'set', path: 'b', yaml: '3' }])).toThrow();
  });

  it('changed 문맥', () => {
    const { changed } = applyWorkflowEdits(src, [
      { op: 'replace', oldString: '둘째 줄 지시', newString: '둘째 줄 고침' },
    ]);
    expect(changed[0]).toEqual({
      edit: 0,
      lines: '20–20',
      context: '18|     instructions: |\n19|       첫 줄 지시\n20|       둘째 줄 고침\n21| \n22|   review:',
    });
  });

  it('countWorkflowNodes', () => {
    expect(countWorkflowNodes(src)).toBe(4);
    expect(countWorkflowNodes('a: [')).toBeUndefined(); // 파싱 실패 — 셀 수 없음
    expect(countWorkflowNodes('name: x\n')).toBeNull(); // nodes 없음
  });

// 고정 정의(WP-2649) — develop.instructions 가 5줄 이상 블록이고 done 이 흐름 맵인 정의. 저장소 사본 대신 쓴다.
const FIXED_DEFINITION = [
  'schema: genia/workflow@1',
  'name: 고정 정의',
  'start: develop',
  'nodes:',
  '  develop:',
  '    type: agent_task',
  '    name: 개발',
  '    instructions: |',
  '      첫째 줄 — 작업 범위를 읽는다',
  '      둘째 줄 — 워크트리를 만든다',
  '      셋째 줄 — 테스트를 먼저 쓴다',
  '      넷째 줄 — 구현한다',
  '      다섯째 줄 — PR 로 올린다',
  '    outcomes:',
  '      done:',
  '        name: 완료',
  '        to: done',
  '  done: { type: end, name: 끝 }',
  '',
].join('\n');

  it('고정 정의 — 범위 밖 줄은 그대로', () => {
    const real = FIXED_DEFINITION;

    // develop instructions 안에서 한 번만 나오는(그리고 파일 전체에서도 고유한) 줄을 골라 범위를 좁혀 고친다 → 정확히 1줄만 달라진다.
    const block = readWorkflowPath(real, 'nodes.develop.instructions').text.split('\n').slice(1);
    const blockText = block.join('\n');
    const unique = block.find(
      (line) => line.trim().length > 0 && real.split(line).length === 2 && blockText.split(line.trim()).length === 2,
    );
    expect(unique).toBeDefined();
    const target = unique!.trim();
    const replaced = applyWorkflowEdits(real, [
      {
        op: 'replace',
        path: 'nodes.develop.instructions',
        oldString: target,
        newString: `${target} (고침)`,
      },
    ]).yaml;
    expect(changedLines(real, replaced)).toHaveLength(1);

    // done 노드를 블록 맵으로 바꿔도 done 구간 밖은 모두 같다.
    const done = outlineWorkflow(real).find((e) => e.path === 'nodes.done')!;
    const setDone = applyWorkflowEdits(real, [{ op: 'set', path: 'nodes.done', yaml: 'type: end\nname: 끝' }]).yaml;
    expectEdgesKept(real, setDone, done.startLine - 1, done.endLine + 1);
    expect(countWorkflowNodes(setDone)).toBe(countWorkflowNodes(real));

    expect(outlineWorkflow(real).map((e) => e.path)).toContain('nodes.develop');
  });
});

describe('path 문법·구역·CRLF (리뷰 fix 1)', () => {
  const grammar =
    /failedEdit 0: path 는 <구역>, <구역>\.<key>, <구역>\.<key>\.<칸> 까지만 받습니다 \(배열 인덱스·JSONPath 불가\) — 아무것도 저장하지 않았습니다/;

  it.each(['nodes.review.outcomes.accept', 'start[0]', 'nodes.develop[0]', '$', 'nodes.1'])(
    'path 문법 밖은 거절 — %s',
    (path) => {
      expect(() => apply({ op: 'set', path, yaml: 'x' })).toThrow(grammar);
      expect(() => apply({ op: 'remove', path })).toThrow(grammar);
      expect(() => apply({ op: 'replace', path, oldString: 'type', newString: 'x' })).toThrow(grammar);
    },
  );

  it('path 읽기도 3단계까지', () => {
    expect(() => readWorkflowPath(src, 'nodes.develop.use.x')).toThrow(
      /^path 는 <구역>, <구역>\.<key>, <구역>\.<key>\.<칸> 까지만 받습니다 \(배열 인덱스·JSONPath 불가\)$/,
    );
  });

  it('set 없는 구역은 거절', () => {
    expect(() => apply({ op: 'set', path: 'strat', yaml: '- x' })).toThrow(/schema, roles, shared, nodes, start/);
  });

  it('CRLF 원문에 LF 여러 줄 oldString', () => {
    const crlf = src.replace(/\n/g, '\r\n');
    const { yaml } = applyWorkflowEdits(crlf, [
      { op: 'replace', oldString: '첫 줄 지시\n      둘째 줄 지시', newString: '하나\n      둘' },
    ]);
    expect(yaml).toContain('      하나\r\n      둘\r\n');
    expect(yaml.replace(/\r\n/g, '')).not.toContain('\n');
  });
});

describe('/code-review 후속', () => {
  // anchor(&x) 를 가진 값을 set·remove 로 바꾸면 다른 곳의 *x 가 갈 곳을 잃는다 — 파서 errors 에는 안 잡혀 저장까지 갔다.
  it('set 이 쓰이는 anchor 를 지우면 거절', () => {
    const anchored = 'name: f\nshared:\n  r: &x hi\n  s: *x\n';
    expect(() => applyWorkflowEdits(anchored, [{ op: 'set', path: 'shared.r', yaml: 'yo' }])).toThrow(/failedEdit 0/);
    expect(() => applyWorkflowEdits(anchored, [{ op: 'remove', path: 'shared.r' }])).toThrow(/failedEdit 0/);
  });
});

describe('PR 리뷰 후속', () => {
  // path 있는 replace 는 원문을 파싱했으니 결과도 YAML 로 읽혀야 한다 — anchor 를 지워 *x 가 갈 곳을 잃은 채 저장되던 구멍.
  it('path 있는 replace 가 깨진 YAML 을 만들면 거절', () => {
    const anchored = 'name: f\nshared:\n  r: &x hi\n  s: *x\n';
    expect(() =>
      applyWorkflowEdits(anchored, [{ op: 'replace', path: 'shared.r', oldString: '&x ', newString: '' }]),
    ).toThrow(/failedEdit 0/);
  });

  it('path 없는 replace 는 여전히 문법 오류 원문을 고칠 수 있다', () => {
    const broken = 'name: f\nnodes: [1\n';
    expect(applyWorkflowEdits(broken, [{ op: 'replace', oldString: '[1', newString: '[2' }]).yaml).toBe(
      'name: f\nnodes: [2\n',
    );
  });

  // 앞 노드의 맨 끝 칸보다 깊이 들여쓴 주석이 다음 노드 key 바로 위에 있으면, 파서는 그 주석과 다음 key 줄 들여쓰기까지 앞 노드 값 범위에 넣는다.
  // 그 주석(과 다음 key 줄)은 다음 노드 것이므로 앞 노드를 지우거나 고쳐도 그대로 남아야 한다.
  const deepComment =
    'nodes:\n  develop:\n    type: ai\n    on:\n      done: review\n      # review 노드 설명\n  review:\n    type: human\n  done:\n    type: end\n';
  const deepCommentBlank =
    'nodes:\n  develop:\n    type: ai\n    on:\n      done: review\n      # review 노드 설명\n\n  review:\n    type: human\n';

  it('remove 앞 노드 — 다음 노드 위 깊은 주석과 key 줄은 남는다', () => {
    const tail = deepComment.slice(deepComment.indexOf('      # review'));
    expect(applyWorkflowEdits(deepComment, [{ op: 'remove', path: 'nodes.develop' }]).yaml).toBe(`nodes:\n${tail}`);
    const tailBlank = deepCommentBlank.slice(deepCommentBlank.indexOf('      # review'));
    expect(applyWorkflowEdits(deepCommentBlank, [{ op: 'remove', path: 'nodes.develop' }]).yaml).toBe(
      `nodes:\n${tailBlank}`,
    );
  });

  it('set 앞 노드 — 다음 노드 위 깊은 주석은 바이트 그대로', () => {
    const out = applyWorkflowEdits(deepComment, [{ op: 'set', path: 'nodes.develop', yaml: 'type: agent' }]).yaml;
    const tail = deepComment.slice(deepComment.indexOf('      # review'));
    expect(out).toBe(`nodes:\n  develop:\n    type: agent\n${tail}`);
  });

  it('블록 스칼라 끝의 # 줄은 본문이라 남긴다', () => {
    const md = 'nodes:\n  develop:\n    prompt: |\n      본문\n      ## 끝 제목\n  review:\n    type: human\n';
    const out = applyWorkflowEdits(md, [{ op: 'set', path: 'nodes.review', yaml: 'type: agent' }]).yaml;
    expect(out).toBe(md.replace('type: human', 'type: agent'));
    expect(readWorkflowPath(md, 'nodes.develop').text).toBe('  develop:\n    prompt: |\n      본문\n      ## 끝 제목');
    // 값 자체가 블록 스칼라인 pair 도 본문 끝 # 줄을 남긴다.
    expect(readWorkflowPath(md, 'nodes.develop.prompt').text.endsWith('      ## 끝 제목')).toBe(true);
  });
});

describe('2차 리뷰 후속', () => {
  // develop 의 깊은 꼬리 주석은 바로 아래 형제 review 의 머리 주석이다.
  const handed =
    'nodes:\n  develop:\n    type: ai\n    on:\n      done: review\n      # review 노드 설명\n  review:\n    type: human\n';
  /** 결과에서 주석이 여전히 주석(review 바로 위)으로 남았는지와 nodes 값을 함께 본다. */
  function nodesOf(text: string): Record<string, Record<string, unknown>> {
    return parseYaml(text).nodes;
  }

  it('set 이 블록 스칼라로 끝나도 다음 노드 위 주석이 본문에 섞이지 않는다', () => {
    const out = applyWorkflowEdits(handed, [{ op: 'set', path: 'nodes.develop', yaml: 'type: ai\nprompt: |\n  hello' }]).yaml;
    expect(nodesOf(out).develop.prompt).toBe('hello\n');
    expect(out).toContain('# review 노드 설명\n  review:\n    type: human\n');
  });

  it('after 로 넣은 새 key 가 블록 스칼라로 끝나도 주석이 섞이지 않는다', () => {
    const out = applyWorkflowEdits(handed, [
      { op: 'set', path: 'nodes.extra', after: 'develop', yaml: 'type: agent\nprompt: |\n  hi' },
    ]).yaml;
    expect(nodesOf(out).extra.prompt).toBe('hi\n');
    expect(out).toContain('# review 노드 설명\n  review:\n');
  });

  it('remove 로 앞 노드 블록 스칼라 뒤에 붙어도 주석이 섞이지 않는다', () => {
    const src3 =
      'nodes:\n  a:\n    prompt: |\n      x\n  develop:\n    type: ai\n    on:\n      done: review\n      # review 노드 설명\n  review:\n    type: human\n';
    const out = applyWorkflowEdits(src3, [{ op: 'remove', path: 'nodes.develop' }]).yaml;
    expect(nodesOf(out).a.prompt).toBe('x\n');
    expect(out).toContain('# review 노드 설명\n  review:\n');
  });

  // 뒤에 같은 열의 형제가 없으면 깊은 꼬리 주석은 그 노드 자신의 것이다 — 지울 때 함께 지우고 읽을 때 함께 읽는다.
  const own = 'nodes:\n  review:\n    type: human\n  done:\n    type: end\n    # next: archive\n';
  const ownThenSection = `${own}roles:\n  r: { name: x }\n`;

  it('뒤에 형제가 없으면 remove 가 그 노드의 꼬리 주석도 지운다', () => {
    expect(applyWorkflowEdits(own, [{ op: 'remove', path: 'nodes.done' }]).yaml).toBe(
      'nodes:\n  review:\n    type: human\n',
    );
    expect(applyWorkflowEdits(ownThenSection, [{ op: 'remove', path: 'nodes.done' }]).yaml).toBe(
      'nodes:\n  review:\n    type: human\nroles:\n  r: { name: x }\n',
    );
  });

  it('뒤에 형제가 없으면 path 읽기에 꼬리 주석이 들어간다', () => {
    expect(readWorkflowPath(own, 'nodes.done').text).toBe('  done:\n    type: end\n    # next: archive');
    expect(readWorkflowPath(ownThenSection, 'nodes.done').text).toBe('  done:\n    type: end\n    # next: archive');
  });

  it('끝에 새 key 를 넣으면 마지막 노드의 꼬리 주석 뒤에 들어가고 섞이지 않는다', () => {
    const out = applyWorkflowEdits(ownThenSection, [{ op: 'set', path: 'nodes.extra', yaml: 'prompt: |\n  hi' }]).yaml;
    expect(out).toBe(`${own}  extra:\n    prompt: |\n      hi\nroles:\n  r: { name: x }\n`);
    expect(nodesOf(out).extra.prompt).toBe('hi\n');
  });

  it('path 없는 replace 도 원문이 멀쩡했으면 깨진 결과를 거절한다', () => {
    const anchored = 'name: f\nshared:\n  r: &x hi\n  s: *x\n';
    expect(() => applyWorkflowEdits(anchored, [{ op: 'replace', oldString: '&x ', newString: '' }])).toThrow(/failedEdit 0/);
  });
});

describe('3차 리뷰 후속', () => {
  // (a) 깊은 꼬리 주석 다음 내용 줄이 같은 구역 안의 key(열 > 0)면 — 조상의 형제여도 — 그 key 의 머리 주석이다.
  const handed =
    'nodes:\n  develop:\n    type: ai\n    on:\n      done: review\n      # review 노드 설명\n  review:\n    type: human\n';
  const kept = '      # review 노드 설명\n  review:\n    type: human\n';

  it('(a) 조상의 형제 위 주석은 칸 remove·set 에도 남는다', () => {
    expect(applyWorkflowEdits(handed, [{ op: 'remove', path: 'nodes.develop.on' }]).yaml).toBe(
      `nodes:\n  develop:\n    type: ai\n${kept}`,
    );
    expect(applyWorkflowEdits(handed, [{ op: 'set', path: 'nodes.develop.on', yaml: '{ done: x }' }]).yaml).toBe(
      `nodes:\n  develop:\n    type: ai\n    on: { done: x }\n${kept}`,
    );
    expect(applyWorkflowEdits(handed, [{ op: 'remove', path: 'nodes.develop' }]).yaml).toBe(`nodes:\n${kept}`);
    expect(applyWorkflowEdits(handed, [{ op: 'set', path: 'nodes.develop', yaml: 'type: agent' }]).yaml).toBe(
      `nodes:\n  develop:\n    type: agent\n${kept}`,
    );
  });

  it('(a) 칸 path 읽기에는 그 주석이 없다', () => {
    expect(readWorkflowPath(handed, 'nodes.develop.on').text).toBe('    on:\n      done: review');
  });

  it('(a) after 없는 새 칸은 그 주석 앞에 들어간다', () => {
    expect(applyWorkflowEdits(handed, [{ op: 'set', path: 'nodes.develop.name', yaml: '개발' }]).yaml).toBe(
      `nodes:\n  develop:\n    type: ai\n    on:\n      done: review\n    name: 개발\n${kept}`,
    );
  });

  // (b) 다음 내용 줄이 최상위 key(열 0)이거나 파일 끝이면 깊은 꼬리 주석은 지금 pair 의 것이다.
  const own = 'nodes:\n  review:\n    type: human\n  done:\n    type: end\n    # next: archive\nstart:\n  - { to: review }\n';

  it('(b) 다음이 최상위 구역이면 꼬리 주석은 마지막 노드 몫', () => {
    expect(applyWorkflowEdits(own, [{ op: 'remove', path: 'nodes.done' }]).yaml).toBe(
      'nodes:\n  review:\n    type: human\nstart:\n  - { to: review }\n',
    );
    expect(readWorkflowPath(own, 'nodes.done').text).toBe('  done:\n    type: end\n    # next: archive');
  });

  // 묶음은 원자적이다 — 중간 결과가 깨져도 마지막 결과가 멀쩡하면 저장한다(anchor 이름 바꾸기처럼 두 단계가 필요한 경우).
  it('anchor 이름을 두 edit 로 바꾸면 통과한다', () => {
    const anchored = 'name: f\nshared:\n  r: &x hi\n  s: *x\n';
    const { yaml } = applyWorkflowEdits(anchored, [
      { op: 'replace', oldString: '&x', newString: '&y' },
      { op: 'replace', oldString: '*x', newString: '*y' },
    ]);
    expect(yaml).toBe('name: f\nshared:\n  r: &y hi\n  s: *y\n');
  });

  it('anchor 를 깨는 replace 하나만이면 묶음 끝에서 거절한다', () => {
    const anchored = 'name: f\nshared:\n  r: &x hi\n  s: *x\n';
    expect(() =>
      applyWorkflowEdits(anchored, [
        { op: 'replace', oldString: 'name: f', newString: 'name: g' },
        { op: 'replace', oldString: '&x', newString: '&y' },
      ]),
    ).toThrow(/failedEdit 1: 고친 결과\(edits 전체 적용 뒤\)를 YAML 로 해석할 수 없습니다 — .* — 아무것도 저장하지 않았습니다/);
  });

  // 리뷰 후속 ①: 묶음 끝 검사가 실패하면 마지막 번호가 아니라 처음 깨뜨린 edit 번호를 댄다.
  it('묶음 끝 검사가 실패하면 처음 깨뜨린 edit 번호를 댄다', () => {
    const anchored = 'name: f\nshared:\n  r: &x hi\n  s: *x\n  t: 1\n';
    expect(() =>
      applyWorkflowEdits(anchored, [
        { op: 'remove', path: 'shared.r' },
        { op: 'set', path: 'shared.t', yaml: '2' },
      ]),
    ).toThrow(/^failedEdit 0: 고친 결과\(edits 전체 적용 뒤\)를 YAML 로 해석할 수 없습니다 — .* — 아무것도 저장하지 않았습니다$/);
  });

  // 깨졌다가 고쳐진 뒤 다시 깨졌으면, 끝까지 깨진 채 남은 구간을 시작한 edit 을 댄다(앞의 두 단계 anchor 바꾸기는 탓하지 않는다).
  it('고쳐진 뒤 다시 깨뜨린 edit 을 댄다', () => {
    const anchored = 'name: f\nshared:\n  r: &x hi\n  s: *x\n';
    expect(() =>
      applyWorkflowEdits(anchored, [
        { op: 'replace', oldString: '&x', newString: '&y' },
        { op: 'replace', oldString: '*x', newString: '*y' },
        { op: 'replace', oldString: 'name: f', newString: 'name: [f' },
      ]),
    ).toThrow(/^failedEdit 2: /);
    const src = 'name: f\nshared:\n  r: hi\n  t: 1\n';
    expect(() =>
      applyWorkflowEdits(src, [
        { op: 'replace', oldString: 'r: hi', newString: 'r: [hi' },
        { op: 'replace', oldString: '[hi', newString: 'hi' },
        { op: 'replace', oldString: 'name: f', newString: 'name: [f' },
        { op: 'set', path: 'shared.t', yaml: '2' },
      ]),
    ).toThrow(/^failedEdit 2: 이 edit 뒤 YAML 문법이 깨져.* edit 3 이 path/);
  });

  // 리뷰 후속 ②: 원문은 멀쩡했는데 앞의 path 없는 replace 가 문법을 깨면, 뒤 path edit 의 실패를 그 앞 edit 탓으로 알린다.
  it('앞 replace 가 문법을 깨 뒤 path edit 이 실패하면 깨뜨린 edit 을 댄다', () => {
    const src = 'name: f\nshared:\n  r: hi\n  t: 1\n';
    let message = '';
    try {
      applyWorkflowEdits(src, [
        { op: 'replace', oldString: 'r: hi', newString: 'r: [hi' },
        { op: 'set', path: 'shared.t', yaml: '2' },
      ]);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/^failedEdit 0: 이 edit 뒤 YAML 문법이 깨져\(.*\) edit 1 이 path 로 위치를 찾을 수 없습니다 — 아무것도 저장하지 않았습니다$/);
    expect(message).not.toMatch(/원문 YAML/);
  });

  // 리뷰 후속 ③: 원문이 parse 는 되고 toJS 만 실패해도(갈 곳 없는 별칭) path 없는 replace 결과의 문법 오류는 막는다.
  it('별칭만 깨진 원문에서도 path 없는 replace 가 문법을 깨면 거절한다', () => {
    const dangling = 'name: f\nshared:\n  s: *x\n';
    expect(() => applyWorkflowEdits(dangling, [{ op: 'replace', oldString: 'name: f', newString: 'name: [f' }])).toThrow(
      /failedEdit 0: 고친 결과\(edits 전체 적용 뒤\)를 YAML 로 해석할 수 없습니다/,
    );
    // 별칭을 고치는 replace 는 그대로 통과한다 — 깨진 초안을 고치는 길은 열어 둔다.
    expect(applyWorkflowEdits(dangling, [{ op: 'replace', oldString: '*x', newString: 'hi' }]).yaml).toBe(
      'name: f\nshared:\n  s: hi\n',
    );
    // 별칭은 그대로 두고 다른 줄만 고쳐도 통과한다 — 원래 깨져 있던 toJS 로 막지 않는다.
    expect(applyWorkflowEdits(dangling, [{ op: 'replace', oldString: 'name: f', newString: 'name: g' }]).yaml).toBe(
      'name: g\nshared:\n  s: *x\n',
    );
  });
});
