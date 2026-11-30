package com.workplace.issue.workflow.service;

import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.dto.ProjectStatusRow;
import com.workplace.issue.repository.IssueLabelRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.issue.workflow.domain.ProjectVocabulary;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowRouting;
import com.workplace.label.dto.LabelRow;
import com.workplace.label.dto.LabelSummary;
import com.workplace.label.repository.LabelRepository;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 워크플로우가 쓰는 프로젝트 이름 읽기(WP-2182) — 검사기에 넘길 유형·라벨·상태 어휘와, 시작 단계에서 비교할 이슈의 유형 이름·라벨 ID 와 이름.
 *
 * <p>왜 따로 두나: 정의 서비스(검사)와 실행·자동 시작 서비스(시작 단계 평가)가 같은 규칙(시스템 유형은 저장 코드와 화면 이름 둘 다)으로 이름을 읽어야 검사가
 * 「있다」고 한 이름이 시작 때도 맞는다. 저장소는 이슈·라벨 모듈의 기존 것을 그대로 쓴다.
 */
@Component
@RequiredArgsConstructor
public class WorkflowVocabularyLookup {

  private final IssueTypeRepository issueTypeRepository;
  private final LabelRepository labelRepository;
  private final IssueLabelRepository issueLabelRepository;
  private final ProjectStatusRepository statusRepository;

  /** 프로젝트의 유형(저장·화면 이름)·라벨·상태 이름 어휘. RLS 로 보인 프로젝트 id 로만 부른다. */
  public ProjectVocabulary of(long projectId) {
    List<String> types =
        issueTypeRepository.findByProject(projectId).stream()
            .map(IssueTypeRow::name)
            .flatMap(n -> IssueTypeService.namesOf(n).stream())
            .toList();
    // 원래 이름별로만 묶어 넘긴다 — 정규화·병합(공백·대소문자만 다른 이름 합치기)과 빈 이름 거르기는 ProjectVocabulary 생성자 한 곳이 한다.
    Map<String, List<Long>> labelIds =
        labelRepository.findByProject(projectId).stream()
            .collect(
                Collectors.groupingBy(
                    LabelRow::name, Collectors.mapping(LabelRow::id, Collectors.toList())));
    List<String> statuses =
        statusRepository.findByProject(projectId).stream().map(ProjectStatusRow::name).toList();
    return new ProjectVocabulary(Set.copyOf(types), labelIds, Set.copyOf(statuses));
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

  /**
   * 이 모델의 시작 단계를 평가할 때 넘길 이슈 라벨 — 시작 라벨 조건이 있을 때만 읽고, 없으면 빈 표({@link WorkflowRouting#start} 의 라벨 줄이
   * 없으니 결과가 같다).
   *
   * <p>왜: 대부분의 정의는 라벨 조건이 없어 시작 판정마다 이슈 라벨을 읽지 않게 한다. 여러 정의를 도는 곳은 한 번만 읽도록 {@link #issueLabels} 를
   * 직접 쓴다.
   */
  public Map<Long, String> issueLabelsFor(WorkflowModel model, IssueRow issue) {
    return model.hasLabelStart() ? issueLabels(issue) : Map.of();
  }

  /** 시작 조건이 비교할 라벨 ID 와 현재 이름. 이슈 생성 트리거는 이 표에서 이름만 본다. */
  public Map<Long, String> issueLabels(IssueRow issue) {
    return issueLabelRepository.findLabelsByIssue(issue.id()).stream()
        .collect(Collectors.toUnmodifiableMap(LabelSummary::id, LabelSummary::name));
  }
}
