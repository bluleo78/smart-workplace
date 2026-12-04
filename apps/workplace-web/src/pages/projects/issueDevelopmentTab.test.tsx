// 이슈 상세 활동 섹션 「개발」 탭 테스트(WP-2341) — 한 파일에 모은다(apps/workplace-web/CLAUDE.md 「파일을 잘게 나누지 않는다」).
// 1) 활동 탭 묶음(IssueBodyTabs): 개발 정보 응답(connected·세 목록) → 탭 이름·가시성·내용·정렬. 개발 정보는 탭 묶음이 직접 조회하고, 이력 MR 줄(WP-2340)도 같은 묶음 안에 있다.
// 2) 목록 컴포넌트(IssueDevelopmentTab): 응답 → 문구·링크·순서·빈 값 처리. 둘 다 브라우저 없이 문구·순서로 판정되므로 vitest 로 본다.
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, test } from "vitest";

import { developmentKey } from "@/hooks/queries/useIssueDevelopment";
import { renderScreen } from "@/test/renderScreen";
import type { IssueHistoryEntry } from "@/types/issue";
import type { IssueDevelopment } from "@/types/issueDevelopment";

import {
  createHistoryEntry,
  createIssueDetail,
} from "../../../e2e/factories/issue.factory";
import {
  createDevBranch,
  createDevCommit,
  createDevMergeRequest,
  createIssueDevelopment,
} from "../../../e2e/factories/issueDevelopment.factory";
import { createMember } from "../../../e2e/factories/project.factory";
import { IssueBodyTabs } from "./components/IssueBodyTabs";
import { IssueDevelopmentTab } from "./components/IssueDevelopmentTab";

const KEY = "WP";
const OWNER = createMember({
  userId: 1,
  username: "testuser",
  name: "테스트 사용자",
  role: "OWNER",
});
const NO_RUN = {
  runId: null,
  status: null,
  revision: 0,
  workflowId: null,
  versionNo: null,
  currentNode: null,
  outcomes: [],
  path: [],
  remainingNodeKeys: [],
  context: {},
};

/** 개발 정보 응답 — 기본은 연결됨 + 빈 목록. */
const dev = createIssueDevelopment;
const mr = (iid: number, updatedAt: string) =>
  createDevMergeRequest({
    iid,
    title: `MR 제목 ${iid}`,
    sourceBranch: "feat/x",
    pipelineStatus: null,
    url: null,
    author: null,
    updatedAt,
  });
const branch = (name: string, committedAt: string) =>
  createDevBranch({ name, url: null, committedAt });
const commit = (sha: string, committedAt: string) =>
  createDevCommit({
    sha,
    title: `커밋 ${sha}`,
    author: null,
    url: null,
    committedAt,
  });

/** 7건(MR1·브랜치2·커밋4) — 시각이 달라 정렬 순서를 볼 수 있다. */
const SEVEN = dev({
  mergeRequests: [mr(128, "2026-12-04T00:00:00Z")],
  branches: [
    branch("feat/old", "2026-12-01T00:00:00Z"),
    branch("feat/new", "2026-12-03T00:00:00Z"),
  ],
  commits: [
    commit("aaaaaaa1", "2026-12-01T00:00:00Z"),
    commit("bbbbbbb2", "2026-12-02T00:00:00Z"),
    commit("ccccccc3", "2026-12-03T00:00:00Z"),
    commit("ddddddd4", "2026-12-04T00:00:00Z"),
  ],
});

/** 활동 섹션을 띄운다 — respond 가 개발 정보 요청에 대한 응답이다(함수라 테스트 중에 바꿀 수 있다). */
function open(
  respond: () => Response | Promise<Response>,
  history: IssueHistoryEntry[] = [],
) {
  const detail = createIssueDetail({ history });
  return renderScreen(
    <IssueBodyTabs
      projectKey={KEY}
      issueNumber={1}
      issueId={detail.summary.id}
      comments={detail.comments}
      history={detail.history}
      canReact
    />,
    {
      path: `/projects/${KEY}/issues/1`,
      handlers: [
        http.get(`/api/v1/projects/${KEY}/issues/1/development`, () =>
          respond(),
        ),
        http.get(`/api/v1/projects/${KEY}/members`, () =>
          HttpResponse.json([OWNER]),
        ),
        http.get(`/api/v1/issues/${detail.summary.id}/workflow`, () =>
          HttpResponse.json(NO_RUN),
        ),
      ],
    },
  );
}

describe("이슈 활동 「개발」 탭", () => {
  test("연결되고 항목이 있으면 건수가 붙은 탭이 보이고, 누르면 MR·브랜치·커밋 행이 보인다", async () => {
    const { user } = open(() => HttpResponse.json(SEVEN));
    await user.click(await screen.findByRole("tab", { name: "개발 7" }));
    expect(
      within(await screen.findByTestId("issue-development-mrs")).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(1);
    expect(
      within(screen.getByTestId("issue-development-branches")).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(2);
    expect(
      within(screen.getByTestId("issue-development-commits")).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(4);
  });

  test("연결됐지만 목록이 모두 비면 탭 이름에 숫자가 없고 안에 빈 상태 문구가 보인다", async () => {
    const { user } = open(() => HttpResponse.json(dev()));
    await user.click(await screen.findByRole("tab", { name: "개발" }));
    expect(
      await screen.findByTestId("issue-development-empty"),
    ).toHaveTextContent("연결된 브랜치·커밋·MR 없음");
  });

  test("연결되지 않은 프로젝트에는 「개발」 탭이 없다", async () => {
    const { queryClient } = open(() =>
      HttpResponse.json(dev({ connected: false, enabled: false })),
    );
    await screen.findByRole("tab", { name: "코멘트" });
    // 개발 조회가 끝난 뒤(고정 대기 없이 쿼리 상태로 판정)에도 탭이 없어야 한다.
    await waitFor(() =>
      expect(queryClient.getQueryState(developmentKey(KEY, 1))?.status).toBe(
        "success",
      ),
    );
    expect(
      screen.queryByRole("tab", { name: /^개발/ }),
    ).not.toBeInTheDocument();
  });

  test("조회가 500 으로 실패하면 「개발」 탭만 없고 코멘트·이력 탭은 그대로다", async () => {
    const { queryClient } = open(() =>
      HttpResponse.json({ message: "boom" }, { status: 500 }),
    );
    expect(
      await screen.findByRole("tab", { name: "코멘트" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "이력" })).toBeInTheDocument();
    // 개발 조회가 오류로 끝난 뒤(고정 대기 없이 쿼리 상태로 판정)에도 탭이 없어야 한다.
    await waitFor(() =>
      expect(queryClient.getQueryState(developmentKey(KEY, 1))?.status).toBe(
        "error",
      ),
    );
    expect(
      screen.queryByRole("tab", { name: /^개발/ }),
    ).not.toBeInTheDocument();
  });

  test("개발 탭을 보던 중 연결이 끊긴 응답으로 바뀌면 코멘트 탭 내용으로 돌아간다", async () => {
    let body: IssueDevelopment = SEVEN;
    const { user, queryClient } = open(() => HttpResponse.json(body));
    await user.click(await screen.findByRole("tab", { name: "개발 7" }));
    await screen.findByTestId("issue-development-mrs");
    body = dev({ connected: false, enabled: false });
    await queryClient.invalidateQueries({ queryKey: developmentKey(KEY, 1) });
    await waitFor(() =>
      expect(
        screen.queryByRole("tab", { name: /^개발/ }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("tab", { name: "코멘트" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByTestId("issue-development-mrs"),
    ).not.toBeInTheDocument();
  });

  test("「최신순」을 누르면 개발 탭 목록 순서가 뒤집힌다", async () => {
    const { user } = open(() => HttpResponse.json(SEVEN));
    await user.click(await screen.findByRole("tab", { name: "개발 7" }));
    const branches = await screen.findByTestId("issue-development-branches");
    expect(within(branches).getAllByRole("listitem")[0]).toHaveTextContent(
      "feat/old",
    );
    await user.click(screen.getByTestId("activity-order-newest"));
    expect(
      within(screen.getByTestId("issue-development-branches")).getAllByRole(
        "listitem",
      )[0],
    ).toHaveTextContent("feat/new");
    expect(
      within(screen.getByTestId("issue-development-commits")).getAllByRole(
        "listitem",
      )[0],
    ).toHaveTextContent("ddddddd");
  });

  // WP-2340 이 넣은 이력 MR 줄 표시를 이 탭 묶음에서 확인한다(새로 만든 것이 아니다).
  test("이력 탭에 MR 열림·머지됨 이력이 시간순 줄로 보인다", async () => {
    const { user } = open(
      () => HttpResponse.json(dev({ connected: false })),
      [
        createHistoryEntry({
          id: 1,
          eventType: "MR_OPENED",
          fromValue: null,
          toValue: '{"iid":128}',
          createdAt: "2026-12-04T00:00:00Z",
        }),
        createHistoryEntry({
          id: 2,
          eventType: "MR_MERGED",
          fromValue: null,
          toValue: '{"iid":128}',
          createdAt: "2026-12-04T01:00:00Z",
        }),
      ],
    );
    await user.click(await screen.findByRole("tab", { name: "이력" }));
    const items = within(
      await screen.findByRole("list", { name: "활동 타임라인" }),
    ).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("MR !128 열림");
    expect(items[1]).toHaveTextContent("MR !128 머지됨");
  });
});

// 목록 컴포넌트 단독 테스트 — 위 탭 묶음 테스트와 같은 factory 를 쓰되, 이 블록은 factory 기본값을 그대로 쓰므로 빌더 이름을 달리한다.
const mrOf = createDevMergeRequest;
const branchOf = createDevBranch;
const commitOf = createDevCommit;

// 목록 컴포넌트만 띄운다 — 응답(IssueDevelopment) → 문구·링크·순서 판정.
const show = (d: IssueDevelopment, order: "oldest" | "newest" = "oldest") =>
  renderScreen(<IssueDevelopmentTab data={d} order={order} />, {
    path: "/projects/WP/issues/1",
  });

describe("IssueDevelopmentTab 목록", () => {
  test("세 목록이 비면 빈 상태 문구 한 줄만 보이고 목록이 없다", () => {
    show(dev());
    expect(screen.getByTestId("issue-development-empty")).toHaveTextContent(
      "연결된 브랜치·커밋·MR 없음",
    );
    expect(screen.queryByRole("list")).toBeNull();
    // 토스트 영역 region 은 있으므로 섹션 이름으로만 확인한다.
    for (const name of ["머지 리퀘스트", "브랜치", "커밋"])
      expect(screen.queryByRole("region", { name })).toBeNull();
  });

  test("MR 줄에 상태·번호·제목·브랜치 방향·파이프라인·시각이 보이고 링크는 새 창 + noopener 다", () => {
    show(dev({ mergeRequests: [mrOf()] }));
    const list = screen.getByRole("list", { name: "머지 리퀘스트" });
    const link = within(list).getByRole("link", { name: /WP-12 로그인 개선/ });
    expect(link).toHaveAttribute(
      "href",
      "https://gitlab.example.com/g/p/-/merge_requests/128",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link).toHaveTextContent("열림");
    expect(link).toHaveTextContent("!128");
    expect(link).toHaveTextContent("main ← feat/wp-12-x");
    expect(link).toHaveTextContent("통과");
    expect(link).toHaveTextContent("2026-12-04 09:22");
    expect(
      screen.getByRole("region", { name: "머지 리퀘스트" }),
    ).toHaveTextContent("머지 리퀘스트 1");
  });

  test.each([["javascript:alert(1)"], [null]])(
    "주소가 %s 이면 링크 없이 글자만 보인다",
    (url) => {
      show(
        dev({
          mergeRequests: [mrOf({ url })],
          branches: [branchOf({ url })],
          commits: [commitOf({ url })],
        }),
      );
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.getByText("WP-12 로그인 개선")).toBeInTheDocument();
      expect(screen.getByText("WP-12 로그인 오류 수정")).toBeInTheDocument();
    },
  );

  test("커밋 줄에 짧은 해시 7자·제목·작성자가 보이고 작성자가 null 이면 생략한다", () => {
    show(
      dev({
        commits: [
          commitOf(),
          commitOf({ sha: "1111111999", title: "작성자 없음", author: null }),
        ],
      }),
    );
    const items = within(
      screen.getByRole("list", { name: "커밋" }),
    ).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("abcdef1");
    expect(items[0]).not.toHaveTextContent("abcdef12");
    expect(items[0]).toHaveTextContent("WP-12 로그인 오류 수정");
    expect(items[0]).toHaveTextContent("박개발");
    expect(items[1]).toHaveTextContent("1111111");
    expect(items[1]).not.toHaveTextContent("박개발");
  });

  test.each([
    ["oldest", ["첫째", "둘째"]],
    ["newest", ["둘째", "첫째"]],
  ] as const)(
    "order=%s 이면 시각 순서대로 항목이 놓인다",
    (order, expected) => {
      show(
        dev({
          mergeRequests: [
            mrOf({ iid: 1, title: "첫째", updatedAt: "2026-12-01T00:00:00Z" }),
            mrOf({ iid: 2, title: "둘째", updatedAt: "2026-12-03T00:00:00Z" }),
          ],
          branches: [
            branchOf({ name: "첫째", committedAt: "2026-12-01T00:00:00Z" }),
            branchOf({ name: "둘째", committedAt: "2026-12-03T00:00:00Z" }),
          ],
          commits: [
            commitOf({ title: "첫째", committedAt: "2026-12-01T00:00:00Z" }),
            commitOf({ title: "둘째", committedAt: "2026-12-03T00:00:00Z" }),
          ],
        }),
        order,
      );
      for (const name of ["머지 리퀘스트", "브랜치", "커밋"]) {
        const items = within(screen.getByRole("list", { name })).getAllByRole(
          "listitem",
        );
        expected.forEach((text, i) => expect(items[i]).toHaveTextContent(text));
      }
    },
  );

  test("항목 없는 섹션 제목은 그리지 않는다", () => {
    show(dev({ branches: [branchOf()] }));
    expect(screen.getByRole("region", { name: "브랜치" })).toHaveTextContent(
      "브랜치 1",
    );
    expect(screen.queryByRole("region", { name: "머지 리퀘스트" })).toBeNull();
    expect(screen.queryByRole("region", { name: "커밋" })).toBeNull();
    expect(screen.queryByText(/^머지 리퀘스트/)).toBeNull();
    expect(screen.queryByText(/^커밋/)).toBeNull();
  });

  test("파이프라인이 없으면 「없음」, 모르는 상태는 원문으로 보인다", () => {
    show(
      dev({
        mergeRequests: [
          mrOf({ iid: 1, title: "A", pipelineStatus: null }),
          mrOf({ iid: 2, title: "B", pipelineStatus: "weird" }),
        ],
      }),
    );
    const [a, b] = within(
      screen.getByRole("list", { name: "머지 리퀘스트" }),
    ).getAllByRole("listitem");
    expect(a).toHaveTextContent("없음");
    expect(b).toHaveTextContent("weird");
  });

  test("시각이 null 이어도 렌더되고 시각 칸은 없다", () => {
    show(
      dev({
        mergeRequests: [mrOf({ updatedAt: null })],
        branches: [branchOf({ committedAt: null })],
        commits: [commitOf({ committedAt: null })],
      }),
    );
    expect(screen.getByText("WP-12 로그인 개선")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("2026-");
    expect(document.body).not.toHaveTextContent(/\s-\s*$/);
  });

  test("시각을 읽을 수 없는 값이면 시각 칸에 「-」 를 그리지 않는다", () => {
    show(
      dev({
        mergeRequests: [mrOf({ updatedAt: "not-a-date" })],
        commits: [commitOf({ committedAt: "not-a-date" })],
      }),
    );
    expect(screen.getByText("!128")).toBeInTheDocument();
    expect(screen.getByText("abcdef1")).toBeInTheDocument();
    expect(screen.queryByText("-")).not.toBeInTheDocument();
  });

  test("긴 제목 줄 컨테이너는 min-w-0 로 넘침을 막는다", () => {
    const long = "x".repeat(200);
    show(dev({ mergeRequests: [mrOf({ title: long })] }));
    const item = within(
      screen.getByRole("list", { name: "머지 리퀘스트" }),
    ).getByRole("listitem");
    const title = within(item).getByText(long);
    expect(title.className).toContain("break-words");
    expect(title.parentElement?.className).toContain("min-w-0");
  });
});
