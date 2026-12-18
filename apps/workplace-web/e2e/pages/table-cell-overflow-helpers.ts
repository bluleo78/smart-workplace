// 표 칸 넘침 측정 도구(WP-2997) — 폭·간격 상수와 줄 측정·판정을 함께 쓴다. 원본 스펙(table-cell-overflow.spec.ts)과 함께 쓴다.

import type { Locator } from '@playwright/test';

import { expect } from '../fixtures/auth.fixture';

/** 이 파일이 도는 폭 — 1024(xl 미만, auto 배치) · 1280(xl 시작, table-fixed) · 1440 · 1600(2xl, 생성일 칸까지). */
export const WIDTHS = [1024, 1280, 1440, 1600] as const;
/** 오른쪽 이웃 내용과 최소 간격(px). */
export const MIN_GAP = 4;

export const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** 한 칸의 측정값 — 좌표는 모두 뷰포트 기준 px. */
export interface CellMeasure {
  /** 열 머리 글자(sr-only 머리도 그대로). */
  name: string;
  /** 칸 글자(앞 40자) — 로그에서 어느 칸인지 알아보려는 용도. */
  text: string;
  cellLeft: number;
  cellRight: number;
  /** 보이는 내용 중 가장 왼쪽 — 보이는 내용이 없으면 null. */
  contentLeft: number | null;
  /** 보이는 내용 중 가장 오른쪽(조상 overflow 로 자른 값) — 없으면 null. */
  visRight: number | null;
  /** 말줄임 없이 잘린 내용이 있다. */
  hardCut: boolean;
  /** 말줄임 상자가 12px 미만이라 「…」도 안 보인다. */
  collapsed: boolean;
}

/**
 * 줄(tr) 하나의 보이는 칸(display:none 제외)마다 「사용자가 보는 내용」의 범위를 잰다. 브라우저 안에서 도는 순수 계산이다.
 * 내용 = 글자(Range 사각형) · svg 아이콘 · 배경/테두리가 있는 상자(배지·알약). 칸 머리 이름은 같은 표 thead 의 같은 순서 칸에서 가져온다.
 */
export async function measureRow(row: Locator): Promise<CellMeasure[]> {
  return row.evaluate((el) => {
    const tr = el.closest('tr') as HTMLTableRowElement;
    const table = tr.closest('table') as HTMLTableElement;
    const shown = (e: Element) => e.getClientRects().length > 0;
    const heads = Array.from(table.tHead!.rows[0].cells)
      .filter(shown)
      .map((h) => (h.textContent ?? '').trim());
    const cells = Array.from(tr.cells).filter(shown);
    // 색의 알파 — 0 이면 투명(배경·테두리로 치지 않는다).
    const alpha = (c: string) => {
      if (c === 'transparent') return 0;
      const slash = /\/\s*([\d.]+)(%?)/.exec(c);
      if (slash) return parseFloat(slash[1]) / (slash[2] ? 100 : 1);
      const rgba = /rgba\([^)]*,\s*([\d.]+)\)$/.exec(c);
      return rgba ? parseFloat(rgba[1]) : 1;
    };

    return cells.map((cell, i) => {
      type Item = { left: number; right: number; start: Element; text: boolean };
      const items: Item[] = [];
      // 글자 — 칸 안 모든 글자 노드의 Range 사각형(말줄임·잘림과 무관하게 전체 폭).
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? '').trim()) continue;
        const parent = n.parentElement!;
        if (!shown(parent)) continue;
        const pb = parent.getBoundingClientRect();
        // sr-only(1px 상자) 글자는 눈에 안 보인다.
        if (pb.width <= 1 && pb.height <= 1) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const b = range.getBoundingClientRect();
        if (b.width === 0 && b.height === 0) continue;
        items.push({ left: b.left, right: b.right, start: parent, text: true });
      }
      // 아이콘·배지 상자.
      for (const e of Array.from(cell.querySelectorAll('*'))) {
        const b = e.getBoundingClientRect();
        if (!b.width || !b.height || (b.width <= 1 && b.height <= 1)) continue;
        const s = getComputedStyle(e);
        const boxed = alpha(s.backgroundColor) > 0 || (parseFloat(s.borderLeftWidth) > 0 && s.borderLeftStyle !== 'none' && alpha(s.borderLeftColor) > 0);
        if (e.tagName.toLowerCase() === 'svg' || boxed) items.push({ left: b.left, right: b.right, start: e.parentElement!, text: false });
      }

      let hardCut = false;
      let collapsed = false;
      let contentLeft: number | null = null;
      let visRight: number | null = null;
      for (const it of items) {
        // 안쪽 상자부터 칸까지 올라가며 overflow 로 자른다. 한 번 잘린 오른쪽 끝(vr)과 다음 상자를 견줘, 안쪽 말줄임이 이미 자른 글을 바깥 상자가 또 자른 것으로 세지 않는다.
        let vr = it.right;
        // 글과 지금 상자(a) 사이에 inline 아닌 상자(inline-flex·inline-block·block 등)가 끼었는지 — 끼면 그 상자는 a 의 줄 안에서 한 덩어리라
        // a 의 말줄임이 그 안의 글에 그려지지 않고 뚝 잘린다(무소식 「⚠ 시각」 inline-flex 를 바깥 truncate 가 자르던 경우).
        let boxBetween = false;
        for (let a: Element | null = it.start; a; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX !== 'visible') {
            const ab = a.getBoundingClientRect();
            const clipRight = ab.right - parseFloat(s.borderRightWidth);
            const clipLeft = ab.left + parseFloat(s.borderLeftWidth);
            if (vr > clipRight + 0.5) {
              // 말줄임은 글이 블록 수준 상자 안에 직접(inline 상자만 거쳐) 있을 때만 그려진다(flex·grid 컨테이너는 못 그린다).
              const ellipsisDraws = s.textOverflow === 'ellipsis' && it.text && !boxBetween && !/flex|grid/.test(s.display);
              // 말줄임으로 잘린 것은 정상이되, 말줄임 상자가 12px 미만이면 「…」도 안 보여 글이 사라진 것이다.
              if (ellipsisDraws) {
                if (clipRight - clipLeft < 12) collapsed = true;
              } else hardCut = true;
              vr = clipRight;
            }
          }
          if (a === cell) break;
          if (!/^(inline|contents)$/.test(s.display)) boxBetween = true;
        }
        // 잘려서 한 점도 안 보이는 내용은 위치에 넣지 않는다.
        if (vr <= it.left + 0.5) continue;
        contentLeft = contentLeft === null ? it.left : Math.min(contentLeft, it.left);
        visRight = visRight === null ? vr : Math.max(visRight, vr);
      }
      const cb = cell.getBoundingClientRect();
      return {
        name: heads[i] ?? `col${i}`,
        text: (cell.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
        cellLeft: cb.left,
        cellRight: cb.right,
        contentLeft,
        visRight,
        hardCut,
        collapsed,
      };
    });
  });
}

/**
 * 줄을 재 소프트 단언한다(한 줄이 깨져도 나머지 줄·쌍을 끝까지 보고하려고 expect.soft).
 * @param checkNames 오른쪽 이웃과의 간격을 볼 칸 머리 목록 — 나머지 칸은 이웃 판정에서 뺀다(잘림·넘침은 모든 칸).
 */
export async function auditRow(label: string, row: Locator, checkNames: string[]): Promise<void> {
  const cells = await measureRow(row);
  cells.forEach((c, i) => {
    const spill = c.visRight === null ? 0 : c.visRight - c.cellRight;
    const where = `${label} · 「${c.name}」(${c.text})`;
    // 말줄임 없이 뚝 끊기면 안 된다.
    expect.soft(c.hardCut, `${where} 말줄임 없이 잘렸다`).toBe(false);
    expect.soft(c.collapsed, `${where} 말줄임 상자가 너무 좁아 글이 통째로 사라졌다`).toBe(false);
    // 내용이 자기 칸 밖으로 넘치면 안 된다.
    expect.soft(spill, `${where} 내용이 칸 오른쪽 끝을 ${spill.toFixed(1)}px 넘쳤다`).toBeLessThanOrEqual(0.5);
    const next = cells[i + 1];
    if (!checkNames.includes(c.name) || c.visRight === null) return;
    // 이웃에 보이는 내용이 없으면 이웃 칸의 왼쪽 안쪽 여백(8px)에서 시작한다고 본다.
    const nextLeft = next ? (next.contentLeft ?? next.cellLeft + 8) : null;
    const gap = nextLeft === null ? null : Math.round((nextLeft - c.visRight) * 10) / 10;
    if (gap !== null) expect.soft(gap, `${label} · 「${c.name}」(${c.text}) → 「${next!.name}」(${next!.text}) 간격 ${gap}px`).toBeGreaterThanOrEqual(MIN_GAP);
  });
}
