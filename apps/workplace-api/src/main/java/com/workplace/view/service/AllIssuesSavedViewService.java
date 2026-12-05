package com.workplace.view.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_CREATED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.global.security.PermissionChecker;
import com.workplace.global.share.ProjectVisibility;
import com.workplace.project.outbound.ProjectChangeNotifier;
import com.workplace.view.dto.SaveViewRequest;
import com.workplace.view.dto.SavedViewResponse;
import com.workplace.view.dto.SavedViewRow;
import com.workplace.view.exception.SavedViewAccessDeniedException;
import com.workplace.view.exception.SavedViewNotFoundException;
import com.workplace.view.repository.SavedViewRepository;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 「모든 이슈」(/issues) 저장된 뷰 CRUD·고정(WP-2318). 프로젝트에 속하지 않는 뷰(saved_view.project_id NULL)만 다룬다. 프로젝트 뷰는
 * {@link SavedViewService} 몫이라 서로 id 로 섞어 부르면 404 다.
 *
 * <p>공유 범위: SHARED 뷰는 같은 테넌트 구성원(RLS)에게 보이되, 조건에 {@code project=} 키가 있으면 그 키 중 하나라도 볼 수 있는 사람에게만
 * 보인다. 수정·고정은 소유자만, 삭제는 소유자 또는 SHARED 뷰에 한해 테넌트 ADMIN(프로젝트 OWNER 가 없으므로).
 */
@Service
@Transactional
@RequiredArgsConstructor
public class AllIssuesSavedViewService {

  private final SavedViewRepository repository;
  private final ProjectChangeNotifier changeNotifier;
  private final PermissionChecker permissionChecker;
  private final DSLContext dsl;

  /**
   * 호출자에게 보이는 모든 이슈 뷰 — 내 것 + 남의 SHARED 중 조건 프로젝트를 볼 수 있는 것. 남의 SHARED 뷰들의 조건 키를 한데 모아 볼 수 있는 키를 한
   * 번만 조회한 뒤 메모리에서 거른다(행마다 조회하지 않는다).
   */
  @Transactional(readOnly = true)
  public List<SavedViewResponse> list(Long callerId) {
    var rows = repository.findAllIssuesVisible(callerId);
    var candidateKeys = new LinkedHashSet<String>();
    for (var r : rows) {
      if (!r.ownerId().equals(callerId)) {
        candidateKeys.addAll(SavedViewQueries.projectKeys(r.query()));
      }
    }
    Set<String> visibleKeys = visibleKeysAmong(callerId, candidateKeys);
    return rows.stream()
        .filter(
            r -> {
              if (r.ownerId().equals(callerId)) {
                return true;
              }
              var keys = SavedViewQueries.projectKeys(r.query());
              return keys.isEmpty() || keys.stream().anyMatch(visibleKeys::contains);
            })
        .map(r -> SavedViewService.toResponse(r, callerId))
        .toList();
  }

  /** 새 뷰 — 소유자는 호출자. 같은 소유자 안에서 이름은 대소문자 무시로 유일(중복이면 409). */
  public SavedViewResponse create(Long callerId, SaveViewRequest req) {
    String name = req.name().trim();
    String visibility = SavedViewService.normalizeVisibility(req.visibility());
    return SavedViewService.guardDuplicate(
        name,
        () -> {
          var row = repository.insert(null, callerId, name, req.query(), visibility);
          changeNotifier.allIssuesSavedView(OP_CREATED, row.id(), callerId);
          return SavedViewService.toResponse(row, callerId);
        });
  }

  /** 수정 — 소유자만. 타인의 PRIVATE 는 404(존재 은닉), 타인의 SHARED 는 403. */
  public SavedViewResponse update(Long callerId, long viewId, SaveViewRequest req) {
    loadOwned(viewId, callerId, "본인의 뷰만 수정할 수 있습니다");
    String name = req.name().trim();
    SavedViewService.guardDuplicate(
        name,
        () -> {
          repository.update(
              viewId, name, req.query(), SavedViewService.normalizeVisibility(req.visibility()));
          return null;
        });
    changeNotifier.allIssuesSavedView(OP_UPDATED, viewId, callerId);
    return SavedViewService.toResponse(reload(viewId), callerId);
  }

  /** 고정/해제 — 소유자만(남의 공유 뷰 고정은 하지 않는다). */
  public SavedViewResponse pin(Long callerId, long viewId, boolean pinned) {
    loadOwned(viewId, callerId, "본인의 뷰만 고정할 수 있습니다");
    repository.setPinned(viewId, pinned);
    changeNotifier.allIssuesSavedView(OP_UPDATED, viewId, callerId);
    return SavedViewService.toResponse(reload(viewId), callerId);
  }

  /** 삭제 — 소유자, 또는 SHARED 뷰면 테넌트 ADMIN(모더레이션). */
  public void delete(Long callerId, long viewId) {
    var row = loadOwnedOrVisible(viewId, callerId);
    boolean owner = row.ownerId().equals(callerId);
    boolean moderator = "SHARED".equals(row.visibility()) && isTenantAdmin(callerId);
    if (!owner && !moderator) {
      throw new SavedViewAccessDeniedException("뷰를 삭제할 권한이 없습니다");
    }
    repository.delete(viewId);
    // 이벤트는 소유자에게 간다(삭제한 사람이 ADMIN 이어도 소유자 화면이 갱신되어야 한다).
    changeNotifier.allIssuesSavedView(OP_DELETED, viewId, row.ownerId());
  }

  /**
   * 모든 이슈 뷰 단건 로드 — 프로젝트 뷰면 404, 타인의 PRIVATE 도 404(존재 은닉). 타인의 SHARED 는 조건 프로젝트를 하나라도 볼 수 있을 때만 통과해
   * 호출자가 권한(403)을 판정하고, 못 보면 404.
   */
  private SavedViewRow loadOwnedOrVisible(long viewId, Long callerId) {
    var row = repository.findById(viewId).orElseThrow(() -> new SavedViewNotFoundException(viewId));
    if (row.projectId() != null) {
      throw new SavedViewNotFoundException(viewId);
    }
    // 타인의 PRIVATE, 또는 조건 프로젝트를 하나도 못 보는 타인의 SHARED 는 목록에서처럼 존재를 숨긴다(404) — ADMIN 도 못 보는 뷰를 지우지 못한다.
    boolean owner = row.ownerId().equals(callerId);
    if (!owner && (!"SHARED".equals(row.visibility()) || !canSeeSharedConditions(row, callerId))) {
      throw new SavedViewNotFoundException(viewId);
    }
    return row;
  }

  /** 수정·고정용 로드 — 보이지 않으면 404, 보이지만 소유자가 아니면 403(deniedMessage). */
  private SavedViewRow loadOwned(long viewId, Long callerId, String deniedMessage) {
    var row = loadOwnedOrVisible(viewId, callerId);
    if (!row.ownerId().equals(callerId)) {
      throw new SavedViewAccessDeniedException(deniedMessage);
    }
    return row;
  }

  /** 수정·고정 뒤 응답용 다시 읽기 — 그 사이 지워졌으면 404. */
  private SavedViewRow reload(long viewId) {
    return repository.findById(viewId).orElseThrow(() -> new SavedViewNotFoundException(viewId));
  }

  /**
   * 호출자가 이 워크스페이스의 ADMIN 역할을 가졌는지 — 도메인 간 직접 import 를 피해 global.security 의 판정(user_role 은 테넌트 RLS)을
   * 쓴다.
   */
  private boolean isTenantAdmin(Long callerId) {
    return permissionChecker.userHasRole(callerId, "ADMIN");
  }

  /** 공유 뷰의 조건({@code project=A,B})에 든 프로젝트 키 중 하나라도 호출자가 볼 수 있는지. 키가 없으면(= 모든 프로젝트) 누구에게나 보인다. */
  private boolean canSeeSharedConditions(SavedViewRow row, Long callerId) {
    List<String> keys = SavedViewQueries.projectKeys(row.query());
    return keys.isEmpty() || !visibleKeysAmong(callerId, keys).isEmpty();
  }

  /** 후보 키 중 호출자가 볼 수 있는 키 집합 — 쿼리 한 번. 후보가 비면 조회하지 않는다(빈 keys 는 「좁히지 않음」이라 전체가 나오므로 반드시 막는다). */
  private Set<String> visibleKeysAmong(Long callerId, Collection<String> candidates) {
    if (candidates.isEmpty()) {
      return Set.of();
    }
    return new HashSet<>(
        dsl.fetch(ProjectVisibility.visibleProjectKeys(callerId, List.copyOf(candidates)))
            .getValues(0, String.class));
  }
}
