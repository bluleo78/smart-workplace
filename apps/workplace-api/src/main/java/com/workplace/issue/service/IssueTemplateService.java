package com.workplace.issue.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_CREATED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.issue.dto.IssueTemplateCreator;
import com.workplace.issue.dto.IssueTemplateResponse;
import com.workplace.issue.dto.IssueTemplateRow;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.dto.ReorderIssueTemplatesRequest;
import com.workplace.issue.dto.SaveIssueTemplateRequest;
import com.workplace.issue.exception.IssueTemplateListChangedException;
import com.workplace.issue.exception.IssueTemplateNameDuplicatedException;
import com.workplace.issue.exception.IssueTemplateNotFoundException;
import com.workplace.issue.exception.TypeNotFoundException;
import com.workplace.issue.repository.IssueTemplateRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.label.dto.LabelRow;
import com.workplace.label.dto.LabelSummary;
import com.workplace.label.exception.InvalidLabelForProjectException;
import com.workplace.label.repository.LabelRepository;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.outbound.ProjectChangeNotifier;
import com.workplace.project.service.ProjectAccessGuard;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이슈 템플릿(WP-2310) 서비스 — 유형별 본문 템플릿·기본 라벨·기본 우선순위. 읽기는 프로젝트를 읽을 수 있는 사람, 추가는 구성원(WP-2355), 고치기·삭제는
 * OWNER·ADMIN 또는 만든 사람(만든 사람 기록이 없는 이전 템플릿은 OWNER·ADMIN 만), 기본 지정과 순서는 OWNER 전용이다. 유형을 지우면 DB FK
 * CASCADE 로 템플릿도 함께 사라진다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class IssueTemplateService {

  private final IssueTemplateRepository repo;
  private final IssueTypeRepository typeRepo;
  private final LabelRepository labelRepo;
  private final ProjectAccessGuard accessGuard;
  private final ProjectChangeNotifier changeNotifier;

  /** 프로젝트의 템플릿 목록 — typeId 를 주면 그 유형만. 유형 순서·유형 안 순서대로. */
  @Transactional(readOnly = true)
  public List<IssueTemplateResponse> list(Long callerId, String projectKey, Long typeId) {
    var project = accessGuard.assertReadable(projectKey, callerId);
    return toResponses(
        repo.findByProject(project.id(), typeId),
        callerId,
        accessGuard.viewerRole(project, callerId));
  }

  /**
   * 템플릿 추가 — 구성원이면 누구나(WP-2355). 유형은 이 프로젝트 소속이어야 한다. 그 유형의 첫 템플릿이면 자동으로 기본이 된다. 구성원이 기본
   * 지정(isDefault=true)을 요청하면 403 — 기본 지정은 OWNER·ADMIN 만 한다.
   */
  public IssueTemplateResponse create(
      Long callerId, String projectKey, SaveIssueTemplateRequest req) {
    var project = accessGuard.assertMember(projectKey, callerId);
    String role = accessGuard.viewerRole(project, callerId);
    if (!isManager(role) && Boolean.TRUE.equals(req.isDefault())) {
      throw new ProjectAccessDeniedException("기본 템플릿은 OWNER·ADMIN 만 정할 수 있습니다");
    }
    if (req.typeId() == null) throw new IllegalArgumentException("유형을 골라 주세요");
    var type = ownedType(project.id(), req.typeId());
    // 같은 유형의 동시 추가가 순서·첫 템플릿 판정을 겹쳐 쓰지 않게 유형 행을 잠근다.
    // 잠그는 사이 유형이 지워졌으면 FK 위반(500) 대신 404.
    if (!typeRepo.lockById(type.id())) throw new TypeNotFoundException(type.id());
    String name = req.name().trim();
    assertNameDistinct(type.id(), name, null);
    var labelIds = validLabelIds(project, req.labelIds());
    // 유형의 첫 템플릿은 기본으로 — 새 이슈 창이 유형을 고르면 곧바로 채울 수 있게 한다.
    boolean makeDefault = Boolean.TRUE.equals(req.isDefault()) || repo.countByType(type.id()) == 0;
    if (makeDefault) repo.clearDefault(type.id(), null);
    IssueTemplateRow row;
    try {
      row =
          repo.insert(
              project.id(),
              type.id(),
              name,
              bodyOf(req),
              req.defaultPriority(),
              makeDefault,
              repo.nextPosition(type.id()),
              callerId);
    } catch (DuplicateKeyException e) {
      throw new IssueTemplateNameDuplicatedException(name);
    }
    repo.replaceLabels(row.id(), labelIds);
    changed(OP_CREATED, project, row.id(), callerId);
    return toResponses(List.of(row), callerId, role).get(0);
  }

  /**
   * 템플릿 고치기(OWNER·ADMIN 또는 만든 사람) — 유형은 옮기지 않는다. 구성원이 기본이 아닌 행을 기본으로 올리는 요청(false→true)만 403 — 끄는
   * 요청(true→false)은 무시하고 생략·같은 값도 통과(창을 연 사이 기본이 넘어온 경우 이름만 고쳐도 403 이 되지 않게). 기본 표시는 켜기만 의미가 있다: 끄면
   * 그 유형에 기본이 없어질 수 있어, 켜져 있던 것을 끄는 요청은 기본을 그대로 둔다(다른 템플릿을 기본으로 정하면 그때 내려간다).
   */
  public IssueTemplateResponse update(
      Long callerId, String projectKey, Long id, SaveIssueTemplateRequest req) {
    var project = accessGuard.assertMember(projectKey, callerId);
    String role = accessGuard.viewerRole(project, callerId);
    var stale = owned(project.id(), id);
    assertCanManage(role, callerId, stale);
    typeRepo.lockById(stale.typeId());
    // 잠금을 잡기 전에 읽은 행은 낡았을 수 있다(동시 삭제·기본 변경) — 잠근 뒤 다시 읽어 판단한다.
    var row = owned(project.id(), id);
    if (!isManager(role) && Boolean.TRUE.equals(req.isDefault()) && !row.isDefault()) {
      throw new ProjectAccessDeniedException("기본 템플릿은 OWNER·ADMIN 만 정할 수 있습니다");
    }
    String name = req.name().trim();
    assertNameDistinct(row.typeId(), name, id);
    var labelIds = validLabelIds(project, req.labelIds());
    boolean makeDefault = row.isDefault() || Boolean.TRUE.equals(req.isDefault());
    if (makeDefault) repo.clearDefault(row.typeId(), id);
    try {
      repo.update(id, name, bodyOf(req), req.defaultPriority(), makeDefault);
    } catch (DuplicateKeyException e) {
      throw new IssueTemplateNameDuplicatedException(name);
    }
    repo.replaceLabels(id, labelIds);
    changed(OP_UPDATED, project, id, callerId);
    return toResponses(List.of(owned(project.id(), id)), callerId, role).get(0);
  }

  /** 템플릿 삭제(OWNER·ADMIN 또는 만든 사람) — 기본이던 것을 지우면 그 유형의 첫 템플릿이 기본을 이어받는다. */
  public void delete(Long callerId, String projectKey, Long id) {
    var project = accessGuard.assertMember(projectKey, callerId);
    var stale = owned(project.id(), id);
    assertCanManage(accessGuard.viewerRole(project, callerId), callerId, stale);
    typeRepo.lockById(stale.typeId());
    // 잠금 뒤 다시 읽어, 그 사이 지워졌으면 404 로 하고 기본 승계는 최신 값으로 판단한다.
    var row = owned(project.id(), id);
    repo.delete(id);
    if (row.isDefault()) {
      repo.findByProject(project.id(), row.typeId()).stream()
          .findFirst()
          .ifPresent(first -> repo.setDefault(first.id()));
    }
    changed(OP_DELETED, project, id, callerId);
  }

  /** 한 유형 안의 순서 저장 — ids 는 그 유형 템플릿 전부여야 한다(남의 것이면 404, 목록이 달라졌으면 409). */
  public List<IssueTemplateResponse> reorder(
      Long callerId, String projectKey, ReorderIssueTemplatesRequest req) {
    var project = accessGuard.assertWithRole(projectKey, callerId, "OWNER");
    // 이 프로젝트의 유형이 아니면 빈 목록으로 성공하지 않고 404.
    ownedType(project.id(), req.typeId());
    if (!typeRepo.lockById(req.typeId())) throw new TypeNotFoundException(req.typeId());
    var current = repo.findByProject(project.id(), req.typeId());
    var currentIds = current.stream().map(IssueTemplateRow::id).collect(Collectors.toSet());
    var wanted = new LinkedHashSet<>(req.ids());
    // 이 유형 것이 아닌·없는 id 이거나 중복이면 404, id 는 모두 맞는데 목록만 달라졌으면(그사이 추가) 409.
    if (!currentIds.containsAll(wanted) || wanted.size() != req.ids().size()) {
      throw new IssueTemplateNotFoundException();
    }
    if (!wanted.equals(currentIds)) throw new IssueTemplateListChangedException();
    repo.savePositions(List.copyOf(wanted));
    // 순서 변경은 템플릿 하나가 아니라 한 유형의 목록 전체가 바뀌므로 이벤트 id 로 유형 id 를 싣는다(웹은 프로젝트 키로만 갱신한다).
    changed(OP_UPDATED, project, req.typeId(), callerId);
    return toResponses(
        repo.findByProject(project.id(), req.typeId()),
        callerId,
        accessGuard.viewerRole(project, callerId));
  }

  /** OWNER·ADMIN 인가 — 구성원(MEMBER)과 가르는 기준. role 은 viewerRole(멤버가 아니면 null). */
  private static boolean isManager(String role) {
    return "OWNER".equals(role) || "ADMIN".equals(role);
  }

  /** 수정·삭제 가능 판정 한 곳 — OWNER·ADMIN 이거나, 멤버이면서 그 템플릿을 만든 사람(만든 사람 null 은 OWNER·ADMIN 만). */
  private static boolean canManage(String role, Long callerId, IssueTemplateRow row) {
    if (isManager(role)) return true;
    // 보기 전용(VIEWER)으로 강등된 사람은 예전에 만든 템플릿도 못 고친다(WP-3065).
    return ProjectAccessGuard.isWriterRole(role) && callerId.equals(row.createdBy());
  }

  /** 수정·삭제 가드 — 못 하면 403. */
  private static void assertCanManage(String role, Long callerId, IssueTemplateRow row) {
    if (!canManage(role, callerId, row)) {
      throw new ProjectAccessDeniedException("권한이 부족합니다: OWNER·ADMIN 또는 템플릿을 만든 사람 필요");
    }
  }

  /** 이 프로젝트 소속 유형만 돌려주고, 아니면 404. */
  private IssueTypeRow ownedType(Long projectId, Long typeId) {
    return typeRepo
        .findById(typeId)
        .filter(t -> t.projectId().equals(projectId))
        .orElseThrow(() -> new TypeNotFoundException(typeId));
  }

  /** 이 프로젝트 소속 템플릿만 돌려주고, 없거나 다른 프로젝트 것이면 404 — 다른 프로젝트 id 의 존재를 드러내지 않으려고 같은 응답. */
  private IssueTemplateRow owned(Long projectId, Long id) {
    return repo.findById(id)
        .filter(t -> t.projectId().equals(projectId))
        .orElseThrow(IssueTemplateNotFoundException::new);
  }

  /** 본문이 비어 있으면(null) 빈 문자열로 — 열은 NOT NULL 이라 저장 전에 맞춘다. */
  private static String bodyOf(SaveIssueTemplateRequest req) {
    return req.body() == null ? "" : req.body();
  }

  /** 같은 유형 안 이름 중복(대소문자 무시) 검사. */
  private void assertNameDistinct(Long typeId, String name, Long excludeId) {
    if (repo.existsName(typeId, name, excludeId)) {
      throw new IssueTemplateNameDuplicatedException(name);
    }
  }

  /** 기본 라벨이 모두 이 프로젝트 소속인지 확인하고 중복을 없앤다. */
  private List<Long> validLabelIds(ProjectRow project, List<Long> labelIds) {
    if (labelIds == null || labelIds.isEmpty()) return List.of();
    var distinct = List.copyOf(new LinkedHashSet<>(labelIds));
    List<LabelRow> found = labelRepo.findByIds(distinct);
    if (found.size() != distinct.size()
        || found.stream().anyMatch(l -> !l.projectId().equals(project.id()))) {
      throw new InvalidLabelForProjectException();
    }
    return distinct;
  }

  /** 템플릿이 바뀌었음을 프로젝트 화면에 알린다(실시간 갱신용 변경 이벤트). */
  private void changed(String op, ProjectRow project, long id, Long callerId) {
    changeNotifier.changed(
        ProjectChangeNotifier.RESOURCE_ISSUE_TEMPLATE, op, project, id, callerId);
  }

  /** 행 목록을 응답으로 바꾼다 — 기본 라벨·만든 사람을 한 번에 모아 읽어 행마다 조회하지 않는다. role 은 호출자의 viewerRole. */
  private List<IssueTemplateResponse> toResponses(
      List<IssueTemplateRow> rows, Long callerId, String role) {
    Map<Long, List<LabelSummary>> labels =
        repo.labelsOf(rows.stream().map(IssueTemplateRow::id).toList());
    Map<Long, IssueTemplateCreator> creators =
        repo.creatorsOf(
            rows.stream()
                .map(IssueTemplateRow::createdBy)
                .filter(u -> u != null)
                .distinct()
                .toList());
    return rows.stream()
        .map(
            r ->
                new IssueTemplateResponse(
                    r.id(),
                    r.projectId(),
                    r.typeId(),
                    r.name(),
                    r.body(),
                    r.defaultPriority(),
                    r.isDefault(),
                    r.position(),
                    labels.getOrDefault(r.id(), List.of()),
                    r.createdBy() == null ? null : creators.get(r.createdBy()),
                    canManage(role, callerId, r)))
        .toList();
  }
}
