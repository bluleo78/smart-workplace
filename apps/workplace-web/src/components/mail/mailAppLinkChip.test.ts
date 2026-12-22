// @vitest-environment jsdom
// 메일 앱 링크 칩 노드(WP-3173) — 붙여넣기 → 카드 → 칩 변환, 실행 취소, 저장 HTML 왕복을 순수 에디터로 본다.
// 칩 모양(제목·자물쇠)은 MailAppLinkChipView.test.tsx, 작성창 배선은 MailComposer.test.tsx 가 본다.
import '@/test/fakeClipboardEvent';

import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, expect, test, vi } from 'vitest';

import { type AppLink, currentAppHosts, mailAppHosts, setPublicAppHost } from '@/lib/appLinks';

import { MailAppLinkChip } from './mailAppLinkChip';
import { applyLink, MailLink } from './mailEditorLink';
import { mailBodyInfo, mailComposerHtml } from './mailSignatureNode';

const URL1 = 'https://works.example.com/projects/DEMO/issues/1';
const URL2 = 'https://works.example.com/wiki/open/7';
const TITLE = '비밀 제목';
const CHIP1 = `<a href="${URL1}" data-app-link="ISSUE">${URL1}</a>`;

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

/** 작성창과 같은 링크 확장을 단 에디터 — 카드 조회는 테스트가 준다(기본은 바로 받음). */
function make(content = '', loadCard: (link: AppLink) => Promise<unknown> = async () => ({ title: TITLE }), appHosts = () => ['works.example.com'] as readonly string[]): Editor {
  editor = new Editor({
    extensions: [StarterKit, MailLink, MailAppLinkChip.configure({ loadCard, appHosts })],
    content,
  });
  return editor;
}

/** 카드 조회 뒤 일(마이크로태스크)이 모두 끝나게 한 틱 넘긴다. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** 문서 안 칩 수. */
function chips(ed: Editor): number {
  let n = 0;
  ed.state.doc.descendants((node) => {
    if (node.type.name === 'mailAppLink') n += 1;
  });
  return n;
}

/** 원하는 때에 끝내는 카드 조회. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<unknown>((r) => {
    resolve = () => r({ title: TITLE });
  });
  return { load: () => promise, resolve };
}

/** 커서 자리에 타자처럼 글자를 넣는다 — 커서 앞 mark(링크)를 이어받는다. */
function type(ed: Editor, text: string) {
  for (const ch of text) ed.view.dispatch(ed.state.tr.insertText(ch));
}

test('붙여넣은 이슈 주소는 카드를 받으면 칩이 되고 HTML·text 에는 주소만 남는다', async () => {
  const loadCard = vi.fn(async () => ({ title: TITLE }));
  const ed = make('', loadCard);
  ed.view.pasteText(URL1);
  await settle();
  expect(loadCard).toHaveBeenCalledTimes(1);
  expect(loadCard).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ISSUE', key: 'DEMO', number: 1 }));
  expect(ed.getHTML()).toBe(`<p>${CHIP1}</p>`);
  expect(ed.getHTML()).not.toContain(TITLE);
  expect(ed.getText()).toBe(URL1);
});

test('실행 취소 한 번이면 주소 글자이고 다시 칩이 되지 않는다', async () => {
  const ed = make();
  ed.view.pasteText(URL1);
  await settle();
  expect(chips(ed)).toBe(1);
  ed.commands.undo();
  await settle();
  expect(chips(ed)).toBe(0);
  expect(ed.getText()).toBe(URL1);
  // 다시 실행하면 칩으로 돌아온다.
  ed.commands.redo();
  expect(chips(ed)).toBe(1);
});

test('카드 조회 실패·외부 주소·글자를 따로 적은 링크는 그대로다', async () => {
  const failing = make('', () => Promise.reject(new Error('404')));
  failing.view.pasteText(URL1);
  await settle();
  expect(chips(failing)).toBe(0);
  expect(failing.getText()).toBe(URL1);
  failing.destroy();

  const loadCard = vi.fn(async () => ({}));
  const ed = make('', loadCard);
  ed.view.pasteHTML(`<p>https://other.example.org/projects/DEMO/issues/1 <a href="${URL1}">여기</a></p>`);
  await settle();
  expect(loadCard).not.toHaveBeenCalled();
  expect(chips(ed)).toBe(0);
  expect(ed.getText()).toContain('여기');
});

test('받는 사이 글자를 고치면 바꾸지 않는다', async () => {
  const card = deferred();
  const ed = make('', card.load);
  ed.view.pasteText(URL1);
  // 주소 가운데 글자 하나를 지운다.
  ed.view.dispatch(ed.state.tr.delete(10, 11));
  const edited = ed.getHTML();
  card.resolve();
  await settle();
  expect(ed.getHTML()).toBe(edited);
  expect(chips(ed)).toBe(0);
});

test('받는 사이 주소 가운데서 줄을 나누거나 통째로 지우면 바꾸지 않는다', async () => {
  const split = deferred();
  const ed = make('', split.load);
  ed.view.pasteText(URL1);
  ed.chain().setTextSelection(10).splitBlock().run();
  split.resolve();
  await settle();
  expect(chips(ed)).toBe(0);
  expect(ed.state.doc.childCount).toBe(2);
  ed.destroy();

  const gone = deferred();
  const ed2 = make('', gone.load);
  ed2.view.pasteText(URL1);
  ed2.commands.setContent('<p>다른 글</p>', true);
  gone.resolve();
  await settle();
  expect(ed2.getHTML()).toBe('<p>다른 글</p>');
});

test('받는 사이 앞에 글을 써도 그 주소 자리만 칩이 되고 커서·서식 선택은 그대로다', async () => {
  const card = deferred();
  const ed = make('', card.load);
  ed.view.pasteText(URL1);
  ed.view.dispatch(ed.state.tr.insertText('앞 ', 1));
  // 커서를 앞에 두고 굵게를 켜 둔 상태 — 변환이 이 선택을 지우면 안 된다.
  ed.chain().setTextSelection(2).toggleBold().run();
  card.resolve();
  await settle();
  expect(ed.getHTML()).toBe(`<p>앞 ${CHIP1}</p>`);
  type(ed, '가');
  expect(ed.getHTML()).toBe(`<p>앞<strong>가</strong> ${CHIP1}</p>`);
});

test('타자로 친 주소(붙여넣기 아님)는 바꾸지 않는다', async () => {
  const loadCard = vi.fn(async () => ({}));
  const ed = make('', loadCard);
  type(ed, `${URL1} `);
  await settle();
  expect(loadCard).not.toHaveBeenCalled();
  expect(chips(ed)).toBe(0);
});

test('이미 있던 주소 옆에 글을 붙여도 그 주소는 바꾸지 않는다', async () => {
  const loadCard = vi.fn(async () => ({}));
  const ed = make(`<p>${URL1} </p>`, loadCard);
  ed.commands.setTextSelection(ed.state.doc.content.size - 1);
  ed.view.pasteText('붙인 글');
  await settle();
  expect(loadCard).not.toHaveBeenCalled();
});

test('한 번에 여러 주소를 붙이면 각각 칩이 된다', async () => {
  const ed = make();
  ed.view.pasteText(`${URL1} 그리고 ${URL2} 그리고 ${URL1}`);
  await settle();
  expect(chips(ed)).toBe(3);
  expect(ed.getText()).toBe(`${URL1} 그리고 ${URL2} 그리고 ${URL1}`);
});

test('한 번 붙여넣기에서 50개까지만 카드를 받는다', async () => {
  const loadCard = vi.fn(async () => ({}));
  const ed = make('', loadCard);
  ed.view.pasteText(Array.from({ length: 52 }, (_, i) => `https://works.example.com/wiki/open/${i + 1}`).join(' '));
  await settle();
  expect(loadCard).toHaveBeenCalledTimes(50);
  expect(chips(ed)).toBe(50);
});

test('한글 조합 중에 받은 카드는 조합이 끝난 뒤 칩이 된다', async () => {
  const card = deferred();
  const ed = make('', card.load);
  ed.view.pasteText(URL1);
  ed.view.dom.dispatchEvent(new Event('compositionstart'));
  expect(ed.view.composing).toBe(true);
  card.resolve();
  await settle();
  expect(chips(ed)).toBe(0);
  ed.view.dom.dispatchEvent(new Event('compositionend'));
  await vi.waitFor(() => expect(chips(ed)).toBe(1));
});

test.each(['카드 도착 뒤 파괴', '파괴 뒤 카드 도착'])('조합 중 에디터를 없애면 바꾸지 않는다(%s)', async (order) => {
  const card = deferred();
  const ed = make('', card.load);
  ed.view.pasteText(URL1);
  ed.view.dom.dispatchEvent(new Event('compositionstart'));
  const dispatch = vi.spyOn(ed.view, 'dispatch');
  if (order === '카드 도착 뒤 파괴') {
    card.resolve();
    await settle();
    ed.destroy();
  } else {
    ed.destroy();
    card.resolve();
  }
  await settle();
  // 칩 변환과 무관한 빈 거래는 있을 수 있다 — 문서를 바꾸는 거래만 없어야 한다.
  expect(dispatch.mock.calls.filter(([tr]) => tr.docChanged)).toEqual([]);
});

test('링크가 걸린 칩 노드를 거래로 넣어도 링크는 빠진다', () => {
  const ed = make('<p>글</p>');
  const { schema } = ed.state;
  const chip = schema.nodes.mailAppLink.create({ href: URL1, kind: 'ISSUE' }, null, [schema.marks.link.create({ href: URL2 })]);
  ed.view.dispatch(ed.state.tr.insert(1, chip));
  expect(ed.getHTML()).toBe(`<p>${CHIP1}글</p>`);
});

test('임시저장 HTML 을 다시 열면 칩 노드다', () => {
  const html = `<p>확인 ${CHIP1} 부탁</p>`;
  const ed = make(html);
  expect(chips(ed)).toBe(1);
  expect(ed.getHTML()).toBe(html);
  expect(mailComposerHtml(ed)).toBe(html);
});

test('앱 호스트를 아직 모르는 주소도 표식이 있으면 칩으로 읽고 종류 표식을 그대로 낸다', () => {
  // 공개 호스트 설정이 오기 전에 연 임시저장 — 표식을 잃으면 서버가 받는 사람용으로 바꾸지 못한다.
  const html = '<p><a href="https://public.example.org/s/sl_abc" data-app-link="SHARE">https://public.example.org/s/sl_abc</a></p>';
  const ed = make(html);
  expect(chips(ed)).toBe(1);
  expect(mailComposerHtml(ed)).toBe(html);
});

test('표식 링크의 글자에 제목이 있으면 주소로 덮는다', () => {
  const ed = make(`<p><a href="${URL1}" data-app-link="ISSUE">${TITLE}</a></p>`);
  expect(ed.getHTML()).toBe(`<p>${CHIP1}</p>`);
  expect(ed.getText()).toBe(URL1);
});

test.each(['javascript:alert(1)', 'data:text/html,x', 'mailto:a@example.com', '/projects/DEMO/issues/1', ''])(
  '표식이 있어도 http·https 주소가 아니면(%s) 칩이 아니다',
  (href) => {
    const ed = make(`<p><a href="${href}" data-app-link="ISSUE">글</a></p>`);
    expect(chips(ed)).toBe(0);
    expect(ed.getText()).toBe('글');
    expect(ed.getHTML()).not.toContain('javascript:');
  },
);

test('칩만 있는 본문은 빈 본문이 아니다', () => {
  expect(mailBodyInfo(make(`<p>${CHIP1}</p>`).state.doc).bodyEmpty).toBe(false);
});

test('칩 뒤에 친 글자는 링크가 아니다', async () => {
  const ed = make();
  ed.view.pasteText(URL1);
  await settle();
  type(ed, '확인');
  expect(ed.getHTML()).toBe(`<p>${CHIP1}확인</p>`);
});

test('굵은 글 안에 붙인 칩은 굵게를 이어받아 뒤 글자도 굵다', async () => {
  const ed = make('<p><strong>굵게</strong></p>');
  ed.commands.setTextSelection(ed.state.doc.content.size - 1);
  ed.view.pasteText(URL1);
  await settle();
  expect(chips(ed)).toBe(1);
  type(ed, '글');
  expect(ed.getHTML()).toBe(`<p><strong>굵게${CHIP1}글</strong></p>`);
});

test('메일 앱 호스트는 공개 호스트가 있으면 그것만, 없으면 지금 호스트다(채팅·노트 판정은 그대로)', () => {
  const here = window.location.hostname;
  expect(mailAppHosts()).toEqual([here]);
  setPublicAppHost('Works.Example.com');
  try {
    expect(mailAppHosts()).toEqual(['works.example.com']);
    expect(mailAppHosts()).toBe(mailAppHosts());
    expect(currentAppHosts()).toEqual([here, 'works.example.com']);
  } finally {
    setPublicAppHost(undefined);
  }
  expect(mailAppHosts()).toEqual([here]);
});

test('공개 웹 주소가 없다고 받으면 메일 앱 호스트가 비어 칩을 만들지 않는다(서버도 바꾸지 않는다)', async () => {
  setPublicAppHost(null);
  try {
    expect(mailAppHosts()).toEqual([]);
    expect(mailAppHosts()).toBe(mailAppHosts());
    const loadCard = vi.fn(async () => ({ title: TITLE }));
    const ed = make('', loadCard, mailAppHosts);
    ed.view.pasteText(URL1);
    await settle();
    expect(loadCard).not.toHaveBeenCalled();
    expect(chips(ed)).toBe(0);
  } finally {
    setPublicAppHost(undefined);
  }
});

test.each(['https://internal.example.net/wiki/open/3', 'https://public.example.org/projects/DEMO/issues/1'])(
  '호스트를 모르는 앱 링크(%s)는 글자에 제목이 있으면 칩으로 읽어 주소로 덮는다',
  (href) => {
    const ed = make(`<p><a href="${href}" data-app-link="ISSUE">${TITLE}</a></p>`);
    expect(chips(ed)).toBe(1);
    expect(ed.getHTML()).not.toContain(TITLE);
  },
);

test('앱 링크가 아닌 남의 표식 링크는 글자를 덮지 않고 일반 링크로 둔다', () => {
  const ed = make('<p><a href="https://other.example.org/a" data-app-link="ISSUE">원문 링크 글자</a></p>');
  expect(chips(ed)).toBe(0);
  expect(ed.getText()).toBe('원문 링크 글자');
  expect(ed.getHTML()).toContain('href="https://other.example.org/a"');
});

/** 「앞 [칩] 뒤」 본문에서 링크 걸기 뒤에도 칩에는 링크 mark 가 없고 앞뒤 글자에는 남는지 본다. */
function expectChipUnlinked(ed: Editor) {
  const html = ed.getHTML();
  expect(chips(ed)).toBe(1);
  expect(html).toContain(CHIP1);
  expect(html.match(/href="https:\/\/link\.example\.org"/g)).toHaveLength(2);
  ed.state.doc.descendants((node) => {
    if (node.type.name === 'mailAppLink') expect(node.marks).toEqual([]);
  });
}

test('칩이 든 선택에 링크 단추로 링크를 걸어도 칩에는 링크가 걸리지 않는다', () => {
  const ed = make(`<p>앞 ${CHIP1} 뒤</p>`);
  ed.commands.selectAll();
  expect(applyLink(ed, 'https://link.example.org')).toBe(true);
  expectChipUnlinked(ed);
});

test('칩이 든 선택 위에 URL 을 붙여넣어도 칩에는 링크가 걸리지 않는다', () => {
  const ed = make(`<p>앞 ${CHIP1} 뒤</p>`);
  ed.commands.setTextSelection({ from: 1, to: ed.state.doc.content.size - 1 });
  ed.view.pasteText('https://link.example.org');
  expectChipUnlinked(ed);
});

test('변환 직후 이어 친 글자는 실행 취소 한 번에 글자만 사라지고 칩은 남는다', async () => {
  const ed = make();
  ed.view.pasteText(URL1);
  await settle();
  type(ed, '확인');
  ed.commands.undo();
  expect(chips(ed)).toBe(1);
  expect(ed.getHTML()).toBe(`<p>${CHIP1}</p>`);
});
