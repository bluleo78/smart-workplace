import { describe, expect, it } from "vitest";

import { actorNameMinWidthEm } from "./notifActorMinWidth";

// WP-2586: 알림 행 행위자 이름의 최소 폭 — 짧은 이름엔 빈칸이 없고 긴 이름은 3em 로 자른다.
describe("actorNameMinWidthEm", () => {
  it("빈 이름은 0", () => expect(actorNameMinWidthEm("")).toBe(0));
  it("한글은 글자당 1em", () => {
    expect(actorNameMinWidthEm("양")).toBe(1);
    expect(actorNameMinWidthEm("양동")).toBe(2);
  });
  it("라틴은 글자당 0.6em", () => expect(actorNameMinWidthEm("Kim")).toBeCloseTo(1.8));
  it("긴 이름은 3em 로 자른다", () => {
    expect(actorNameMinWidthEm("양동희님안녕하세요")).toBe(3);
    expect(actorNameMinWidthEm("Christopher Robin")).toBe(3);
  });
});
