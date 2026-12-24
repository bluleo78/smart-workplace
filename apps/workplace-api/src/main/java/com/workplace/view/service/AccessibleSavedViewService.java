package com.workplace.view.service;

import com.workplace.view.dto.AccessibleSavedViewResponse;
import com.workplace.view.repository.SavedViewRepository;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 호출자가 볼 수 있는 저장 뷰 전부(WP-2319) — 홈 「이슈 목록」 위젯이 뷰를 고르는 목록. 프로젝트 뷰(멤버 프로젝트의 내 것 + 남의 SHARED)와 「모든 이슈」
 * 뷰 ({@link AllIssuesSavedViewService#list} 의 공유 범위 그대로)를 합쳐 「모든 이슈」 먼저, 그다음 프로젝트 이름·프로젝트 id·뷰 이름
 * 순(한글 먼저 — WP-3449)으로 돌려준다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AccessibleSavedViewService {

  private final SavedViewRepository repository;
  private final AllIssuesSavedViewService allIssuesService;

  /** 볼 수 있는 저장 뷰 목록 — 정렬은 「모든 이슈」 먼저 → 프로젝트 이름 → 프로젝트 id → 뷰 이름. */
  public List<AccessibleSavedViewResponse> list(Long callerId) {
    // 두 조회 모두 DB 가 정렬해 주므로 잇기만 한다.
    var result = new ArrayList<AccessibleSavedViewResponse>();
    for (var v : allIssuesService.list(callerId)) {
      result.add(
          new AccessibleSavedViewResponse(
              v.id(), v.name(), v.query(), v.visibility(), v.mine(), null, null, null));
    }
    result.addAll(repository.findAccessibleProjectViews(callerId));
    return result;
  }
}
