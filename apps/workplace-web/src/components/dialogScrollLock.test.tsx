/**
 * WP-2531: 대화상자(Dialog·AlertDialog·Sheet)를 열 때 Radix 의 스크롤바 보정 <style>(body 스크롤 잠금)을
 * 문서가 실제로 스크롤될 때만 넣는지 검증한다(patches/@radix-ui__react-dialog).
 * 그 <style> 삽입이 문서 전체 스타일 재계산을 강제해 앱 틀(문서가 스크롤되지 않음)의 「+ 새 이슈」 창 열기를 느리게 했다.
 * 문서가 스크롤되는 화면(공유 링크·로그인 등)은 뒤 페이지가 스크롤되지 않게 원래대로 잠가야 한다.
 * 모달 동작(body pointer-events 차단)은 어느 쪽이든 그대로여야 한다.
 */
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

const cases: Array<[string, () => React.ReactElement]> = [
  [
    "Dialog",
    () => (
      <Dialog open>
        <DialogContent>
          <DialogTitle>제목</DialogTitle>
          <DialogDescription>설명</DialogDescription>
        </DialogContent>
      </Dialog>
    ),
  ],
  [
    "AlertDialog",
    () => (
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>제목</AlertDialogTitle>
          <AlertDialogDescription>설명</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>
    ),
  ],
  [
    "Sheet",
    () => (
      <Sheet open>
        <SheetContent>
          <SheetTitle>제목</SheetTitle>
          <SheetDescription>설명</SheetDescription>
        </SheetContent>
      </Sheet>
    ),
  ],
];

/** 열린 대화상자가 넣은 스크롤 잠금 <style> 이 있는가. */
function hasScrollLockStyle() {
  const styles = Array.from(document.head.querySelectorAll("style")).map((s) => s.textContent ?? "");
  return styles.some((t) => t.includes("data-scroll-locked") || t.includes("--removed-body-scroll-bar-size"));
}

describe("대화상자 스크롤 잠금 스타일", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.removeAttribute("style");
  });

  it.each(cases)("문서가 스크롤되지 않으면 %s 를 열어도 스크롤바 보정 style·속성을 넣지 않고 모달은 유지한다", (_name, ui) => {
    // jsdom 은 레이아웃이 없어 scrollHeight·clientHeight 가 모두 0 — 앱 틀처럼 문서가 스크롤되지 않는 상태다.
    render(ui());

    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    expect(hasScrollLockStyle()).toBe(false);
    // 여전히 모달: 바깥 클릭 차단
    expect(document.body.style.pointerEvents).toBe("none");
  });

  it.each(cases)("문서가 스크롤되면 %s 를 열 때 원래대로 body 스크롤을 잠근다", (_name, ui) => {
    // 공유 링크·로그인처럼 내용이 창보다 길어 문서가 스크롤되는 화면.
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
    // 단언이 실패해도 RTL 자동 정리(afterEach)가 대화상자를 내려 잠금 <style> 이 다음 경우로 새지 않는다.
    render(ui());

    expect(document.body.hasAttribute("data-scroll-locked")).toBe(true);
    expect(hasScrollLockStyle()).toBe(true);
    expect(document.body.style.pointerEvents).toBe("none");
  });

  it("내용이 넘쳐도 body 가 overflow hidden 이면(문서가 스크롤되지 않음) 스크롤 잠금 style 을 넣지 않는다", () => {
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
    document.body.style.overflowY = "hidden";
    render(cases[0][1]());

    expect(hasScrollLockStyle()).toBe(false);
  });

  it("다른 대화상자가 이미 잠근 뒤 연 대화상자는 먼저 연 창이 닫혀도 잠금을 이어 쥔다", () => {
    // 겹쳐 열기: 스크롤되는 문서에서 A 가 body 를 잠그면(실제 브라우저에서는 잠금 style 로 body overflow hidden)
    // B 를 열 때 문서가 「스크롤 안 됨」으로 보인다 — 그래도 B 는 잠금에 참여해야 A 가 먼저 닫혀도 뒤 페이지가 잠긴 채다.
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
    const first = render(cases[0][1]());
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(true);
    document.body.style.overflowY = "hidden";

    render(cases[1][1]());
    first.unmount();

    expect(document.body.hasAttribute("data-scroll-locked")).toBe(true);
    expect(hasScrollLockStyle()).toBe(true);
  });

  it("가로로만 스크롤되는 문서도 원래대로 잠근다", () => {
    vi.spyOn(document.documentElement, "scrollWidth", "get").mockReturnValue(2000);
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(800);
    render(cases[0][1]());

    expect(hasScrollLockStyle()).toBe(true);
  });
});
