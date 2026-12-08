package com.workplace.issue.service;

import com.workplace.issue.domain.ChildLevel;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.InitiativeOpenIssuesResponse;
import com.workplace.issue.dto.InitiativeSummaryResponse;
import com.workplace.issue.dto.IssueCursor;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.exception.InvalidParentException;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이니셔티브가 담은 에픽 요약·미완료 이슈 조회(WP-2510). 담긴 에픽 = 이니셔티브의 활성 직계 하위(프로젝트 무관).
 *
 * <p>조회자가 못 읽는 프로젝트의 에픽은 행·키·제목을 싣지 않고 숫자(수·진척·기간·열린 수)에만 센다. 미완료 목록은 쿼리 단계에서 숨긴 에픽을 빼 페이지가 새거나
 * 건너뛰지 않게 한다.
 */
@Service
@RequiredArgsConstructor
public class InitiativeSummaryService {

  private static final int DEFAULT_SIZE = 100;

  private final ProjectAccessGuard accessGuard;
  private final IssueRepository issueRepository;
  private final IssueTypeRepository typeRepository;
  private final ProjectRepository projectRepository;
  private final ParentRefReader parentRefReader;

  /** 담긴 에픽의 합계·기간과 읽을 수 있는 에픽 행. 이니셔티브가 아니면 400, 프로젝트를 못 읽으면 404. */
  @Transactional(readOnly = true)
  public InitiativeSummaryResponse summary(Long callerId, String projectKey, int number) {
    var ctx = load(callerId, projectKey, number);
    Map<Long, IssueRepository.ChildProgress> progress =
        issueRepository.countChildProgressByParentIds(
            ctx.epics.stream().map(IssueRow::id).toList());

    int total = 0;
    int done = 0;
    LocalDate start = null;
    LocalDate due = null;
    List<InitiativeSummaryResponse.Epic> rows = new ArrayList<>();
    for (IssueRow e : ctx.epics) {
      var p = progress.getOrDefault(e.id(), new IssueRepository.ChildProgress(0, 0));
      total += p.total();
      done += p.done();
      // 기간은 필드별로 — 시작일은 있는 것 중 가장 이른 날, 마감일은 있는 것 중 가장 늦은 날(숨긴 에픽 포함).
      if (e.startDate() != null && (start == null || e.startDate().isBefore(start))) {
        start = e.startDate();
      }
      if (e.dueDate() != null && (due == null || e.dueDate().isAfter(due))) {
        due = e.dueDate();
      }
      if (ctx.visible.contains(e.id())) {
        rows.add(
            new InitiativeSummaryResponse.Epic(
                ctx.keyOf(e),
                ctx.projectKeys.get(e.projectId()),
                e.number(),
                e.title(),
                e.status(),
                e.statusName(),
                e.statusColor(),
                e.startDate(),
                e.dueDate(),
                p.total(),
                p.done(),
                p.total() - p.done()));
      }
    }
    return new InitiativeSummaryResponse(
        ctx.epics.size(),
        ctx.epics.size() - ctx.visible.size(),
        total,
        done,
        total - done,
        start,
        due,
        rows);
  }

  /** 읽을 수 있는 에픽 아래 미완료 이슈 한 페이지 — (created_at, id) 커서, size 1~100(기본 100). */
  @Transactional(readOnly = true)
  public InitiativeOpenIssuesResponse openIssues(
      Long callerId, String projectKey, int number, String cursor, Integer size) {
    int pageSize = size == null ? DEFAULT_SIZE : Math.max(1, Math.min(100, size));

    // 권한·유형 확인(load)을 커서 풀기보다 먼저 한다(리뷰 후속, PR #2354) — 읽을 수 없는 프로젝트·이니셔티브 아닌 이슈에 잘못된 커서를 보내도
    // 커서 400 이 아니라 그 이슈의 원래 거절이 나가게.
    var ctx = load(callerId, projectKey, number);
    String trimmed = cursor == null || cursor.isBlank() ? null : cursor.trim();
    // IssueCursor.updatedAt 자리에는 여기서 created_at 이 실린다(검색 커서와 같은 형식 재사용).
    IssueCursor after = trimmed == null ? null : IssueCursor.decode(trimmed);
    // 에픽 하위는 다른 프로젝트에 있을 수 있다 — 못 읽는 프로젝트의 하위는 SQL 에서 빼 키·제목이 새지 않고 커서 페이징도 정확하다.
    var visibility = ctx.visibility;
    List<Long> readableProjects =
        issueRepository.findOpenChildProjectIds(ctx.visible).stream()
            .filter(pid -> pid.equals(ctx.initiativeProjectId) || visibility.canRead(pid))
            .toList();
    var keys =
        issueRepository.findOpenChildKeys(
            ctx.visible,
            readableProjects,
            after == null ? null : after.updatedAt(),
            after == null ? null : after.id(),
            pageSize + 1);
    List<IssueRepository.OpenChildKey> page = keys.subList(0, Math.min(pageSize, keys.size()));
    String next = null;
    if (keys.size() > pageSize) {
      var last = page.get(page.size() - 1);
      next = IssueCursor.encode(last.createdAt(), last.id());
    }

    // findByIds 는 순서를 정하지 않으므로 키 순서로 되돌린다.
    Map<Long, IssueRow> rowById = new HashMap<>();
    for (IssueRow r : issueRepository.findByIds(page.stream().map(k -> k.id()).toList())) {
      rowById.put(r.id(), r);
    }
    Map<Long, String> projectKeys =
        projectRepository.keysByIds(
            rowById.values().stream().map(IssueRow::projectId).distinct().toList());
    Map<Long, IssueRow> epicById = new HashMap<>();
    ctx.epics.forEach(e -> epicById.put(e.id(), e));

    List<InitiativeOpenIssuesResponse.Item> items = new ArrayList<>();
    for (var k : page) {
      IssueRow r = rowById.get(k.id());
      if (r == null) continue;
      String pk = projectKeys.getOrDefault(r.projectId(), "");
      items.add(
          new InitiativeOpenIssuesResponse.Item(
              IssueKeys.format(pk, r.number()),
              pk,
              r.number(),
              r.title(),
              r.status(),
              r.statusName(),
              r.statusColor(),
              ctx.keyOf(epicById.get(k.parentId()))));
    }
    return new InitiativeOpenIssuesResponse(items, next);
  }

  /** 이니셔티브 확인과 담긴 에픽·읽기 판정 — 프로젝트별 한 번만 판정한다. */
  private Ctx load(Long callerId, String projectKey, int number) {
    var project = accessGuard.assertReadable(projectKey, callerId);
    var initiative =
        issueRepository
            .findByProjectAndNumber(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    boolean isInitiative =
        typeRepository
            .findById(initiative.typeId())
            .map(t -> ChildLevel.of(t.name()) == ChildLevel.INITIATIVE)
            .orElse(false);
    if (!isInitiative) {
      throw new InvalidParentException("이니셔티브가 아닙니다");
    }
    List<Long> ids =
        issueRepository.findActiveChildOrderKeys(initiative.id()).stream()
            .map(IssueRepository.ChildOrderKey::id)
            .toList();
    List<IssueRow> epics =
        issueRepository.findByIds(ids).stream()
            .sorted(Comparator.comparing(IssueRow::createdAt).thenComparing(IssueRow::id))
            .toList();
    var visibility = parentRefReader.forViewer(callerId);
    Set<Long> visible = new LinkedHashSet<>();
    for (IssueRow e : epics) {
      if (e.projectId().equals(project.id()) || visibility.canRead(e.projectId())) {
        visible.add(e.id());
      }
    }
    Map<Long, String> projectKeys =
        projectRepository.keysByIds(
            epics.stream()
                .filter(e -> visible.contains(e.id()))
                .map(IssueRow::projectId)
                .distinct()
                .toList());
    return new Ctx(epics, visible, projectKeys, project.id(), visibility);
  }

  /** 담긴 에픽(전체)·읽을 수 있는 에픽 id·읽을 수 있는 프로젝트의 키·이니셔티브 프로젝트 id·조회자 읽기 판정(load 에서 한 번 만든 것). */
  private record Ctx(
      List<IssueRow> epics,
      Set<Long> visible,
      Map<Long, String> projectKeys,
      long initiativeProjectId,
      ParentRefReader.Visibility visibility) {

    /** 에픽 키(PLN-12) — 읽을 수 있는 에픽만 부른다. */
    String keyOf(IssueRow epic) {
      return epic == null
          ? null
          : IssueKeys.format(
              Objects.requireNonNullElse(projectKeys.get(epic.projectId()), ""), epic.number());
    }
  }
}
