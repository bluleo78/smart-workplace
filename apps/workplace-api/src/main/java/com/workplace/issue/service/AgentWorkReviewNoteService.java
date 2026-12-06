package com.workplace.issue.service;

import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.domain.IssueKeys.IssueKey;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.service.ProjectAccessGuard;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeSet;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이슈 키 목록으로 REVIEW 상태 AI 작업 행의 note 만 바꾼다(WP-2444) — 검토가 끝나 출시를 기다리는 이슈의 「반영 대기」 문구를 사람·AI 가 한 번에
 * 갱신하는 길. 상태·알림은 건드리지 않는다. AgentWorkService 가 IssueService 에 의존하지 않도록 이슈 해석은 여기서 한다.
 */
@Service
@RequiredArgsConstructor
public class AgentWorkReviewNoteService {

  /** 이슈 번호 상한 — 9자리(이전 키 형식 규칙과 같다). */
  private static final int MAX_NUMBER = 999_999_999;

  private final AgentWorkService agentWorkService;
  private final IssueRepository issueRepository;
  private final IssueTypeRepository issueTypeRepository;
  private final AgentWorkRepository agentWorkRepository;
  private final ProjectAccessGuard accessGuard;

  /**
   * note 를 바꾼 이슈 키를 요청 순서대로 돌려준다. 이슈 자신의 REVIEW 행을 먼저 바꾸고, 자기 REVIEW 행이 없는 하위 작업(SUBTASK) 키만 상위 이슈의
   * 행으로 넘어간다(AI 작업은 상위에 모인다). 같은 대상은 한 번만 처리해 첫 키만 결과에 남는다. 접근 검사를 모두 끝낸 뒤에만 쓰므로 한 프로젝트라도 거절되면 아무것도
   * 바뀌지 않는다.
   */
  @Transactional
  public List<String> update(long callerId, List<String> issueKeys, String note) {
    // 1. 순서 유지·중복 제거 + 형식 검사(400)
    var keys = new LinkedHashSet<>(issueKeys);
    Map<String, IssueKey> parsed = new LinkedHashMap<>();
    Map<String, TreeSet<Integer>> numbersByProject = new LinkedHashMap<>();
    for (String key : keys) {
      // IssueKeys.parse 는 소문자·앞자리 0 도 받으므로, 정규형(대문자·1~9자리 양의 정수·0 없음)으로 되돌려 같을 때만 받는다.
      var k = IssueKeys.parse(key);
      if (k.isEmpty()
          || k.get().number() < 1
          || k.get().number() > MAX_NUMBER
          || !IssueKeys.format(k.get().projectKey(), k.get().number()).equals(key)) {
        throw new IllegalArgumentException("이슈 키 형식이 올바르지 않습니다: " + key);
      }
      parsed.put(key, k.get());
      numbersByProject
          .computeIfAbsent(k.get().projectKey(), p -> new TreeSet<>())
          .add(k.get().number());
    }
    // 2. 쓰기 전에 모든 프로젝트의 멤버십을 먼저 확인 — 하나라도 실패하면 예외 그대로(403/404)
    Map<String, Map<Integer, IssueRow>> issuesByProject = new LinkedHashMap<>();
    for (var e : numbersByProject.entrySet()) {
      var project = accessGuard.assertMember(e.getKey(), callerId);
      // 3. 프로젝트별 이슈 일괄 조회 — 없는 번호는 결과에서 빠진다
      issuesByProject.put(
          e.getKey(), issueRepository.findByProjectAndNumbers(project.id(), e.getValue()));
    }
    // 4. 키 순서대로 상위(없으면 자기 자신)의 REVIEW 행 note 교체. 같은 상위 이슈는 한 번만.
    String stripped = note.strip();
    var handledTargets = new LinkedHashSet<Long>();
    List<String> updated = new ArrayList<>();
    // 호출 안에서 같은 유형·상위를 다시 읽지 않도록 모아 둔다.
    Map<Long, Boolean> subtaskByType = new HashMap<>();
    Map<Long, Optional<IssueRow>> parentById = new HashMap<>();
    for (var e : parsed.entrySet()) {
      IssueKey ik = e.getValue();
      IssueRow issue = issuesByProject.get(ik.projectKey()).get(ik.number());
      if (issue == null) continue;
      // 자기 REVIEW 행이 있으면(이미 출시 대기·반영 대기여도) 거기서 끝 — 상위로 넘어가지 않는다.
      long targetId = issue.id();
      var rows = agentWorkRepository.findActiveReview(issue.id());
      if (rows.isEmpty()) {
        Long parentId = fallbackParentId(issue, subtaskByType, parentById);
        if (parentId != null) {
          targetId = parentId;
          rows = agentWorkRepository.findActiveReview(parentId);
        }
      }
      if (!handledTargets.add(targetId)) continue;
      if (agentWorkService.replaceReviewNote(targetId, rows, stripped) > 0) updated.add(e.getKey());
    }
    return updated;
  }

  /**
   * 자기 REVIEW 행이 없는 이슈가 넘어갈 상위 이슈 id — SUBTASK 이고 상위가 같은 프로젝트일 때만, 아니면 null. 에픽 자식(비SUBTASK)은 에픽의
   * 행을 바꾸지 않고, 다른 프로젝트 상위는 호출자가 멤버십을 확인하지 않은 프로젝트라 건드리지 않는다.
   */
  private Long fallbackParentId(
      IssueRow issue, Map<Long, Boolean> subtaskByType, Map<Long, Optional<IssueRow>> parentById) {
    if (issue.parentIssueId() == null) return null;
    boolean subtask =
        subtaskByType.computeIfAbsent(
            issue.typeId(),
            typeId ->
                issueTypeRepository
                    .findById(typeId)
                    .map(t -> "SUBTASK".equals(t.name()))
                    .orElse(false));
    if (!subtask) return null;
    return parentById
        .computeIfAbsent(issue.parentIssueId(), issueRepository::findById)
        .filter(p -> p.projectId().equals(issue.projectId()))
        .map(IssueRow::id)
        .orElse(null);
  }
}
