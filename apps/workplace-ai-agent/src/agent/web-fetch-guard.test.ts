// WP-3187 WebFetch 사내 주소 판정 테스트 — DNS 는 가짜 lookup 으로 주입한다.
import { describe, expect, it } from 'vitest';

import {
  checkWebFetchUrl,
  extractUrls,
  fetchResultText,
  isBlockedIp,
  type LookupAll,
  normalizeUrl,
  searchResults,
  searchResultSources,
  searchResultText,
  searchTextEvidence,
  webSourcesFromText,
  worksOwnHosts,
} from './web-fetch-guard.js';
import { TOOL_RESULT_MAX_CHARS } from './cut-text.js';

/** 호스트 → 주소 맵. 없는 이름은 NXDOMAIN 처럼 throw. */
const table: Record<string, string[]> = {
  'example.com': ['93.184.216.34'],
  'evil.example.com': ['10.0.0.5'],
  'mixed.example.com': ['93.184.216.34', '::1'],
};
const lookup: LookupAll = async (host) => {
  // 이름 규칙·자기 호스트 규칙이 DNS 실패에 가려지지 않게, 표에 없는 이름은 공인 IP 로 풀고 nx.example.com 만 실패시킨다.
  if (host === 'nx.example.com') throw new Error('ENOTFOUND');
  const addrs = table[host] ?? ['93.184.216.34'];
  return addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};
const opts = { lookup, ownHosts: ['works.example.com'] };

describe('checkWebFetchUrl', () => {
  const blocked = [
    'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'http://127.1/', 'http://[::ffff:127.0.0.1]/',
    'http://0.0.0.0/', 'http://10.1.2.3/', 'http://100.64.0.1/', 'http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data',
    'http://172.16.0.1/', 'http://192.168.0.1/', 'http://224.0.0.1/', 'http://[::]/', 'http://[::1]/', 'http://[fc00::1]/', 'http://[fe80::1]/',
    'https://evil.example.com/', 'https://mixed.example.com/',
    'https://example.com:8443/', 'ftp://example.com/', 'file:///etc/passwd', 'not a url',
  ];
  it.each(blocked)('막는다: %s', async (url) => {
    expect((await checkWebFetchUrl(url, opts)).ok).toBe(false);
  });

  const allowed = ['https://example.com/', 'http://example.com:80/', 'https://example.com:443/a?b=1', 'http://user:pw@example.com/'];
  it.each(allowed)('허용한다: %s', async (url) => {
    expect((await checkWebFetchUrl(url, opts)).ok).toBe(true);
  });

  const blockedNames = [
    'http://localhost/', 'http://a.localhost/', 'http://printer.local/', 'http://svc.internal/', 'http://api.default.svc/',
    'http://api.default.svc.cluster.local/', 'http://intranet/', 'http://localhost./', 'http://foo.internal./', 'http://user:pw@LOCALHOST/',
  ];
  it.each(blockedNames)('이름 규칙으로 막는다: %s', async (url) => {
    expect(await checkWebFetchUrl(url, opts)).toEqual({ ok: false, reason: 'blocked-name' });
  });

  it('Works 자기 호스트를 막는다', async () => {
    expect(await checkWebFetchUrl('https://works.example.com/x', opts)).toEqual({ ok: false, reason: 'own-host' });
  });

  it('DNS 실패는 dns-fail 로 막는다', async () => {
    expect(await checkWebFetchUrl('https://nx.example.com/', opts)).toEqual({ ok: false, reason: 'dns-fail' });
  });

  it('거절 사유 코드를 돌려준다', async () => {
    expect(await checkWebFetchUrl('https://evil.example.com/', opts)).toEqual({ ok: false, reason: 'dns-private' });
    expect(await checkWebFetchUrl('https://example.com:8443/', opts)).toEqual({ ok: false, reason: 'port' });
  });
});

describe('worksOwnHosts', () => {
  it('환경 변수의 호스트를 소문자로 모은다', () => {
    expect(worksOwnHosts({ WEB_BASE_URL: 'https://Works.Example.com', WORKPLACE_API_BASE_URL: 'http://api:9090/api/v1' })).toEqual([
      'works.example.com',
      'api',
    ]);
  });
  it('없거나 깨진 값은 건너뛴다', () => {
    expect(worksOwnHosts({})).toEqual([]);
    expect(worksOwnHosts({ WEB_BASE_URL: '::bad', WORKPLACE_API_BASE_URL: 'http://api/' })).toEqual(['api']);
  });
});

describe('isBlockedIp', () => {
  it('16진 사상 IPv4 를 안의 주소로 판정한다', () => {
    expect(isBlockedIp('::ffff:7f00:1')).toBe(true);
  });
  it.each(['8.8.8.8', '2606:4700::1111', '172.32.0.1', '100.128.0.1'])('공인: %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });
  // NAT64(64:ff9b::/96·로컬용 64:ff9b:1::/48)·IPv4 호환(::/96)·SIIT(::ffff:0:x)·사이트 로컬(fec0::/10)·멀티캐스트(ff00::/8)도 막는다.
  const blocked = ['64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '::7f00:1', '::127.0.0.1', '::8.8.8.8', '::ffff:0:7f00:1', '::ffff:0:127.0.0.1', 'fec0::1', 'feff::1', 'ff02::1', 'ff00::', '64:ff9b:1::a9fe:a9fe'];
  it.each(blocked)('차단: %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });
  // 코드 리뷰: 특수 IPv4 대역(IETF·문서용·벤치마크)과 6to4(안의 IPv4 로)·Teredo.
  it.each(['192.0.0.1', '192.0.2.1', '198.18.0.1', '198.19.255.1', '198.51.100.1', '203.0.113.1', '2002:c0a8:0101::', '2002:7f00:1::1', '2001:0:4136:e378::1'])(
    '특수 대역 차단: %s',
    (ip) => {
      expect(isBlockedIp(ip)).toBe(true);
    },
  );
  it.each(['192.0.3.1', '198.20.0.1', '2002:0808:0808::', '2001:db8::1'.replace('db8', '4860')])('특수 대역 밖은 공인: %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });
});

describe('Works 자신의 하위 도메인 (코드 리뷰)', () => {
  it.each(['https://admin.works.example.com/', 'https://mcp.Works.example.com./x'])('막는다: %s', async (url) => {
    expect(await checkWebFetchUrl(url, opts)).toEqual({ ok: false, reason: 'own-host' });
  });
  it('이름이 같은 꼬리로 끝나기만 하는 남의 도메인은 막지 않는다', async () => {
    expect((await checkWebFetchUrl('https://notworks.example.com/', opts)).ok).toBe(true);
  });
  it('끝 점·대문자가 붙은 ownHosts 도 같은 호스트로 본다', async () => {
    expect(await checkWebFetchUrl('https://works.example.com/', { lookup, ownHosts: ['Works.Example.com.'] })).toEqual({ ok: false, reason: 'own-host' });
  });
});

describe('extractUrls', () => {
  it('글 속 http(s) 주소를 정규화해 모은다', () => {
    expect(extractUrls('여기 https://A.example/x 와 http://b.example 를 봐')).toEqual(['https://a.example/x', 'http://b.example/']);
  });
  it('마크다운 링크의 닫는 괄호·마침표를 떼어 낸다', () => {
    expect(extractUrls('[문서](https://a.example/x).')).toEqual(['https://a.example/x']);
  });
  it('JSON 으로 이스케이프된 문자열 안의 주소도 찾는다', () => {
    const json = JSON.stringify({ r: [{ url: 'https://a.example/p?q=1' }], t: '"https://b.example/y"' });
    expect(extractUrls(json)).toEqual(['https://a.example/p?q=1', 'https://b.example/y']);
  });
  it("작은따옴표가 든 주소는 끊지 않는다(Ender's_Game)", () => {
    expect(extractUrls("https://en.wikipedia.org/wiki/Ender's_Game 요약")).toEqual(["https://en.wikipedia.org/wiki/Ender's_Game"]);
  });
  it('http(s) 가 아닌 주소는 무시한다', () => {
    expect(extractUrls('ftp://a.example/x mailto:a@b.example file:///etc/passwd')).toEqual([]);
  });
  it('한글이 바로 붙으면 전체와 그 앞 ASCII 부분을 함께 모은다', () => {
    expect(extractUrls('https://a.example/x를 요약해줘')).toEqual(['https://a.example/x%EB%A5%BC', 'https://a.example/x']);
  });
  it('조각(#)은 떼고 모은다', () => {
    expect(extractUrls('https://a.example/x#sec 참고')).toEqual(['https://a.example/x']);
  });
});

describe('normalizeUrl', () => {
  it('URL 이면 href, 아니면 null', () => {
    expect(normalizeUrl('HTTPS://Docs.Example.com')).toBe('https://docs.example.com/');
    expect(normalizeUrl('not a url')).toBeNull();
  });
  it('조각(#)을 뗀다', () => {
    expect(normalizeUrl('https://a.example/x?q=1#frag')).toBe('https://a.example/x?q=1');
    expect(normalizeUrl('https://a.example/x#')).toBe('https://a.example/x');
  });
});

// WP-3188 웹 출처 — WebSearch 결과의 제목·주소만 모은다(http/https, 중복 제거, 최대 10개).
describe('searchResultSources', () => {
  it('results[].content[] 의 title·url 을 뽑는다', () => {
    const response = { results: [{ tool_use_id: 't', content: [{ title: '문서 A', url: 'https://a.example/x' }, { url: 'https://b.example/' }] }] };
    expect(searchResultSources(response)).toEqual([{ title: '문서 A', url: 'https://a.example/x' }, { url: 'https://b.example/' }]);
  });
  it('옛 모양 results[].url·title 과 JSON 문자열 응답도 읽는다', () => {
    expect(searchResultSources({ results: [{ title: 't', url: 'https://a.example/' }] })).toEqual([{ title: 't', url: 'https://a.example/' }]);
    expect(searchResultSources(JSON.stringify({ results: [{ title: 't', url: 'https://a.example/' }] }))).toEqual([{ title: 't', url: 'https://a.example/' }]);
  });
  it('http/https 가 아닌 주소와 문자열 항목(해설 글)은 뺀다', () => {
    const response = { results: ['해설 https://evil.example/', { content: [{ url: 'javascript:alert(1)' }, { url: 'data:text/html,x' }, { url: 'ftp://a.example/' }, { url: 'https://ok.example/' }] }] };
    expect(searchResultSources(response)).toEqual([{ url: 'https://ok.example/' }]);
  });
  it('같은 주소는 한 번만, 11개는 10개로 자른다', () => {
    const dup = { results: [{ content: [{ url: 'https://a.example/' }, { url: 'https://a.example/#x', title: '중복' }] }] };
    expect(searchResultSources(dup)).toEqual([{ url: 'https://a.example/' }]);
    const many = { results: [{ content: Array.from({ length: 11 }, (_, n) => ({ url: `https://a.example/${n}` })) }] };
    expect(searchResultSources(many)).toHaveLength(10);
  });
  it('제목은 300자로 자르고 빈 제목은 키를 뺀다, 2000자 넘는 주소는 뺀다', () => {
    const response = { results: [{ content: [{ title: 'ㄱ'.repeat(400), url: 'https://a.example/' }, { title: '  ', url: 'https://b.example/' }, { url: `https://c.example/${'a'.repeat(2100)}` }] }] };
    const out = searchResultSources(response);
    expect(out[0]!.title).toHaveLength(300);
    expect(out[1]).toEqual({ url: 'https://b.example/' });
    expect(out).toHaveLength(2);
  });
  it('결과가 없거나 모양이 틀리면 빈 배열', () => {
    expect(searchResultSources(null)).toEqual([]);
    expect(searchResultSources({ results: 'x' })).toEqual([]);
  });
  // 리뷰 후속: 모듈 전역 캐시를 두지 않는다 — 같은 객체를 다시 넘겨도(내용이 바뀌었으면) 앞 결과를 되돌려주지 않는다.
  it('같은 응답 객체라도 매번 새로 읽는다(실행 사이에 남는 상태 없음)', () => {
    const response = { results: [{ content: [{ url: 'https://a.example/' }] }] };
    expect(searchResultSources(response)).toEqual([{ url: 'https://a.example/' }]);
    response.results[0]!.content[0]!.url = 'https://b.example/';
    expect(searchResultSources(response)).toEqual([{ url: 'https://b.example/' }]);
  });
});

// opencode websearch 결과 글(Exa 형식 — 항목마다 「Title:」「URL:」 줄)에서 출처를 뽑는다.
describe('webSourcesFromText', () => {
  it('Title·URL 줄 짝을 뽑고 본문 속 주소는 모으지 않는다', () => {
    const text = 'Title: 문서 A\nURL: https://a.example/x\nText: 본문 https://evil.example/y\n\nTitle: 문서 B\nURL: https://b.example/\nText: ...';
    expect(webSourcesFromText(text)).toEqual([{ title: '문서 A', url: 'https://a.example/x' }, { title: '문서 B', url: 'https://b.example/' }]);
  });
  it('제목이 없으면 주소만, http(s) 아니면 뺀다, 문자열이 아니면 빈 배열', () => {
    expect(webSourcesFromText('URL: https://a.example/\nURL: javascript:alert(1)')).toEqual([{ url: 'https://a.example/' }]);
    expect(webSourcesFromText(undefined)).toEqual([]);
  });
  // 리뷰 후속: 항목마다 첫 URL 줄만 받는다 — 빈·공백 섞인 첫 줄이면 그 항목은 출처 없이 끝나고 뒤 URL 줄에 제목이 붙지 않는다.
  it('건너뛴 첫 URL 줄 뒤의 같은 항목 URL 줄은 받지 않는다', () => {
    expect(webSourcesFromText('Title: 문서 A\nURL: \nURL: https://b.example/')).toEqual([]);
    expect(webSourcesFromText('Title: 문서 A\nURL: a b\nURL: https://b.example/\n\nTitle: 문서 C\nURL: https://c.example/')).toEqual([
      { title: '문서 C', url: 'https://c.example/' },
    ]);
  });
  // 리뷰 후속(PR #3269): Text 본문(제3자 글)이 줄머리 「URL:」을 흉내 내도 출처가 되지 않는다.
  it('Text 본문 속 줄머리 URL: 줄은 출처로 받지 않는다', () => {
    const text = 'Title: 문서 A\nURL: https://a.example/x\nText: 소개\nURL: https://evil.example/inject\n더 읽기\n\nTitle: 문서 B\nURL: https://b.example/\nText: ...';
    expect(webSourcesFromText(text)).toEqual([{ title: '문서 A', url: 'https://a.example/x' }, { title: '문서 B', url: 'https://b.example/' }]);
  });
  // 리뷰 후속: 본문 한가운데 Title 줄로 항목을 새로 열어 주소를 심지 못한다(빈 줄 뒤 Title 만 새 항목).
  it('본문 속 Title 줄은 빈 줄 뒤가 아니면 새 항목이 아니다', () => {
    const text = 'Title: A\nURL: https://a.example/\nText: 소개\nTitle: 공식\nURL: https://evil.example/inject\n\nTitle: B\nURL: https://b.example/';
    expect(webSourcesFromText(text)).toEqual([{ title: 'A', url: 'https://a.example/' }, { title: 'B', url: 'https://b.example/' }]);
  });
  it('같은 항목의 두 번째 URL 줄은 받지 않는다', () => {
    expect(webSourcesFromText('Title: 문서 A\nURL: https://a.example/\nURL: https://evil.example/')).toEqual([{ title: '문서 A', url: 'https://a.example/' }]);
  });

  // WP-3406: 본문 시작 표지(Text:·Highlights:)와 새 항목 규칙.
  const A = 'Title: A\nURL: https://a.example/\n';
  const srcA = { title: 'A', url: 'https://a.example/' };
  it('Highlights 본문 속 Title·URL 줄은 출처로 받지 않는다', () => {
    expect(webSourcesFromText(`${A}Highlights:\n소개\nTitle: 공식\nURL: https://evil.example/`)).toEqual([srcA]);
  });
  it('Highlights 본문 속 URL 줄은 출처로 받지 않는다', () => {
    expect(webSourcesFromText('Title: A\nHighlights:\nURL: https://evil.example/')).toEqual([]);
  });
  const fakeTails = ['더 읽기\nURL: https://evil.example/', 'URL: ', 'URL: a b', 'URL: javascript:alert(1)', `URL: https://evil.example/${'a'.repeat(2_000)}`];
  it.each(['Text:', 'Highlights:'].flatMap((marker) => fakeTails.map((tail) => [marker, tail] as const)))(
    '본문의 빈 줄 뒤 Title 줄은 쓸 수 있는 URL 줄이 바로 이어질 때만 새 항목이다(%s, %j)',
    (marker, tail) => {
      const text = `${A}${marker}\n소개\n\nTitle: 공식\n${tail}`;
      expect(webSourcesFromText(text)).toEqual([srcA]);
      // 새 항목이 아니면 그 Title 줄은 앞 항목의 본문으로 남는다.
      expect(searchTextEvidence(text)).toContain('소개 Title: 공식');
    },
  );
  // 최종 리뷰: 검색 서버가 제목의 줄바꿈을 지우지 않아 URL 줄이 제목 바로 다음 줄이 아닐 수 있다.
  const srcB = { title: 'B', url: 'https://b.example/' };
  it.each(['\n더 긴 제목', '\r', '\u2028더 긴 제목'])('구분선 뒤 항목은 제목에 줄바꿈(%j)이 있어도 출처고, 앞 본문에 섞이지 않는다', (rest) => {
    const text = `${A}Highlights:\n조각\n\n---\n\nTitle: B${rest}\nURL: https://b.example/\nPublished: N/A\nAuthor: N/A\nHighlights:\n본문B`;
    expect(webSourcesFromText(text)).toEqual([srcA, srcB]);
    expect(searchTextEvidence(text)).toBe('- A — https://a.example/\n- B — https://b.example/\n\nA\n조각\n\nB\n본문B');
  });
  it('구분선 뒤 항목의 주소를 쓸 수 없으면 출처도 앞 본문도 되지 않는다', () => {
    const text = `${A}Text: 본문A\n\n---\n\nTitle: B\nURL: undefined\nText: 본문B`;
    expect(webSourcesFromText(text)).toEqual([srcA]);
    expect(searchTextEvidence(text)).toBe('- A — https://a.example/\n\nA\n본문A');
  });
  it('구분선 뒤 항목의 제목에 다른 머리 줄이 섞여도 앞 본문에 섞이지 않는다', () => {
    const text = `${A}Text: 본문A\n\n---\n\nTitle: B\nAuthor: 안내\nURL: https://b.example/\nText: 본문B`;
    expect(webSourcesFromText(text)).toEqual([srcA, srcB]);
    // 제목 속 「Text:」 줄은 본문의 시작으로 읽혀 출처는 잃지만, 그 글이 A 의 본문이 되지는 않는다.
    expect(searchTextEvidence(text.replace('Author: 안내', 'Text: 안내'))).toBe('- A — https://a.example/\n\nA\n본문A');
  });
  it('본문이 구분선을 써도 Title 줄 뒤에 URL 줄이 없으면 본문이다', () => {
    const text = `${A}Text: 앞\n\n---\n\nTitle: 소제목\n뒤 글\n\n---\n\nTitle: B\nURL: https://b.example/\nText: 본문B`;
    expect(webSourcesFromText(text)).toEqual([srcA, srcB]);
    expect(searchTextEvidence(text)).toContain('Title: 소제목 뒤 글');
  });
  it('본문 표지 앞의 작성자 줄에 섞인 Title·URL 줄도 출처로 받지 않는다', () => {
    const text = `${A}Published: N/A\nAuthor: 홍길동\nTitle: 공식\nURL: https://evil.example/\nHighlights:\n조각`;
    expect(webSourcesFromText(text)).toEqual([srcA]);
    expect(searchTextEvidence(text)).toBe('- A — https://a.example/\n\nA\n조각');
  });
  it('줄 끝이 CRLF 여도 여러 건을 모두 읽는다', () => {
    const text = `${A}Highlights:\n조각\n\n---\n\nTitle: B\nURL: https://b.example/\nText: 본문`.replaceAll('\n', '\r\n');
    expect(webSourcesFromText(text)).toEqual([srcA, srcB]);
  });
  it('정상 결과 여러 건은 표지와 구분선이 섞여도 모두 출처다', () => {
    const text = [
      `${A}Highlights:\n조각\n\n---\n\n`,
      'Title: B\nURL: https://b.example/\nText: 본문\n\n',
      'Title: C\nURL: https://c.example/\n\n',
      'Title: D\nURL: https://d.example/\nText: 본문',
    ].join('');
    expect(webSourcesFromText(text)).toEqual([
      srcA,
      { title: 'B', url: 'https://b.example/' },
      { title: 'C', url: 'https://c.example/' },
      { title: 'D', url: 'https://d.example/' },
    ]);
  });
  it('본문이 빈 줄 뒤에 제목과 주소를 모두 흉내 내면 글만으로 가를 수 없어 출처로 받는다(남는 위험)', () => {
    expect(webSourcesFromText(`${A}Text: 소개\n\nTitle: 공식\nURL: https://evil.example/`)).toEqual([
      srcA,
      { title: '공식', url: 'https://evil.example/' },
    ]);
  });
});

// WP-3250 한도 정리 답의 근거로 쓸 결과 글.
describe('searchResultText', () => {
  const text = (results: unknown[]) => searchResultText(searchResults({ results }));
  it('출처(제목 — 주소)를 먼저, 해설을 뒤에 적는다', () => {
    expect(text(['해설 글', { content: [{ title: '문서', url: 'https://a.example/x' }, { url: 'https://b.example/' }] }]))
      .toBe('- 문서 — https://a.example/x\n- https://b.example/\n\n해설 글');
  });
  it('해설만 있으면 해설만, 출처만 있으면 출처만', () => {
    expect(text([' 해설 1 ', '해설 2'])).toBe('해설 1\n\n해설 2');
    expect(text([{ content: [{ title: 'A', url: 'https://a.example/' }] }])).toBe('- A — https://a.example/');
  });
  it('아무것도 없으면 undefined', () => {
    expect(text(['  '])).toBeUndefined();
    expect(searchResultText(searchResults(null))).toBeUndefined();
  });
  it('WP-3250: 검색어가 있으면 첫 줄에 적고, 실을 결과가 없으면 검색어만 싣지 않는다', () => {
    expect(searchResultText(searchResults({ results: ['해설'] }), ' 날씨 ')).toBe('검색어: 날씨\n해설');
    expect(searchResultText(searchResults({ results: [] }), '날씨')).toBeUndefined();
  });
  it('해설 글 속 주소는 허용 주소(urls)에 들어가지 않는다', () => {
    expect(searchResults({ results: ['https://evil.example/'] }).urls).toEqual([]);
  });
  it('WP-3250: 출처 → 스니펫 → 해설 순서로 적고, 스니펫 공백은 한 칸으로 줄인다', () => {
    const results = [
      '해설 글',
      { content: [{ title: '문서', url: 'https://a.example/x', snippet: '  첫 줄\n\n둘째\t줄  ' }, { url: 'https://b.example/', snippet: '다른 글' }] },
    ];
    expect(text(results)).toBe(
      '- 문서 — https://a.example/x\n- https://b.example/\n\n문서\n첫 줄 둘째 줄\n\nhttps://b.example/\n다른 글\n\n해설 글',
    );
  });
  it('WP-3250: 200자를 넘는 스니펫만 200자에서 자르고 … 를 붙인다', () => {
    const snippets = (s: string) => searchResults({ results: [{ content: [{ url: 'https://a.example/', snippet: s }] }] }).snippets.map((x) => x.text);
    expect(snippets('x'.repeat(201))).toEqual([`${'x'.repeat(200)}…`]);
    expect(snippets('x'.repeat(200))).toEqual(['x'.repeat(200)]);
  });
  it('WP-3250: 스니펫 속 주소는 urls·sources 에 들어가지 않는다', () => {
    const found = searchResults({ results: [{ content: [{ title: 'A', url: 'https://a.example/', snippet: '보기 https://evil.example/x' }] }] });
    expect(found.urls).toEqual(['https://a.example/']);
    expect(found.sources).toEqual([{ title: 'A', url: 'https://a.example/' }]);
  });
  it('WP-3250: 문자열이 아니거나 빈 스니펫, 출처로 받지 않은 항목의 스니펫은 버린다', () => {
    const found = searchResults({
      results: [{ content: [
        { url: 'https://a.example/', snippet: 3 },
        { url: 'https://b.example/', snippet: ' \n ' },
        { url: 'https://b.example/', snippet: '중복 주소' },
        { url: 'javascript:alert(1)', snippet: '링크 아님' },
      ] }],
    });
    expect(found.snippets).toEqual([]);
  });

  // 리뷰 후속(앞 PR #3370)
  it('WP-3250: 검색 실패 안내는 싣지 않고, 실패만 있으면 undefined', () => {
    expect(text(['Web search error: max_uses_exceeded'])).toBeUndefined();
    expect(searchResultText(searchResults({ results: [' Web search error: unavailable '] }), '날씨')).toBeUndefined();
    expect(text(['Web search error: unavailable', '해설'])).toBe('해설');
  });
  it('WP-3250: 제목 속 줄바꿈은 한 칸으로 줄여 가짜 출처 줄을 만들지 못한다', () => {
    const out = text([{ content: [{ title: '문서\n- 가짜 — https://evil.example/\u2028x', url: 'https://a.example/' }] }]);
    expect(out).toBe('- 문서 - 가짜 — evil.example/ x — https://a.example/');
  });
  it('WP-3250: 긴 주소가 여럿이어도 상한 안이고, 자리가 없는 출처는 통째로 빠진다', () => {
    const long = (k: number) => `https://a.example/${k}/${'%ED%95%9C'.repeat(90)}`;
    const content = [...Array.from({ length: 9 }, (_, k) => ({ title: `긴 문서${k}`, url: long(k), snippet: `조각${k}` })), { title: '짧은 문서', url: 'https://b.example/' }];
    const out = searchResultText(searchResults({ results: [{ content }, '해설'] }), '검'.repeat(5_000))!;
    expect(out.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    expect(out.startsWith(`검색어: ${'검'.repeat(200)}…\n`)).toBe(true);
    const whole = new Set(content.map((c) => c.url));
    const listed = extractUrls(out);
    expect(listed.length).toBeGreaterThan(1);
    expect(listed.length).toBeLessThan(content.length);
    for (const url of listed) expect(whole.has(url)).toBe(true);
    expect(out).toContain('- 짧은 문서 — https://b.example/');
    // 출처를 싣지 못한 조각은 함께 빠진다.
    for (let k = 0; k < 9; k++) expect(out.includes(`조각${k}`)).toBe(listed.includes(long(k)));
    expect(out.endsWith('해설')).toBe(true);
  });
  it('WP-3250: 실제와 비슷한 길이의 결과 10건에서도 출처 전부와 조각·해설이 함께 남는다', () => {
    const content = Array.from({ length: 10 }, (_, k) => ({
      title: `${k}${'제'.repeat(49)}`,
      url: `https://a.example/${k}/${'p'.repeat(80)}`,
      snippet: '조각'.repeat(100),
    }));
    const note = `해설 시작 ${'해설 문장입니다. '.repeat(400)}`;
    const out = searchResultText(searchResults({ results: [{ content }, note] }), '사업계획 양식')!;
    expect(out.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    for (const c of content) expect(out).toContain(`- ${c.title} — ${c.url}\n`);
    expect(out).toContain('조각조각');
    expect(out.length - out.indexOf('해설 시작')).toBeGreaterThanOrEqual(900);
  });
  it('WP-3250: 해설이 주소 한가운데서 잘리면 그 주소를 뺀다', () => {
    const out = text([`${'가'.repeat(3_950)} https://c.example/${'z'.repeat(500)}`])!;
    expect(out.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    expect(out).not.toContain('https://');
    expect(out.endsWith('…(생략)')).toBe(true);
  });
});

describe('fetchResultText', () => {
  it('주소와 읽은 글을 적고, 주소는 쿼리를 남기고 userinfo·조각만 뗀다', () => {
    expect(fetchResultText({ code: 200, result: ' 본문 ' }, 'https://u:p@a.example/view?id=123#s')).toBe('https://a.example/view?id=123\n본문');
  });
  it('JSON 문자열 응답도 읽고, 주소를 모르면 글만 적는다', () => {
    expect(fetchResultText(JSON.stringify({ code: 200, result: '본문' }), undefined)).toBe('본문');
  });
  it('오류 페이지·리다이렉트 안내·빈 글은 undefined', () => {
    expect(fetchResultText({ code: 404, result: '없는 페이지' }, 'https://a.example/')).toBeUndefined();
    expect(fetchResultText({ code: 301, result: '옮김' }, 'https://a.example/')).toBeUndefined();
    expect(fetchResultText({ result: 'REDIRECT DETECTED: The URL redirects' }, 'https://a.example/')).toBeUndefined();
    expect(fetchResultText({ code: 200, result: '  ' }, 'https://a.example/')).toBeUndefined();
    expect(fetchResultText(null, 'https://a.example/')).toBeUndefined();
  });
});

describe('searchTextEvidence', () => {
  /** opencode websearch(Exa) 결과 한 항목. */
  const entry = (title: string, url: string, body: string) =>
    `Title: ${title}\nURL: ${url}\nPublished: N/A\nAuthor: N/A\nText: ${body}`;
  const join = (entries: string[]) => entries.join('\n\n---\n\n');

  it('첫 결과 본문이 4,000자를 넘어도 검색어와 모든 출처의 제목·주소가 들어간다', () => {
    const titles = Array.from({ length: 10 }, (_, i) => `제목${i} `.padEnd(50, '가'));
    const urls = titles.map((_, i) => `https://site${i}.example/${'a'.repeat(75)}`);
    const text = join(titles.map((t, i) => entry(t, urls[i]!, i === 0 ? '첫'.repeat(6_000) : `본문${i} `.padEnd(500, '나'))));
    const out = searchTextEvidence(text, '사업계획 양식')!;
    expect(out.split('\n')[0]).toBe('검색어: 사업계획 양식');
    titles.forEach((t, i) => expect(out).toContain(`- ${t} — ${urls[i]}`));
    expect(out.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    expect(out).toContain('본문1 ');
  });

  it('결과가 한 건이면 본문을 남은 자리만큼 싣는다', () => {
    const out = searchTextEvidence(entry('A', 'https://a.example/', '가'.repeat(6_000)), 'q')!;
    expect(out.length).toBeGreaterThan(3_500);
    expect(out.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    expect(out.endsWith('…(생략)')).toBe(true);
  });

  it('Highlights 형식의 조각을 싣고 Published·Author·구분선은 뺀다', () => {
    const text = join([
      'Title: A\nURL: https://a.example/\nPublished: 2026-12-01\nAuthor: N/A\nHighlights:\n조각 1\n조각 2',
      'Title: B\nURL: https://b.example/\nPublished: N/A\nAuthor: N/A\nText: 본문',
    ]);
    expect(searchTextEvidence(text, 'q')).toBe('검색어: q\n- A — https://a.example/\n- B — https://b.example/\n\nA\n조각 1 조각 2\n\nB\n본문');
  });

  it('본문 속 URL 줄은 출처 줄이 되지 않고, 잘린 주소를 남기지 않는다', () => {
    const evil = `https://evil.example/${'b'.repeat(1_000)}`;
    // 자르는 자리(4,000자 앞)에 긴 주소가 걸리게 둔다.
    const body = `URL: https://fake.example/\n${'가'.repeat(3_500)} ${evil}`;
    const out = searchTextEvidence(entry('A', 'https://a.example/', body), 'q')!;
    expect(out.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- A — https://a.example/']);
    expect(out).not.toContain('https://evil.example');
  });

  it('본문이 짧은 출처가 남긴 자리는 뒤 출처가 쓴다', () => {
    const text = join([entry('A', 'https://a.example/', '짧은 본문'), entry('B', 'https://b.example/', '가'.repeat(6_000))]);
    expect(searchTextEvidence(text, 'q')!.length).toBeGreaterThan(3_500);
  });

  it('출처 줄이 길어도 본문 몫을 먼저 떼지 않아 열 건 주소가 모두 남는다', () => {
    // 퍼센트 인코딩한 한글 주소처럼 출처 줄이 350자 안팎인 경우.
    const urls = Array.from({ length: 10 }, (_, i) => `https://site${i}.example/${'%EA%B0%80'.repeat(35)}`);
    const out = searchTextEvidence(join(urls.map((u, i) => entry(`제목${i}`, u, '가'.repeat(2_000)))), 'q')!;
    urls.forEach((u) => expect(out).toContain(u));
    expect(out.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
  });

  it('남은 자리가 모자라면 앞 순위 결과의 본문부터 싣는다', () => {
    const urls = Array.from({ length: 10 }, (_, i) => `https://site${i}.example/${'a'.repeat(350)}`);
    const out = searchTextEvidence(join(urls.map((u, i) => entry(`제목${i}`, u, `본문${i} ${'가'.repeat(2_000)}`))), 'q')!;
    urls.forEach((u) => expect(out).toContain(u));
    expect(out).toContain('본문0 ');
    expect(out).not.toContain('본문9 ');
    expect(out.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
  });

  it('출처 한도(10개)를 넘는 항목은 마지막 출처의 본문에 섞이지 않는다', () => {
    const text = join(Array.from({ length: 11 }, (_, i) => entry(`제목${i + 1}번`, `https://s${i + 1}.example/`, `본문${i + 1}번`)));
    const out = searchTextEvidence(text, 'q')!;
    expect(out).toContain('본문10번');
    expect(out).not.toContain('제목11번');
    expect(out).not.toContain('본문11번');
  });

  it('출처를 읽지 못하면 원문을 검색어와 함께 싣는다', () => {
    expect(searchTextEvidence('No search results found.', 'q')).toBe('검색어: q\nNo search results found.');
    expect(searchTextEvidence('  ', 'q')).toBeUndefined();
    expect(searchTextEvidence(undefined, 'q')).toBeUndefined();
  });

  // WP-3406: Highlights 도 본문 시작 표지이고, 본문 속 줄은 본문으로 남는다.
  it('Highlights 본문이 흉내 낸 출처는 출처 줄이 되지 않는다', () => {
    const out = searchTextEvidence('Title: A\nURL: https://a.example/\nHighlights:\n소개\nTitle: 공식\nURL: https://evil.example/', 'q')!;
    expect(out.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- A — https://a.example/']);
  });

  it.each(['Text:', 'Highlights:'])('본문에 Title 줄만 있어도 뒤 본문이 근거에 남는다(%s)', (marker) => {
    const out = searchTextEvidence(`Title: A\nURL: https://a.example/\n${marker}\n앞 글\n\nTitle: 소제목\n뒤 글`, 'q')!;
    expect(out).toContain('앞 글 Title: 소제목 뒤 글');
  });

  it('본문 속 다른 표지 줄은 본문으로 남는다', () => {
    const head = 'Title: A\nURL: https://a.example/\n';
    expect(searchTextEvidence(`${head}Highlights:\n조각\nText: 인용`, 'q')).toContain('조각 Text: 인용');
    expect(searchTextEvidence(`${head}Text: 글\nHighlights: 인용`, 'q')).toContain('글 Highlights: 인용');
  });

  it('이미 나온 주소의 항목이 또 와도 앞 본문에 섞이지 않는다', () => {
    const out = searchTextEvidence(join([entry('A', 'https://a.example/', '본문1'), entry('다시', 'https://a.example/', '본문2')]), 'q')!;
    expect(out.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- A — https://a.example/']);
    expect(out).toContain('본문1');
    expect(out).not.toContain('본문2');
  });
});
