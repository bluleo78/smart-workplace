package com.workplace.issue.workflow.service;

import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.dto.ProjectStatusRow;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.issue.workflow.domain.ProjectVocabulary;
import com.workplace.label.dto.LabelRow;
import com.workplace.label.repository.LabelRepository;
import java.util.List;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 워크플로우가 쓰는 프로젝트 이름 읽기(WP-2182) — 검사기에 넘길 유형·라벨·상태 어휘와, 시작 단계 유형 조건에 견줄 이슈의 유형 이름.
 *
 * <p>왜 따로 두나: 정의 서비스(검사)와 실행·자동 시작 서비스(시작 단계 평가)가 같은 규칙(시스템 유형은 저장 코드와 화면 이름 둘 다)으로 이름을 읽어야 검사가
 * 「있다」고 한 이름이 시작 때도 맞는다. 저장소는 이슈·라벨 모듈의 기존 것을 그대로 쓴다(이름만 읽는다).
 */
@Component
@RequiredArgsConstructor
public class WorkflowVocabularyLookup {

  private final IssueTypeRepository issueTypeRepository;
  private final LabelRepository labelRepository;
  private final ProjectStatusRepository statusRepository;

  /** 프로젝트의 유형(저장·화면 이름)·라벨·상태 이름 어휘. RLS 로 보인 프로젝트 id 로만 부른다. */
  public ProjectVocabulary of(long projectId) {
    List<String> types =
        issueTypeRepository.findByProject(projectId).stream()
            .map(IssueTypeRow::name)
            .flatMap(n -> IssueTypeService.namesOf(n).stream())
            .toList();
    List<String> labels =
        labelRepository.findByProject(projectId).stream().map(LabelRow::name).toList();
    List<String> statuses =
        statusRepository.findByProject(projectId).stream().map(ProjectStatusRow::name).toList();
    return new ProjectVocabulary(Set.copyOf(types), Set.copyOf(labels), Set.copyOf(statuses));
  }

  /**
   * 이슈 유형의 이름들(저장 이름, 시스템 유형이면 화면 이름까지) — 시작 단계 유형 조건 비교용. 유형이 없거나 다른 프로젝트의 유형이면 빈 목록(유형 줄은 맞지
   * 않는다).
   */
  public List<String> issueTypeNames(IssueRow issue) {
    if (issue.typeId() == null) {
      return List.of();
    }
    return issueTypeRepository
        .findById(issue.typeId())
        .filter(t -> t.projectId().equals(issue.projectId()))
        .map(t -> IssueTypeService.namesOf(t.name()))
        .orElse(List.of());
  }
}
