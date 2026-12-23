import { describe, it, expect, vi } from 'vitest';
vi.mock('../logger.js', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { buildFinalizeUserMessage, finalizeAfterLimit, ToolResultCollector } from './ai-chat-finalize.js';
import type { AgentRunner } from './agent-runner.js';
import { webToolHooks } from './sdk-runner.js';
import { searchResults, searchResultText, searchTextEvidence } from './web-fetch-guard.js';

// 한도 도달 마무리 — 도구 결과 수집 상한과 마무리 호출 결과 처리.
describe('ToolResultCollector', () => {
  it('tool_result 만 적재하고 시작·오류 결과는 건너뛴다', () => {
    const c = new ToolResultCollector();
    c.add({ seq: 1, event: 'tool_use_start', toolName: 'a', args: {} });
    c.add({ seq: 1, event: 'tool_result', toolName: 'a', isError: true, result: 'err' });
    c.add({ seq: 2, event: 'tool_result', toolName: 'list_issues', result: 'WP-1' });
    expect(c.toBlock()).toBe('### list_issues\nWP-1');
  });

  it('결과가 없으면 "없음"을 명시', () => {
    expect(new ToolResultCollector().toBlock()).toBe('(조회된 결과 없음)');
  });

  it('결과 1건은 4000자에서 자르고, 총량 초과 시 오래된 결과부터 버린다', () => {
    const c = new ToolResultCollector();
    for (let k = 0; k < 15; k++) c.add({ seq: k, event: 'tool_result', toolName: `t${k}`, result: 'x'.repeat(5_000) });
    const block = c.toBlock();
    expect(block).toContain('…(생략)');
    expect(block).not.toContain('### t0\n'); // 오래된 것 탈락
    expect(block).toContain('### t14\n'); // 최근 것 유지
    expect(block.length).toBeLessThanOrEqual(40_000 + 20);
  });

  it('마무리 user 메시지 = 원래 요청 + 조회 결과 블록', () => {
    const c = new ToolResultCollector();
    c.add({ seq: 1, event: 'tool_result', toolName: 'x', result: 'r' });
    expect(buildFinalizeUserMessage('현재 요청: 질문', c)).toBe('현재 요청: 질문\n\n## 지금까지 조회한 결과\n### x\nr');
  });
});

// WP-3250: 웹 도구는 MCP 어댑터를 거치지 않으므로 훅이 낸 줄이 수집기까지 닿는지 이어서 확인한다.
describe('ToolResultCollector 와 웹 도구 훅', () => {
  it('WP-3250: 훅이 낸 웹 검색·페이지 읽기 줄이 조회 결과 블록에 들어간다', async () => {
    const c = new ToolResultCollector();
    let n = 0;
    const { hooks } = webToolHooks('https://a.example/ 읽어줘', async () => ({ ok: true }), {
      toolLog: { onTool: (l) => c.add(l), nextSeq: () => (n += 1) },
    });
    const sig = { signal: new AbortController().signal };
    // 해당 도구에 걸린 Pre → Post 훅을 차례로 돌린다.
    const call = async (tool: string, id: string, tool_input: object, tool_response: object) => {
      for (const ev of ['PreToolUse', 'PostToolUse'] as const) {
        const input = { hook_event_name: ev, tool_name: tool, tool_use_id: id, tool_input, tool_response };
        for (const m of hooks[ev]!.filter((x) => x.matcher === tool)) for (const h of m.hooks) await h(input as never, id, sig);
      }
    };
    await call('WebSearch', 's1', { query: 'q' }, { results: [{ content: [{ title: '문서', url: 'https://b.example/x' }] }] });
    await call('WebFetch', 'f1', { url: 'https://a.example/' }, { code: 200, result: '읽은 글' });
    expect(c.toBlock()).toBe('### WebSearch\n검색어: q\n- 문서 — https://b.example/x\n\n### WebFetch\nhttps://a.example/\n읽은 글');
  });
});

// WP-3250: 결과 1건 상한에서 잘려도 앞에 적은 출처 주소는 모두 남아야 한다.
describe('ToolResultCollector 와 긴 웹 검색 결과', () => {
  it('WP-3250: 긴 스니펫·해설로 블록이 잘려도 출처 10건의 주소와 해설 앞부분이 남는다', () => {
    const content = Array.from({ length: 10 }, (_, k) => ({ title: `문서${k}`, url: `https://a.example/${k}`, snippet: 's'.repeat(1_000) }));
    const found = searchResults({ results: ['해'.repeat(5_000), { content }] });
    const c = new ToolResultCollector();
    c.add({ seq: 1, event: 'tool_result', toolName: 'WebSearch', result: searchResultText(found) });
    const block = c.toBlock();
    expect(block).toContain('문서0\nssss');
    expect(block).toContain('해해해');
    expect(block).toContain('…(생략)');
    for (const { url } of content) expect(block).toContain(`— ${url}\n`);
  });
});

describe('ToolResultCollector 와 긴 opencode 검색 결과', () => {
  it('WP-3349: 첫 본문이 상한을 넘는 opencode 검색 결과도 모든 출처가 근거에 남는다', () => {
    const urls = Array.from({ length: 10 }, (_, i) => `https://site${i}.example/page`);
    const output = urls
      .map((u, i) => `Title: 문서 ${i}\nURL: ${u}\nText: ${i === 0 ? '가'.repeat(6_000) : '본문'}`)
      .join('\n\n---\n\n');
    const c = new ToolResultCollector();
    c.add({ seq: 1, event: 'tool_result', toolName: 'websearch', result: searchTextEvidence(output, 'q') });
    const block = c.toBlock();
    urls.forEach((u) => expect(block).toContain(u));
    // 출처 줄(첫 빈 줄 앞)은 잘리지 않는다.
    expect(block.split('\n\n')[0]).not.toContain('…(생략)');
  });
});

describe('finalizeAfterLimit', () => {
  const base = (collect: AgentRunner['collect']) => ({
    runner: { stream: vi.fn(), collect } as unknown as AgentRunner,
    credential: { provider: 'anthropic' as const, token: 't', model: null },
    model: 'm',
    agentId: 9,
    userId: 1,
    kind: 'max_turns' as const,
    originalUserMessage: 'q',
    results: new ToolResultCollector(),
    dateDirective: '',
    timeoutMs: 45_000,
  });

  it('성공 result 텍스트와 사용량을 반환, 받은 timeoutMs 를 러너에 전달', async () => {
    const usage = { inputTokens: 10, outputTokens: 5 };
    const collect = vi.fn().mockResolvedValue([{ type: 'result', ok: true, text: ' 답 ', usage }]);
    const out = await finalizeAfterLimit({ ...base(collect), timeoutMs: 12_000 });
    expect(out).toEqual({ text: '답', usage });
    expect(collect.mock.calls[0][0].timeoutMs).toBe(12_000);
  });

  it('실패 result 의 부분 텍스트는 답으로 쓰지 않는다', async () => {
    const out = await finalizeAfterLimit(base(vi.fn().mockResolvedValue([{ type: 'result', ok: false, text: '부분', usage: null }])));
    expect(out.text).toBe('');
  });

  it('러너 실패 시 빈 텍스트(호출자가 오류로 되돌림)', async () => {
    const out = await finalizeAfterLimit(base(vi.fn().mockRejectedValue(new Error('x'))));
    expect(out).toEqual({ text: '', usage: null });
  });
});
