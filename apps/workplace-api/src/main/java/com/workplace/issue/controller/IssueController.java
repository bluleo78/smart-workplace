package com.workplace.issue.controller;

import com.workplace.global.dto.WithWebUrl;
import com.workplace.global.security.RequirePermission;
import com.workplace.global.util.AppWebLinks;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.EpicChildrenResponse;
import com.workplace.issue.dto.InitiativeOpenIssuesResponse;
import com.workplace.issue.dto.InitiativeSummaryResponse;
import com.workplace.issue.dto.IssueAiClassifyResponse;
import com.workplace.issue.dto.IssueAiContext;
import com.workplace.issue.dto.IssueDetailResponse;
import com.workplace.issue.dto.IssueGroupCountsResponse;
import com.workplace.issue.dto.IssueReporterOption;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueSearchResponse;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.dto.UpdateStatusRequest;
import com.workplace.issue.outbound.IssueAiSummaryService;
import com.workplace.issue.service.InitiativeSummaryService;
import com.workplace.issue.service.IssueAiClassifyService;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.service.SearchParams;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 이슈 CRUD REST API. 모든 경로는 프로젝트 key 컨텍스트에 묶인다. */
@RestController
@RequestMapping("/api/v1/projects/{key}/issues")
@RequiredArgsConstructor
public class IssueController {

  private final IssueService issueService;
  private final IssueSearchService issueSearchService;
  private final InitiativeSummaryService initiativeSummaryService;
  private final IssueAiSummaryService aiSummaryService;
  private final IssueAiClassifyService issueAiClassifyService;

  /** 화면 주소(WP-1523) — 생성·상세 응답에 url 로 싣는다. AI 가 본문에 주소를 지어내지 않고 이 값을 쓴다. */
  private final AppWebLinks webLinks;

  /**
   * 검색/필터 + cursor 페이징 단일 엔드포인트. 보드 상태 컬럼도 statusId 로 좁혀 이 엔드포인트를 부른다.
   *
   * <p>정렬(WP-1238): {@code
   * sort}=dueDate·priority·createdAt·updatedAt·status·assignee·reporter(WP-2321)·estimate·remaining(WP-2307,
   * 값 없는 이슈는 맨 뒤) 쉼표 목록, {@code direction}=asc·desc 쉼표 목록(하나면 모든 키에, 생략하면 desc). 없으면 기존 수정 시각 desc.
   * 범위: startFrom·startTo(시작일), updatedFrom·updatedTo(수정일, KST) — 모두 yyyy-MM-dd, 양끝 포함. 상세는 {@link
   * IssueSearchService#search}.
   *
   * <p>WP-1692: {@code parent}=N 은 바로 아래 자식만이지만 {@code descendants=true} 를 함께 보내면 손자(스토리 아래 하위
   * 태스크)까지.
   */
  @GetMapping
  @RequirePermission("project:read")
  public ResponseEntity<IssueSearchResponse> list(
      Authentication auth, @PathVariable String key, @RequestParam Map<String, String> params) {
    return ResponseEntity.ok(issueSearchService.search((Long) auth.getPrincipal(), key, params));
  }

  /**
   * 목록 그룹별 총계(WP-472) — 검색과 같은 필터 params + groupBy(status·statusId·priority·assignee·reporter —
   * WP-2321). {@code descendants} 도 검색과 같이 따른다(WP-1692).
   */
  @GetMapping("/group-counts")
  @RequirePermission("project:read")
  public ResponseEntity<IssueGroupCountsResponse> groupCounts(
      Authentication auth, @PathVariable String key, @RequestParam Map<String, String> params) {
    return ResponseEntity.ok(
        issueSearchService.groupCounts((Long) auth.getPrincipal(), key, params));
  }

  /**
   * 보고자 필터 후보(WP-2493) — 이 프로젝트 이슈의 보고자(사람·AI, 멤버 여부 무관)를 이름·username·이메일 검색어로. ids(숫자 목록, 최대 50)를
   * 주면 그 사용자 중 보고자인 사람만(선택값 이름 조회용). 리터럴 경로라 {number} 와 충돌하지 않는다.
   */
  @GetMapping("/reporters")
  @RequirePermission("project:read")
  public ResponseEntity<List<IssueReporterOption>> reporters(
      Authentication auth,
      @PathVariable String key,
      @RequestParam(required = false) String search,
      @RequestParam(required = false) Integer size,
      @RequestParam(required = false) String ids) {
    List<Long> idList = parseIds(ids);
    // ids 를 줬는데 쓸 수 있는 값이 하나도 없으면 「조건 없음」으로 풀어 엉뚱한 보고자를 돌려주지 않고 빈 목록을 준다.
    if (ids != null && !ids.isBlank() && idList.isEmpty()) {
      return ResponseEntity.ok(List.of());
    }
    return ResponseEntity.ok(
        issueSearchService.listReporters((Long) auth.getPrincipal(), key, search, size, idList));
  }

  /** 쉼표 목록 → id(최대 50개, 중복·숫자 아닌 값 무시). */
  private static List<Long> parseIds(String ids) {
    return SearchParams.csv(ids).stream()
        .filter(s -> s.matches("\\d{1,18}"))
        .map(Long::valueOf)
        .distinct()
        .limit(50)
        .toList();
  }

  /** 신규 이슈 생성. 응답 필드는 그대로이고 화면 주소 url 이 붙는다(WP-1523). */
  @PostMapping
  @RequirePermission("issue:write")
  public ResponseEntity<WithWebUrl<IssueResponse>> create(
      Authentication auth, @PathVariable String key, @Valid @RequestBody CreateIssueRequest req) {
    IssueResponse created = issueService.create((Long) auth.getPrincipal(), key, req);
    // 경로 key 가 아니라 응답의 projectKey(저장된 표기)로 만든다.
    return ResponseEntity.ok(
        WithWebUrl.of(created, webLinks.issue(created.projectKey(), created.number())));
  }

  /** 이슈 상세 조회. 응답 필드는 그대로이고 화면 주소 url 이 붙는다(WP-1523). */
  @GetMapping("/{number}")
  @RequirePermission("project:read")
  public ResponseEntity<WithWebUrl<IssueDetailResponse>> get(
      Authentication auth, @PathVariable String key, @PathVariable int number) {
    return ResponseEntity.ok(withUrl(issueService.get((Long) auth.getPrincipal(), key, number)));
  }

  /**
   * 이슈의 활성 하위 목록(WP-1038) — 다른 프로젝트 하위까지 모은다. 조회자가 읽을 수 있는 하위만 싣고 나머지는 hiddenCount 로 센다. 같은 프로젝트
   * 목록(parentNumber 필터)으로는 다른 프로젝트 하위를 볼 수 없어 따로 둔다.
   *
   * <p>WP-1684 — state(open 기본·closed)로 열린/끝난 하위를 가르고 cursor·size(기본 100)로 페이지를 나눈다. 응답의
   * closedCount 는 화면의 「완료 n건」, nextCursor 는 「더 보기」에 쓴다.
   */
  @GetMapping("/{number}/children")
  @RequirePermission("project:read")
  public ResponseEntity<EpicChildrenResponse> children(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @RequestParam(required = false) String state,
      @RequestParam(required = false) String cursor,
      @RequestParam(required = false) Integer size) {
    return ResponseEntity.ok(
        issueSearchService.children((Long) auth.getPrincipal(), key, number, state, cursor, size));
  }

  /**
   * 이니셔티브가 담은 에픽 요약(WP-2510) — 에픽 수·하위 진척·기간과 읽을 수 있는 에픽 행. 못 읽는 프로젝트의 에픽은 hiddenEpicCount 로만 센다.
   * 이니셔티브가 아니면 400.
   */
  @GetMapping("/{number}/initiative-summary")
  @RequirePermission("project:read")
  public ResponseEntity<InitiativeSummaryResponse> initiativeSummary(
      Authentication auth, @PathVariable String key, @PathVariable int number) {
    return ResponseEntity.ok(
        initiativeSummaryService.summary((Long) auth.getPrincipal(), key, number));
  }

  /** 이니셔티브가 담은 에픽 아래 미완료 이슈 목록(WP-2510) — cursor·size(기본 100) 페이징. */
  @GetMapping("/{number}/initiative-open-issues")
  @RequirePermission("project:read")
  public ResponseEntity<InitiativeOpenIssuesResponse> initiativeOpenIssues(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @RequestParam(required = false) String cursor,
      @RequestParam(required = false) Integer size) {
    return ResponseEntity.ok(
        initiativeSummaryService.openIssues((Long) auth.getPrincipal(), key, number, cursor, size));
  }

  /** 이슈 부분 수정. */
  @PatchMapping("/{number}")
  @RequirePermission("issue:write")
  public ResponseEntity<WithWebUrl<IssueDetailResponse>> update(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody UpdateIssueRequest req) {
    return ResponseEntity.ok(
        withUrl(issueService.update((Long) auth.getPrincipal(), key, number, req)));
  }

  /**
   * DnD 전용 — 상태만 갱신. statusId(프로젝트 상태, WP-807) → statusName(상태 이름, WP-870) → 범주(status) 순으로 이긴다.
   */
  @PatchMapping("/{number}/status")
  @RequirePermission("issue:write")
  public ResponseEntity<WithWebUrl<IssueDetailResponse>> updateStatus(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody UpdateStatusRequest req) {
    return ResponseEntity.ok(
        withUrl(
            issueService.updateStatus(
                (Long) auth.getPrincipal(),
                key,
                number,
                req.status(),
                req.statusId(),
                req.statusName())));
  }

  /**
   * 유형 변경 본문. typeId 필수. parentNumber 를 주면 유형과 부모를 한 번에 바꾼다 — 하위 태스크로 바꿀 때 부모를 함께 고르는 데 쓴다(WP-745).
   * parentKey 는 다른 프로젝트 에픽을 부모로 둘 때 쓴다(WP-1038). relateToReleasedParent 를 켜면 유형 변경으로 상위가 풀릴 때 옛 상위와
   * 관련 관계를 같은 트랜잭션에서 남긴다(WP-2097). convertSubtasksToTypeId 는 하위 태스크가 달린 이슈를 에픽으로 바꿀 때 그 하위 태스크들을 바꿀
   * 유형(EPIC·SUBTASK 가 아닌 이 프로젝트 유형)이다(WP-2098).
   */
  public record UpdateTypeRequest(
      @jakarta.validation.constraints.NotNull Long typeId,
      Integer parentNumber,
      @jakarta.validation.constraints.Size(max = 64) String parentKey,
      Boolean relateToReleasedParent,
      Long convertSubtasksToTypeId) {

    /** 부모 키·관계 옵션 없이 받는 기존 호환 생성자. */
    public UpdateTypeRequest(Long typeId, Integer parentNumber) {
      this(typeId, parentNumber, null, null, null);
    }
  }

  /** 이슈 유형 변경 — 같은 프로젝트의 유형만 허용. */
  @PatchMapping("/{number}/type")
  @RequirePermission("issue:write")
  public ResponseEntity<WithWebUrl<IssueDetailResponse>> updateType(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody UpdateTypeRequest req) {
    return ResponseEntity.ok(
        withUrl(
            issueService.setType(
                (Long) auth.getPrincipal(),
                key,
                number,
                req.typeId(),
                req.parentNumber(),
                req.parentKey(),
                Boolean.TRUE.equals(req.relateToReleasedParent()),
                req.convertSubtasksToTypeId())));
  }

  /** 이슈 soft-delete. reporter 또는 OWNER 만 가능. */
  @DeleteMapping("/{number}")
  @RequirePermission("issue:write")
  public ResponseEntity<Void> delete(
      Authentication auth, @PathVariable String key, @PathVariable int number) {
    issueService.softDelete((Long) auth.getPrincipal(), key, number);
    return ResponseEntity.noContent().build();
  }

  /**
   * 이슈 AI 분류 제안 — 제목·본문으로 유형·우선순위·라벨을 추천받는다.
   *
   * <p>Migration-0: DB 저장 없음 — 응답을 폼에 채우는 용도.
   */
  @PostMapping("/ai-classify")
  @RequirePermission("project:read")
  public ResponseEntity<IssueAiClassifyResponse> aiClassify(
      Authentication auth, @PathVariable String key, @Valid @RequestBody AiClassifyRequest req) {
    Long callerId = (Long) auth.getPrincipal();
    return ResponseEntity.ok(
        issueAiClassifyService.classify(callerId, key, req.title(), req.body()));
  }

  /** AI 분류 요청 바디 — 제목 필수, 본문 선택. */
  public record AiClassifyRequest(
      @jakarta.validation.constraints.NotBlank String title, String body) {}

  /**
   * 이슈 AI 현황 요약 생성(사용자 요청 버튼).
   *
   * <p>3단계 — issueId 해석(@Transactional) → generateOnDemand(자체 tx + HTTP 는 tx 밖) →
   * 읽기(@Transactional). 각 단계를 분리 호출해 프록시 경유 @Transactional 로 GUC 가 주입되도록
   * 한다(self-invocation·bare-read 시 RLS fail-closed 회피). agent 미설정/빈 요약은 service 가 4xx/5xx 예외로 전파.
   */
  @PostMapping("/{number}/ai-summary")
  @RequirePermission("project:read")
  public ResponseEntity<IssueAiContext> generateAiSummary(
      Authentication auth, @PathVariable String key, @PathVariable int number) {
    Long callerId = (Long) auth.getPrincipal();
    long issueId = issueService.resolveAccessibleIssueId(callerId, key, number);
    aiSummaryService.generateOnDemand(issueId);
    return ResponseEntity.ok(issueService.get(callerId, key, number).aiContext());
  }

  /** 상세 응답에 화면 주소(/projects/{KEY}/issues/{n})를 붙인다(WP-1523) — 조회·수정·상태·유형 응답이 같은 모양을 쓴다. */
  private WithWebUrl<IssueDetailResponse> withUrl(IssueDetailResponse detail) {
    IssueResponse s = detail.summary();
    return WithWebUrl.of(detail, webLinks.issue(s.projectKey(), s.number()));
  }
}
