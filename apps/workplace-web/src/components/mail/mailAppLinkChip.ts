// 메일 작성창 앱 링크 칩 노드(WP-3173) — 붙여 넣은 우리 앱 주소를 「아이콘·제목·자물쇠」 칩으로 보인다.
//
// 저장 형태는 `<a href="주소" data-app-link="종류">주소</a>` — 제목은 쓰는 사람 권한으로 받은 것이라 노드 속성·HTML·text 어디에도 넣지 않고
// 노드뷰(MailAppLinkChipView)가 화면에만 그린다. 보낼 때 서버(MailAppLinkRenderer)가 이 표식을 보고 받는 사람용으로 바꾼다.
//
// 변환: 붙여넣기로 들어온 주소 글자를 대기 목록에 두고, 카드를 받으면 별도 실행 취소 단계로 노드로 바꾼다. 못 받으면 주소 글자 그대로다.
// 실행 취소로 돌아온 주소는 붙여넣기 거래가 아니어서 다시 대기에 들지 않는다.
import { type Editor, getChangedRanges, Node } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import type { Node as PMNode, NodeType } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { AddMarkStep, ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { ReactNodeViewRenderer } from '@tiptap/react';

import { waitCompositionIdle } from '@/components/mentions/waitCompositionIdle';
import { collectAppLinkRanges } from '@/components/wiki/wikiAppLinkChips';
import { type AppHosts, type AppLink, parseAppLink } from '@/lib/appLinks';

import { MailAppLinkChipView } from './MailAppLinkChipView';

/** 칩 노드 이름 — 본문이 비었는지 가를 때(mailBodyInfo)도 쓴다. */
export const MAIL_APP_LINK_NODE = 'mailAppLink';

/** 붙여넣기 한 번에 칩으로 바꾸는 최대 주소 수 — 주소가 아주 많은 글이 요청을 쏟아내지 않게. 넘는 주소는 글자로 남는다. */
const MAX_CHIPS_PER_PASTE = 50;

export interface MailAppLinkChipOptions {
  /** 보는 사람 권한으로 카드를 받는다 — 성공해야 칩이 된다(볼 수 없거나 실패면 거절). */
  loadCard: (link: AppLink) => Promise<unknown>;
  /** 지금 우리 앱 호스트들. */
  appHosts: () => AppHosts;
}

/** 문서 안 범위. */
interface Range {
  from: number;
  to: number;
}

/** 카드를 기다리는 주소 글자 한 자리. */
interface PendingLink extends Range {
  id: number;
  href: string;
  link: AppLink;
}

interface PendingState {
  /** 마지막 붙여넣기가 바꾼 범위 — 덧붙은 거래(주소 자동 링크) 뒤 다시 모을 때 쓴다. */
  pasted: Range[];
  items: PendingLink[];
}

/** 대기에서 뺄 id — 칩으로 바꾼 거래나 포기한 거래에 싣는다. */
type DropMeta = { drop: number };

const pendingKey = new PluginKey<PendingState>('mailAppLinkPending');

/** 사용자의 붙여넣기 거래인가. */
function isPaste(tr: Transaction): boolean {
  return tr.getMeta('paste') === true || tr.getMeta('uiEvent') === 'paste';
}

/** 범위를 거래만큼 옮긴다 — 양 끝에 새로 친 글자는 범위 밖으로 둔다. 통째로 지워졌으면 빈 범위가 된다. */
function mapInward<T extends Range>(range: T, tr: Transaction): T {
  return { ...range, from: tr.mapping.map(range.from, 1), to: tr.mapping.map(range.to, -1) };
}

/** 범위의 글자 — 줄이 나뉘었으면 줄바꿈이 끼어 원래 주소와 달라진다. */
function textIn(doc: PMNode, { from, to }: Range): string {
  return doc.textBetween(from, to, '\n', '\n');
}

/** 붙여 넣은 범위 안에 온전히 든 앱 링크 주소들. */
function collectPasted(doc: PMNode, pasted: Range[], hosts: AppHosts, nextId: () => number): PendingLink[] {
  const out: PendingLink[] = [];
  for (const { from, to, link } of collectAppLinkRanges(doc, hosts)) {
    if (!pasted.some((p) => p.from <= from && to <= p.to)) continue;
    const href = textIn(doc, { from, to });
    // 스킴을 생략한 글자 등 글자만으로 앱 주소가 아닌 것은 그대로 둔다 — 저장하는 주소와 보이는 글자가 늘 같게.
    if (!parseAppLink(href, hosts)) continue;
    out.push({ id: nextId(), from, to, href, link });
    if (out.length === MAX_CHIPS_PER_PASTE) break;
  }
  return out;
}

/** 대기 중인 주소를 칩으로 바꾼다(loaded=false 거나 그사이 글이 달라졌으면 대기에서만 뺀다). */
function settle(view: EditorView, id: number, loaded: boolean, type: NodeType, hosts: AppHosts): void {
  const { state } = view;
  const item = pendingKey.getState(state)?.items.find((i) => i.id === id);
  if (!item) return;
  const { from, to, href, link } = item;
  const tr = state.tr.setMeta(pendingKey, { drop: id } satisfies DropMeta);
  // 그 자리가 지금도 같은 주소 하나인지 다시 본다 — 이어 쓴 글자로 더 긴 주소가 됐거나, 고치거나 지운 자리를 바꾸지 않게.
  const intact =
    loaded && from < to && textIn(state.doc, item) === href && collectAppLinkRanges(state.doc, hosts).some((r) => r.from === from && r.to === to);
  if (intact) {
    const linkMark = state.schema.marks.link;
    // 굵게·글자 크기 등은 이어받고 링크 mark 만 뺀다 — 칩 뒤에 친 글자가 같은 서식이되 링크는 아니게.
    const marks = (state.doc.nodeAt(from)?.marks ?? []).filter((m) => m.type !== linkMark);
    const { storedMarks } = state;
    const caretAtEnd = state.selection.empty && state.selection.from === to;
    // 카드가 캐시에 있어 바로 와도 붙여넣기와 따로 취소되게 새 단계로 끊는다.
    closeHistory(tr).setMeta('preventAutolink', true).replaceWith(from, to, type.create({ href, kind: link.kind }, null, marks));
    // 거래에 단계를 더하면 켜 둔 서식(굵게 등)이 지워진다 — 다른 곳에서 쓰던 사용자의 선택을 되돌려 둔다.
    if (storedMarks) tr.setStoredMarks(storedMarks);
    if (caretAtEnd && linkMark) tr.removeStoredMark(linkMark);
  }
  view.dispatch(tr);
  // 변환 뒤에도 실행 취소 단계를 닫는다 — 바로 이어 친 글자가 변환과 묶여 함께 되돌아가지 않게.
  if (intact) view.dispatch(closeHistory(view.state.tr));
}

/** 이 거래로 칩에 링크 mark 가 생길 수 있는가 — 링크 mark 를 더하거나 칩 노드를 넣는 단계가 있을 때만. 타자마다 문서를 순회하지 않게. */
function mayLinkChip(tr: Transaction, type: NodeType): boolean {
  return tr.steps.some((step) => {
    if (step instanceof AddMarkStep) return step.mark.type === type.schema.marks.link;
    if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) return false;
    let hasChip = false;
    step.slice.content.descendants((node) => {
      if (node.type === type) hasChip = true;
    });
    return hasChip;
  });
}

/**
 * 칩에 걸린 링크 mark 를 뺀다 — 칩이 든 선택에 링크를 걸면(링크 단추·선택 위 URL 붙여넣기) <a> 안에 <a> 가 된다.
 * 앞뒤 글자의 링크는 그대로 둔다. 덧붙은 거래라 링크 걸기와 한 번에 실행 취소된다.
 */
function unlinkChips(state: EditorState, type: NodeType): Transaction | null {
  const linkType = state.schema.marks.link;
  if (!linkType) return null;
  let tr: Transaction | null = null;
  state.doc.descendants((node, pos) => {
    if (node.type === type && linkType.isInSet(node.marks)) tr = (tr ?? state.tr).removeMark(pos, pos + node.nodeSize, linkType);
  });
  return tr;
}

/** 붙여넣기 → 카드 → 칩 변환 플러그인. */
function pasteChipPlugin(editor: Editor, type: NodeType, { loadCard, appHosts }: MailAppLinkChipOptions): Plugin<PendingState> {
  let lastId = 0;
  const nextId = () => ++lastId;
  // 뷰가 아니라 플러그인에 둔다 — 다른 플러그인이 등록되면 플러그인 뷰만 새로 만들어져, 받던 카드를 잃거나 두 번 받게 된다.
  const requested = new Set<number>();
  /** 조회가 끝난 자리를 처리한다. 한글 조합 중이면 끝날 때까지 미룬다 — 조합 중인 글자 옆 문서를 바꾸면 조합이 깨진다. */
  const settleWhenIdle = (id: number, ok: boolean) => {
    waitCompositionIdle(editor).promise.then(
      () => {
        // 이미 파괴된 에디터에서는 대기가 바로 끝나므로 다시 본다.
        if (!editor.isDestroyed) settle(editor.view, id, ok, type, appHosts());
      },
      // 조합 중에 에디터가 파괴됐다 — 바꿀 문서가 없다.
      () => {},
    );
  };

  /** 새로 대기에 든 자리의 카드를 받는다. */
  const request = (view: EditorView) => {
    for (const { id, link } of pendingKey.getState(view.state)?.items ?? []) {
      if (requested.has(id)) continue;
      requested.add(id);
      loadCard(link).then(
        () => settleWhenIdle(id, true),
        () => settleWhenIdle(id, false),
      );
    }
  };

  return new Plugin<PendingState>({
    key: pendingKey,
    appendTransaction: (trs, _old, state) => (trs.some((tr) => mayLinkChip(tr, type)) ? unlinkChips(state, type) : null),
    state: {
      init: () => ({ pasted: [], items: [] }),
      apply(tr, prev, _old, next) {
        const drop = (tr.getMeta(pendingKey) as DropMeta | undefined)?.drop;
        if (!tr.docChanged && drop == null) return prev;
        const items = prev.items.filter((i) => i.id !== drop).map((i) => mapInward(i, tr));
        // 덧붙은 거래(붙여 넣은 주소의 자동 링크)는 원래 거래를 따른다 — 링크가 걸린 뒤의 범위로 다시 모은다.
        const root = tr.getMeta('appendedTransaction') as Transaction | undefined;
        if (!isPaste(root ?? tr)) return { pasted: [], items };
        const pasted = root ? prev.pasted.map((r) => mapInward(r, tr)) : getChangedRanges(tr).map((c) => c.newRange);
        // 아직 조회를 시작하지 않은 자리는 이번 붙여넣기에서 방금 모은 것이라 새로 모은 것으로 바꾼다.
        const earlier = items.filter((i) => requested.has(i.id));
        return { pasted, items: [...earlier, ...collectPasted(next.doc, pasted, appHosts(), nextId)] };
      },
    },
    view: () => ({ update: request }),
  });
}

/** 표식 링크를 칩으로 받을 수 있는 주소인가 — 호스트는 보지 않으므로 실행형 스킴(javascript: 등)과 상대 경로는 여기서 막는다. */
function isWebAddress(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

/** 경로가 앱 링크 모양인가 — 호스트는 보지 않는다(설정이 오기 전·내부 주소로 적은 링크도 가려야 한다). */
function hasAppLinkPath(href: string): boolean {
  return URL.canParse(href) && parseAppLink(href, [new URL(href).hostname]) !== null;
}

/**
 * 앱 링크 칩 노드 — 속성은 주소(href)와 종류(kind)뿐이다.
 * 저장된 표식(글자가 주소 그대로)은 앱 호스트를 따지지 않고 그대로 지킨다: 공개 호스트 설정이 오기 전에 연 본문에서 표식을 잃으면 서버가 받는 사람용으로 바꾸지 못한다.
 * 앱 주소인지는 화면(MailAppLinkChipView)이 메일 앱 호스트(mailAppHosts)로 판정해 제목을 보일지 정한다.
 */
export const MailAppLinkChip = Node.create<MailAppLinkChipOptions>({
  name: MAIL_APP_LINK_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { loadCard: () => Promise.reject(new Error('loadCard 가 없습니다')), appHosts: () => [] };
  },

  addAttributes() {
    return {
      // 앞뒤 공백은 뺀다 — 서버도 빼고 읽는다.
      href: { default: '', parseHTML: (el) => (el.getAttribute('href') ?? '').trim() },
      kind: { default: '', parseHTML: (el) => el.getAttribute('data-app-link') ?? '' },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'a[data-app-link]',
        // 링크 mark(기본 50)보다 먼저 읽는다.
        priority: 60,
        // 앱 링크 경로면 글자가 주소와 달라도 칩으로 받아 주소로 덮는다 — 일반 링크로 넘기면 표식만 빠져, 글자에 든 제목을 서버가 지우지 못한다.
        // 앱 링크가 아닌데 글자를 따로 적은 링크(남의 글에 붙어 온 표식)는 덮으면 원문 글자를 잃으므로 일반 링크로 둔다.
        // 글자가 주소 그대로면 호스트를 따지지 않는다 — 덮어도 잃는 글자가 없고, 저장한 칩의 표식을 지켜야 한다(아래 노드 설명).
        getAttrs: (el) => {
          const href = ((el as HTMLElement).getAttribute('href') ?? '').trim();
          if (!isWebAddress(href)) return false;
          return (el.textContent ?? '').trim() === href || hasAppLinkPath(href) ? null : false;
        },
      },
    ];
  },

  renderHTML({ node }) {
    const href = String(node.attrs.href ?? '');
    return ['a', { href, 'data-app-link': String(node.attrs.kind ?? '') }, href];
  },

  // 보내는 평문(bodyText)에는 주소만 싣는다.
  renderText({ node }) {
    return String(node.attrs.href ?? '');
  },

  addNodeView() {
    return ReactNodeViewRenderer(MailAppLinkChipView);
  },

  addProseMirrorPlugins() {
    return [pasteChipPlugin(this.editor, this.type, this.options)];
  },
});
