// @vitest-environment jsdom
// 인용문 언랩·조립 순수 함수 테스트. 저장된 원문은 완전 HTML 문서이므로
// <style> 누출 차단과 서식 보존을 동시에 단정한다(설계 §4.1).
// unwrapMailHtml 이 DOMParser(브라우저 API)를 쓰므로 이 파일만 jsdom 환경이 필요하다
// (vitest.config.ts 기본은 node — 위 docblock 예외 케이스에 해당).
import { describe, expect, it } from 'vitest';

import type { EmailAttachmentMeta } from '../types/mailMessage';
import { MAIL_HEADER_CELL_STYLE, MAIL_TABLE_STYLE } from './mailFormat';
import { decodeCid, resolveCidTargets } from './mailInlineImages';
import { buildQuote, plainTextToMailHtml, unwrapMailHtml } from './mailQuote';

// EmailMessageDetail(src/types/mailMessage.ts) 실제 필드는 대부분 nullable 이다.
// toAddresses 는 배열이 아니라 이미 콤마로 합쳐진 단일 문자열이다.
const detail = {
  id: 1,
  threadId: 't1',
  messageId: null,
  bodyHtml: null as string | null,
  bodyText: null as string | null,
  fromAddress: 'jiwon.park@example.com',
  fromName: '박지원',
  toAddresses: 'me@example.com',
  ccAddresses: null,
  bccAddresses: null,
  subject: '4분기 인프라 예산 재검토 요청',
  sentAt: '2026-08-09T02:30:00Z',
  receivedAt: '2026-08-09T02:30:00Z',
  seen: true,
  flagged: false,
  attachments: [],
  calendarInvite: null,
};

// 평문 원문 인용 pre 의 여는 태그 — 발송 메일에도 실리므로 줄바꿈 스타일을 인라인으로 단정한다.
const TEXT_PRE = '<pre style="white-space:pre-wrap; word-break:break-word; font-family:inherit">';

describe('unwrapMailHtml', () => {
  it('완전 문서를 body 내부 fragment 로 언랩한다', () => {
    const out = unwrapMailHtml(
      '<html><head><style>body{color:red}</style></head><body><p>본문</p></body></html>',
    );
    expect(out).not.toContain('<style');
    expect(out).not.toContain('<html');
    expect(out).not.toContain('<head');
    expect(out).toContain('<p>본문</p>');
  });

  it('body 안에 놓인 style·script·link·base·meta·title 을 제거한다', () => {
    const out = unwrapMailHtml(
      '<body><style>p{color:red}</style><script>alert(1)</script>' +
        '<link rel="stylesheet" href="x.css"><base href="/x"><meta charset="utf-8">' +
        '<title>제목</title><p>본문</p></body>',
    );
    expect(out).toBe('<p>본문</p>');
  });

  it('표·이미지·인라인 style·bgcolor·font 를 보존한다', () => {
    const out = unwrapMailHtml(
      '<html><body><table><tr><td bgcolor="#eee" style="color:#00f">셀</td></tr></table>' +
        '<img src="https://example.com/a.png"><font color="red">서명</font></body></html>',
    );
    expect(out).toContain('<table>');
    expect(out).toContain('bgcolor="#eee"');
    expect(out).toContain('style="color:#00f"');
    expect(out).toContain('<img');
    expect(out).toContain('<font color="red">');
  });

  it('연접된 다중 문서의 본문을 모두 담는다', () => {
    const out = unwrapMailHtml(
      '<html><body><p>첫째</p></body></html><html><body><p>둘째</p></body></html>',
    );
    expect(out).toContain('첫째');
    expect(out).toContain('둘째');
  });

  it('빈 문자열·null 유사 입력에 빈 문자열을 반환한다', () => {
    expect(unwrapMailHtml('')).toBe('');
  });

  it('아웃바운드 하드닝 — on* 핸들러 속성을 제거한다', () => {
    const out = unwrapMailHtml('<body><p onmouseover="alert(1)">본문</p></body>');
    expect(out).not.toContain('onmouseover');
    expect(out).toContain('본문');
  });

  it('아웃바운드 하드닝 — javascript: href 를 제거한다(공백·대소문자 변형 포함)', () => {
    const out = unwrapMailHtml(
      '<body><a href=" JavaScript:alert(1) ">클릭</a><a href="https://example.com">정상</a></body>',
    );
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('JavaScript:');
    expect(out).toContain('https://example.com');
  });

  it('아웃바운드 하드닝 — data:image/ src 는 보존하고 그 외 data: href 는 제거한다', () => {
    const out = unwrapMailHtml(
      '<body><img src="data:image/png;base64,AAA=">' +
        '<a href="data:text/html,<script>1</script>">링크</a></body>',
    );
    expect(out).toContain('data:image/png;base64,AAA=');
    expect(out).not.toContain('data:text/html');
  });

  it('아웃바운드 하드닝 — iframe/form/object/embed 를 제거한다', () => {
    const out = unwrapMailHtml(
      '<body><iframe src="https://evil.example"></iframe>' +
        '<form action="/x"><input></form><object></object><embed></embed><p>본문</p></body>',
    );
    expect(out).not.toContain('<iframe');
    expect(out).not.toContain('<form');
    expect(out).not.toContain('<object');
    expect(out).not.toContain('<embed');
    expect(out).toContain('<p>본문</p>');
  });
});

describe('buildQuote — 답장', () => {
  it('wp_quote gmail_quote 로 감싸고 구분선·머리를 감싸기 안에 넣는다 (WP-1746)', () => {
    const q = buildQuote({ ...detail, bodyHtml: '<html><body><p>원문</p></body></html>' }, 'reply');
    expect(q.html.startsWith('<div class="wp_quote gmail_quote"><hr>')).toBe(true);
    expect(q.html.endsWith('</div>')).toBe(true);
    expect(q.html).not.toContain('<blockquote');
    expect(q.html).toContain('<b>보낸 사람:</b> 박지원 &lt;jiwon.park@example.com&gt;');
    expect(q.html).toContain('<p>원문</p>');
    expect(q.html).not.toContain('<html');
    expect(q.html).not.toContain('님이 작성');
  });

  it('머리는 보낸 사람 → 보낸 날짜 → 받는 사람 → 참조 → 제목 순서다', () => {
    const q = buildQuote(
      { ...detail, ccAddresses: 'cc@example.com', bodyText: '본문' },
      'reply',
    );
    expect(q.text.split('\n').slice(0, 5)).toEqual([
      '보낸 사람: 박지원 <jiwon.park@example.com>',
      '보낸 날짜: 2026년 8월 9일 일요일 오전 11:30',
      '받는 사람: me@example.com',
      '참조: cc@example.com',
      '제목: 4분기 인프라 예산 재검토 요청',
    ]);
    const order = ['보낸 사람:', '보낸 날짜:', '받는 사람:', '참조:', '제목:'].map((label) =>
      q.html.indexOf(`<b>${label}</b>`),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('참조가 없으면 참조 줄을 뺀다', () => {
    const q = buildQuote({ ...detail, ccAddresses: null, bodyText: 'x' }, 'reply');
    expect(q.text).not.toContain('참조:');
    expect(q.html).not.toContain('참조:');
    const blank = buildQuote({ ...detail, ccAddresses: '  ', bodyText: 'x' }, 'reply');
    expect(blank.text).not.toContain('참조:');
  });

  it('받는 사람이 비면 받는 사람 줄을 뺀다', () => {
    const q = buildQuote({ ...detail, toAddresses: null, bodyText: 'x' }, 'reply');
    expect(q.text).not.toContain('받는 사람:');
    expect(q.html).not.toContain('받는 사람:');
  });

  it('받는 사람이 여러 명이면 쉼표로 이은 한 줄 그대로 둔다', () => {
    const to = 'a@example.com, b@example.com, c@example.com, d@example.com';
    const q = buildQuote({ ...detail, toAddresses: to, bodyText: 'x' }, 'reply');
    expect(q.text.split('\n')).toContain(`받는 사람: ${to}`);
  });

  it('접힌 머리의 줄바꿈·탭(\\r\\n\\t)은 공백 하나로 모아 머리 항목마다 정확히 한 줄이다', () => {
    const q = buildQuote(
      {
        ...detail,
        fromName: '박\r\n지원',
        toAddresses: 'a@example.com,\r\n\tb@example.com,\r\n\t c@example.com',
        ccAddresses: 'cc@example.com,\r\n\tdd@example.com',
        subject: '4분기\r\n\t예산',
        bodyText: '본문',
      },
      'reply',
    );
    expect(q.text.split('\n').slice(0, 6)).toEqual([
      '보낸 사람: 박 지원 <jiwon.park@example.com>',
      '보낸 날짜: 2026년 8월 9일 일요일 오전 11:30',
      '받는 사람: a@example.com, b@example.com, c@example.com',
      '참조: cc@example.com, dd@example.com',
      '제목: 4분기 예산',
      '',
    ]);
    expect(q.text).not.toMatch(/[\r\t]/);
    expect(q.html).toContain('<b>받는 사람:</b> a@example.com, b@example.com, c@example.com<br>');
  });

  it('이름이 없으면 보낸 사람은 주소만, 주소도 없으면 이름만', () => {
    const noName = buildQuote({ ...detail, fromName: '', bodyText: 'x' }, 'reply');
    expect(noName.text.split('\n')[0]).toBe('보낸 사람: jiwon.park@example.com');
    const noAddr = buildQuote({ ...detail, fromAddress: null, bodyText: 'x' }, 'reply');
    expect(noAddr.text.split('\n')[0]).toBe('보낸 사람: 박지원');
  });

  it('이름·주소·제목의 < & 를 html 에서 escape 한다', () => {
    const q = buildQuote(
      { ...detail, fromName: 'A&B <팀>', subject: '<b>견적</b> & 일정', bodyText: 'x' },
      'reply',
    );
    expect(q.html).toContain('A&amp;B &lt;팀&gt; &lt;jiwon.park@example.com&gt;');
    expect(q.html).toContain('&lt;b&gt;견적&lt;/b&gt; &amp; 일정');
    expect(q.html).not.toContain('<b>견적</b>');
  });

  it('앞에 빈 p 를 붙이지 않는다 (에디터 밖이므로 불필요)', () => {
    const q = buildQuote({ ...detail, bodyHtml: '<p>원문</p>' }, 'reply');
    expect(q.html).not.toContain('<p></p>');
  });

  it('bodyHtml 이 없으면 bodyText 를 escape 해 pre 로 감싸 머리 아래 둔다', () => {
    const q = buildQuote({ ...detail, bodyText: 'a < b & c' }, 'reply');
    expect(q.html).toContain(`${TEXT_PRE}a &lt; b &amp; c</pre>`);
    expect(q.html.indexOf('<b>제목:</b>')).toBeLessThan(q.html.indexOf(TEXT_PRE));
  });

  // 긴 문단은 폭에 맞춰 접히되, 원문의 줄바꿈·들여쓰기는 pre 로 유지해야 한다 (WP-3519)
  it.each(['reply', 'forward'] as const)('평문 원문은 %s 에서 줄바꿈 스타일을 인라인으로 싣고 줄·들여쓰기를 그대로 둔다', (mode) => {
    const q = buildQuote({ ...detail, bodyText: '첫 줄\n  둘째 줄' }, mode);
    expect(q.html).toContain(`${TEXT_PRE}첫 줄\n  둘째 줄</pre>`);
    expect(q.text.endsWith('첫 줄\n  둘째 줄')).toBe(true);
  });

  it('bodyHtml 안의 pre 는 원문 서식이라 건드리지 않는다', () => {
    const q = buildQuote({ ...detail, bodyHtml: '<pre>code</pre>' }, 'reply');
    expect(q.html).toContain('<pre>code</pre>');
  });

  it('원문 본문이 아예 없으면 머리만 붙는다', () => {
    const q = buildQuote({ ...detail }, 'reply');
    expect(q.html).toContain('<b>제목:</b>');
    expect(q.html.endsWith('<br></div>')).toBe(true);
    expect(q.text.split('\n').at(-1)).toBe('');
  });

  it('text 는 머리 줄 + 빈 줄 + 원문이고 > 접두·구분선 줄이 없다', () => {
    const q = buildQuote({ ...detail, bodyText: '첫 줄\n둘째 줄' }, 'reply');
    const lines = q.text.split('\n');
    expect(lines[0]).toBe('보낸 사람: 박지원 <jiwon.park@example.com>');
    expect(lines.slice(-3)).toEqual(['', '첫 줄', '둘째 줄']);
    expect(q.text).not.toMatch(/^> /m);
    expect(q.text).not.toMatch(/^[-_=]{5,}/m);
    expect(q.text).not.toContain('님이 작성');
  });

  it('bodyText 가 없으면 bodyHtml 에서 텍스트를 추출한다', () => {
    const q = buildQuote({ ...detail, bodyHtml: '<p>추출된 문장</p>' }, 'reply');
    expect(q.text).toContain('추출된 문장');
  });

  it('meta 에 발신자·제목·칩용 짧은 날짜를 담는다', () => {
    const q = buildQuote({ ...detail, bodyHtml: '<p>x</p>' }, 'reply');
    // 옛 meta.date(긴 날짜)는 없앴다 — 키는 이 셋뿐이다.
    expect(Object.keys(q.meta).sort()).toEqual(['dateShort', 'from', 'subject']);
    expect(q.meta).toMatchObject({ from: '박지원', subject: '4분기 인프라 예산 재검토 요청' });
    // 칩용 짧은 표기는 시:분을 포함하지 않는다(칩 오버플로 방지).
    expect(q.meta.dateShort).not.toBe('');
    expect(q.meta.dateShort).not.toMatch(/\d:\d/);
  });

  it('fromName 이 없으면 fromAddress 를 표시명으로 쓴다', () => {
    const q = buildQuote({ ...detail, fromName: '', bodyHtml: '<p>x</p>' }, 'reply');
    expect(q.meta.from).toBe('jiwon.park@example.com');
  });

  it('text 추출 시 body 안 style 내용이 새지 않는다 (textContent 는 style 텍스트도 포함하므로 언랩 필수)', () => {
    const q = buildQuote(
      { ...detail, bodyHtml: '<html><body><style>p{color:red}</style><p>본문</p></body></html>' },
      'reply',
    );
    expect(q.text).not.toContain('p{color:red}');
    expect(q.text).toContain('본문');
  });

  it('text 추출 시 블록 요소 경계에 개행/탭 구분자를 넣는다 (textContent 는 구분자가 없어 한 줄로 붙는다)', () => {
    const q = buildQuote(
      {
        ...detail,
        bodyHtml: '<p>첫째</p><p>둘째</p><table><tr><td>A</td><td>B</td></tr></table>',
      },
      'reply',
    );
    const lines = q.text.split('\n');
    const firstIdx = lines.findIndex((l) => l.includes('첫째'));
    const secondIdx = lines.findIndex((l) => l.includes('둘째'));
    expect(firstIdx).toBeGreaterThanOrEqual(0);
    expect(secondIdx).toBeGreaterThan(firstIdx);
    // A/B 는 같은 줄이라도 탭(혹은 공백) 구분자로 붙어 있으면 안 된다("AB" 로 붙지 않는다).
    expect(q.text).not.toContain('AB');
    expect(q.text).toMatch(/A[\t ]+B|A\n.*B/);
  });
});

describe('buildQuote — sentAt null', () => {
  it('dateShort 는 빈 문자열이다', () => {
    const q = buildQuote({ ...detail, sentAt: null, bodyHtml: '<p>x</p>' }, 'reply');
    expect(q.meta.dateShort).toBe('');
  });

  it('답장·전달 머리에서 보낸 날짜 줄 자체를 생략한다', () => {
    for (const mode of ['reply', 'forward'] as const) {
      const q = buildQuote({ ...detail, sentAt: null, bodyHtml: '<p>x</p>' }, mode);
      expect(q.html).not.toContain('보낸 날짜:');
      expect(q.text).not.toContain('보낸 날짜:');
      expect(q.text.split('\n')[1]).toBe('받는 사람: me@example.com');
    }
  });
});

describe('buildQuote — 전달', () => {
  it('답장과 같은 감싸기·머리를 쓰고 옛 「전달된 메일」 줄·옛 이름을 쓰지 않는다 (WP-1746)', () => {
    const q = buildQuote({ ...detail, bodyHtml: '<p>원문</p>' }, 'forward');
    const reply = buildQuote({ ...detail, bodyHtml: '<p>원문</p>' }, 'reply');
    expect(q.html).toBe(reply.html);
    expect(q.text).toBe(reply.text);
    expect(q.variant).toBe('forward');
    expect(q.html).not.toContain('전달된 메일');
    expect(q.html).not.toContain('보낸사람:');
    expect(q.html).not.toContain('받는사람:');
    expect(q.html).toContain('4분기 인프라 예산 재검토 요청');
  });

  it('text 에 > 접두를 쓰지 않는다', () => {
    const q = buildQuote({ ...detail, bodyText: '첫 줄' }, 'forward');
    expect(q.text).not.toContain('전달된 메일');
    expect(q.text).not.toContain('> 첫 줄');
    expect(q.text).toContain('첫 줄');
  });

  it('text 추출 시 body 안 style 내용이 새지 않는다', () => {
    const q = buildQuote(
      { ...detail, bodyHtml: '<html><body><style>p{color:red}</style><p>본문</p></body></html>' },
      'forward',
    );
    expect(q.text).not.toContain('p{color:red}');
    expect(q.text).toContain('본문');
  });
});

// WP-69 — 인용문 cid 이미지: 매칭되면 재첨부 대상으로 수집(src 유지), 매칭 안 되면 <img> 제거.
describe('buildQuote — 인라인 이미지(cid)', () => {
  const img = (o: Partial<EmailAttachmentMeta> & { id: number }): EmailAttachmentMeta => ({
    filename: null,
    contentType: 'image/png',
    sizeBytes: 10,
    contentId: null,
    ...o,
  });

  it('첨부와 매칭된 cid 는 src 를 유지하고 재첨부 대상으로 수집한다 (Content-ID 는 디코딩·대소문자 보존)', () => {
    const q = buildQuote(
      {
        ...detail,
        bodyHtml: '<p>안내</p><img src="cid:Image001.PNG%4001D9"><img src="cid:7dc8.png">',
        attachments: [img({ id: 5, filename: 'image001.png' }), img({ id: 6, filename: '7dc8.png' })],
      },
      'reply',
    );
    expect(q.html).toContain('src="cid:Image001.PNG%4001D9"');
    expect(q.html).toContain('src="cid:7dc8.png"');
    expect(q.inlineImages.map(({ attachment, contentId }) => ({ attachmentId: attachment.id, contentId }))).toEqual([
      { attachmentId: 5, contentId: 'Image001.PNG@01D9' },
      { attachmentId: 6, contentId: '7dc8.png' },
    ]);
  });

  it('매칭되지 않은 cid 이미지는 인용문에서 제거한다 (수신자에게 깨진 이미지 방지)', () => {
    const q = buildQuote(
      { ...detail, bodyHtml: '<p>본문</p><img src="cid:gone.png"><img src="https://x/y.png">' },
      'forward',
    );
    expect(q.html).not.toContain('cid:gone.png');
    expect(q.html).toContain('https://x/y.png');
    expect(q.inlineImages).toEqual([]);
  });

  it('그대로 보낼 수 없는 Content-ID(비ASCII·250자 넘음)는 보낼 수 있는 값으로 바꿔 그림을 유지한다 (WP-3474)', () => {
    // 이름이 255자를 넘는 그림 — API 이름만 잘려 온다
    const long = `${'r'.repeat(260)}.png`;
    const q = buildQuote(
      {
        ...detail,
        bodyHtml:
          `<img src="cid:${long}"><img src="cid:%ED%95%9C.png"><img src="cid:logo.png"><img src="cid:${long}">`,
        attachments: [
          img({ id: 1, filename: `${'r'.repeat(251)}.png` }),
          img({ id: 2, filename: '한.png' }),
          img({ id: 3, filename: 'logo.png' }),
        ],
      },
      'reply',
    );
    expect(q.inlineImages.map(({ attachment, contentId }) => ({ id: attachment.id, contentId }))).toEqual([
      { id: 1, contentId: 'quote-1@genia-works' },
      { id: 2, contentId: 'quote-2@genia-works' },
      { id: 3, contentId: 'logo.png' },
    ]);
    const doc = new DOMParser().parseFromString(q.html, 'text/html');
    expect([...doc.querySelectorAll('img')].map((el) => el.getAttribute('src'))).toEqual([
      'cid:quote-1@genia-works',
      'cid:quote-2@genia-works',
      'cid:logo.png',
      'cid:quote-1@genia-works',
    ]);
  });

  it('같은 cid 를 여러 번 참조해도 재첨부는 1회', () => {
    const q = buildQuote(
      {
        ...detail,
        bodyHtml: '<img src="cid:a.png"><p>중간</p><img src="cid:a.png">',
        attachments: [img({ id: 1, filename: 'a.png' })],
      },
      'reply',
    );
    expect(q.inlineImages.map((i) => i.contentId)).toEqual(['a.png']);
    expect(q.html.match(/cid:a\.png/g)).toHaveLength(2);
  });

  it('다른 cid 가 같은 첨부를 가리키면 재첨부는 첨부당 1회 — 뒤 참조는 첫 cid 로 바꿔 그림을 유지한다 (WP-1522)', () => {
    // Outlook 식 `image001.png@01D9` 와 파일명 `image001.png` 가 둘 다 파일명 매칭으로 같은 첨부(id 1)에 닿는다
    const q = buildQuote(
      {
        ...detail,
        bodyHtml: '<img src="cid:image001.png@01D9"><p>중간</p><img src="cid:image001.png">',
        attachments: [img({ id: 1, filename: 'image001.png' })],
      },
      'reply',
    );
    expect(q.inlineImages.map(({ attachment, contentId }) => ({ id: attachment.id, contentId }))).toEqual([
      { id: 1, contentId: 'image001.png@01D9' },
    ]);
    expect(q.html.match(/cid:image001\.png@01D9/g)).toHaveLength(2);
    expect(q.html).not.toContain('cid:image001.png"');
  });

  it('정리한 이름이 같은 두 그림은 각각 다른 첨부로 싣는다 (WP-3474)', () => {
    // 원본 `img/1.png`·`img_1.png` 가 API 에서는 둘 다 `img_1.png` 로 온다
    const q = buildQuote(
      {
        ...detail,
        bodyHtml: '<img src="cid:img/1.png"><img src="cid:img_1.png">',
        attachments: [img({ id: 1, filename: 'img_1.png' }), img({ id: 2, filename: 'img_1.png' })],
      },
      'reply',
    );
    expect(q.inlineImages.map(({ attachment, contentId }) => ({ id: attachment.id, contentId }))).toEqual([
      { id: 1, contentId: 'img/1.png' },
      { id: 2, contentId: 'img_1.png' },
    ]);
    expect(q.html).toContain('src="cid:img/1.png"');
    expect(q.html).toContain('src="cid:img_1.png"');
  });

  it('주석 안의 참조가 있어도 화면에 보인 것과 같은 첨부를 싣는다 (WP-3474)', () => {
    const bodyHtml = '<!--[if mso]><v:imagedata src="cid:img/1.png"><![endif]--><img src="cid:img_1.png">';
    const attachments = [img({ id: 1, filename: 'img_1.png' }), img({ id: 2, filename: 'img_1.png' })];
    const shown = resolveCidTargets(bodyHtml, attachments).find((t) => t.cid === 'img_1.png');
    const q = buildQuote({ ...detail, bodyHtml, attachments }, 'reply');
    expect(shown?.att.id).toBe(2);
    expect(q.inlineImages.map((i) => i.attachment.id)).toEqual([2]);
  });

  it('첫 cid 에 %25(퍼센트) 인코딩이 있어도 뒤 참조를 바꾼 값이 같은 Content-ID 로 풀린다 (WP-1522)', () => {
    // 본문 `a%252541.png` → Content-ID `a%2541.png`. 디코딩한 값을 그대로 다시 쓰면 `a%41.png` 로 한 번 더 풀려 어긋난다
    const q = buildQuote(
      {
        ...detail,
        bodyHtml: '<img src="cid:a%252541.png"><img src="cid:a%252541.png@01D9">',
        attachments: [img({ id: 1, filename: 'a%2541.png' })],
      },
      'reply',
    );
    expect(q.inlineImages.map((i) => i.contentId)).toEqual(['a%2541.png']);
    const doc = new DOMParser().parseFromString(q.html, 'text/html');
    const ids = [...doc.querySelectorAll('img')].map((el) => decodeCid((el.getAttribute('src') ?? '').slice(4)));
    expect(ids).toEqual(['a%2541.png', 'a%2541.png']);
  });
});

describe('plainTextToMailHtml (WP-576)', () => {
  it('한 줄은 한 문단, 빈 줄은 빈 문단 — 에디터에서 Enter 로 쓴 모양과 같다', () => {
    expect(plainTextToMailHtml('안녕하세요.\n\n본문 첫 줄\n둘째 줄\n')).toBe(
      '<p>안녕하세요.</p><p></p><p>본문 첫 줄</p><p>둘째 줄</p>',
    )
  })
  it('글자는 escape 하고 CRLF 도 줄바꿈으로 본다', () => {
    expect(plainTextToMailHtml('<b>a</b> & "b"\r\nc')).toBe('<p>&lt;b&gt;a&lt;/b&gt; &amp; &quot;b&quot;</p><p>c</p>')
  })

  it('서식 메일에 답장하면 인용문이 인라인 style·표를 그대로 지닌다 (WP-1524)', () => {
    const html =
      `<p style="text-align: center"><span style="color: #dc2626; font-size: 18px">빨강</span></p>` +
      `<table cellspacing="0" cellpadding="0" style="${MAIL_TABLE_STYLE}"><tbody><tr><th style="${MAIL_HEADER_CELL_STYLE}">항목</th></tr></tbody></table>`
    const q = buildQuote({ ...detail, bodyHtml: html }, 'reply')
    expect(q.html).toContain('color: #dc2626')
    expect(q.html).toContain('font-size: 18px')
    expect(q.html).toContain('text-align: center')
    expect(q.html).toContain(MAIL_TABLE_STYLE)
    expect(q.html).toContain(MAIL_HEADER_CELL_STYLE)
  })
})

// WP-3580 — 받는 사람·참조에 저장된 원문(IMAP)은 이름이 인코딩돼 있을 수 있다. 인용 머리에는 푼 이름을 보인다.
describe('buildQuote — 받는 사람·참조 이름 풀기 (WP-3580)', () => {
  const modes = ['reply', 'forward'] as const;
  const encoded = '=?UTF-8?B?7ZmN6ri464+Z?=';
  const headerOf = (patch: { toAddresses?: string; ccAddresses?: string }, mode: (typeof modes)[number] = 'reply') =>
    buildQuote({ ...detail, ...patch, bodyText: '본문' }, mode);
  const lineOf = (text: string, label: string) => text.split('\n').find((l) => l.startsWith(`${label}: `));

  it.each(modes)('%s: 인코딩된 이름을 풀어 text·html 에 보인다(접혀 저장된 것 포함)', (mode) => {
    const q = headerOf(
      {
        toAddresses: `${encoded} <hong@example.com>, b@example.com`,
        ccAddresses: `${encoded}\r\n <hong@example.com>`,
      },
      mode,
    );
    expect(lineOf(q.text, '받는 사람')).toBe('받는 사람: 홍길동 <hong@example.com>, b@example.com');
    expect(lineOf(q.text, '참조')).toBe('참조: 홍길동 <hong@example.com>');
    expect(q.html).toContain('홍길동 &lt;hong@example.com&gt;');
    expect(q.html).not.toContain('=?');
  });

  it('따옴표 안 쉼표가 든 이름은 감싼 채 한 사람으로 둔다', () => {
    const q = headerOf({ toAddresses: '"김, 철수" <kim@example.com>, b@example.com' });
    expect(lineOf(q.text, '받는 사람')).toBe('받는 사람: "김, 철수" <kim@example.com>, b@example.com');
  });

  it('풀어야 쉼표가 드러나는 이름도 따옴표로 감싼다', () => {
    // base64("김, 철수")
    const q = headerOf({ toAddresses: '=?UTF-8?B?6rmALCDssqDsiJg=?= <kim@example.com>, b@example.com' });
    expect(lineOf(q.text, '받는 사람')).toBe('받는 사람: "김, 철수" <kim@example.com>, b@example.com');
  });

  it('풀었더니 줄바꿈이 든 이름도 머리는 한 줄이다', () => {
    // base64("홍\n길동")
    const q = headerOf({ toAddresses: '=?UTF-8?B?7ZmNCuq4uOuPmQ==?= <hong@example.com>' });
    expect(lineOf(q.text, '받는 사람')).toBe('받는 사람: 홍 길동 <hong@example.com>');
    expect(q.html).toContain('<b>받는 사람:</b> 홍 길동 &lt;hong@example.com&gt;<br>');
  });

  it('주소 없는 그룹 표기만 있으면 원문 그대로 둔다', () => {
    const q = headerOf({ toAddresses: 'undisclosed-recipients:;' });
    expect(lineOf(q.text, '받는 사람')).toBe('받는 사람: undisclosed-recipients:;');
  });

  it('인코딩된 이름 말고는 원문 표기를 바꾸지 않는다(이스케이프된 따옴표·그룹)', () => {
    const raw = '"Kim \\"A, B\\" Lee" <kim@example.com>, Team: a@example.com, b@example.com;';
    expect(lineOf(headerOf({ toAddresses: raw }).text, '받는 사람')).toBe(`받는 사람: ${raw}`);
    const group = headerOf({ toAddresses: `Team: ${encoded} <hong@example.com>;` });
    expect(lineOf(group.text, '받는 사람')).toBe('받는 사람: Team: 홍길동 <hong@example.com>;');
  });

  it('따옴표 안의 인코딩된 이름은 따옴표를 겹치지 않고 푼다', () => {
    const q = headerOf({ toAddresses: '"=?UTF-8?B?6rmALCDssqDsiJg=?= (영업)" <kim@example.com>' });
    expect(lineOf(q.text, '받는 사람')).toBe('받는 사람: "김, 철수 (영업)" <kim@example.com>');
  });

  // base64("김, 철수")
  const kim = '=?UTF-8?B?6rmALCDssqDsiJg=?=';

  it.each([
    ['뒤에 따옴표 없음', `"Lee <lee@example.com>, ${kim} <kim@example.com>`, '"Lee <lee@example.com>, "김, 철수" <kim@example.com>'],
    [
      '뒤에 다른 사람의 따옴표',
      `"Lee <lee@example.com>, ${kim} <kim@example.com>, "Park" <park@example.com>`,
      '"Lee <lee@example.com>, "김, 철수" <kim@example.com>, "Park" <park@example.com>',
    ],
    [
      '닫히지 않은 따옴표가 뒤에 옴',
      `"${kim} (영업)" <kim@example.com>, "Lee <lee@example.com>`,
      '"김, 철수 (영업)" <kim@example.com>, "Lee <lee@example.com>',
    ],
    [
      '닫히지 않은 따옴표 뒤가 주소만 있는 사람',
      `"lee@example.com, "${kim} (영업)" <kim@example.com>`,
      '"lee@example.com, "김, 철수 (영업)" <kim@example.com>',
    ],
    ['이름에 자기 주소가 든 따옴표', `"${kim} <kim@example.com>" <kim@example.com>`, '"김, 철수 <kim@example.com>" <kim@example.com>'],
    ['쉼표로 끝나는 따옴표 이름', `"${kim}, " <kim@example.com>`, '"김, 철수, " <kim@example.com>'],
    ['따옴표 밖 역슬래시 바로 뒤', `SALES\\${encoded} <hong@example.com>`, 'SALES\\홍길동 <hong@example.com>'],
    ['따옴표 안의 꺾쇠', `"${kim} <영업>" <kim@example.com>`, '"김, 철수 <영업>" <kim@example.com>'],
  ])('따옴표는 그 이름만 감싼 것으로 본다(%s)', (_, raw, shown) => {
    expect(lineOf(headerOf({ toAddresses: raw }).text, '받는 사람')).toBe(`받는 사람: ${shown}`);
  });

  // 이름마다 앞을 다시 훑으면 4만 명에 수십 초가 든다(지금은 1초 안) — 기계가 바빠도 걸리지 않게 상한을 넉넉히 둔다
  it('받는 사람이 아주 많아도 금방 푼다', { timeout: 120_000 }, () => {
    const raw = Array.from({ length: 40_000 }, (_, i) => `${kim} <kim${i}@example.com>`).join(', ');
    const started = performance.now();
    const line = lineOf(headerOf({ toAddresses: raw }).text, '받는 사람');
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(line).toContain('"김, 철수" <kim39999@example.com>');
  });

  it('모르는 문자셋 이름은 원문 그대로 둔다', () => {
    const q = headerOf({ toAddresses: '=?x-unknown?B?YWJj?= <a@example.com>' });
    expect(lineOf(q.text, '받는 사람')).toBe('받는 사람: =?x-unknown?B?YWJj?= <a@example.com>');
  });
});
