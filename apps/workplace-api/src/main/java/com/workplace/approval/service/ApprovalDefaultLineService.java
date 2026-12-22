package com.workplace.approval.service;

import com.workplace.approval.domain.DraftDepartment;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.DefaultLineSuggestion;
import com.workplace.approval.dto.DefaultLineSuggestion.Department;
import com.workplace.approval.dto.DefaultLineSuggestion.Step;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.approval.repository.ApprovalOrgRepository;
import com.workplace.approval.repository.ApprovalOrgRepository.ChainLeader;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 기본 결재선 계산(WP-3191) — 기안 부서의 조직도 리더로 결재자를 최대 2명 고르고(양식이 orgApprovers 를 끄면 생략), 양식의 고정 단계를 뒤에 붙인다.
 * 1단계는 기안 부서의 리더, 2단계는 상위 부서부터 올라가며 처음 나오는 리더다. 쓸 수 있는 리더는 활성 사람이면서 기안자가 아니고 앞 단계에 없는 사람이며, 기안자가
 * 리더인 부서는 통째로 건너뛴다. 아무것도 저장하지 않는다.
 */
@Service
@RequiredArgsConstructor
public class ApprovalDefaultLineService {

  private final ApprovalOrgRepository orgRepository;
  private final ApprovalFormService formService;
  private final ApprovalFormRepository formRepository;

  /** 사용 중인 양식(없거나 끄면 404)의 기본 결재선. deptId 를 안 주면 첫 소속, 내 직접 부서가 아니면 400. */
  @Transactional(readOnly = true)
  public DefaultLineSuggestion suggest(long userId, long formId, Long deptId) {
    DefaultLine line = formService.getEnabled(formId).defaultLine();
    List<Department> departments = orgRepository.directDepartments(userId);
    Long selected =
        DraftDepartment.resolve(departments.stream().map(Department::id).toList(), deptId, true);
    List<Step> steps =
        line.orgApprovers() && selected != null
            ? orgApprovers(userId, selected)
            : new ArrayList<>();
    appendFormSteps(userId, line.steps(), steps);
    return new DefaultLineSuggestion(departments, selected, steps);
  }

  /** 조직도 결재자 — 1단계(기안 부서)와 2단계(상위 부서). 찾지 못한 단계는 뺀다. */
  private List<Step> orgApprovers(long drafterId, long deptId) {
    List<ChainLeader> leaders = orgRepository.findChainLeaders(deptId);
    // 기안자가 리더인 부서(깊이)는 공동 리더가 있어도 건너뛴다.
    Set<Integer> ownDepths =
        leaders.stream()
            .filter(l -> l.userId() == drafterId)
            .map(ChainLeader::depth)
            .collect(Collectors.toSet());
    List<ChainLeader> usable =
        leaders.stream().filter(l -> !ownDepths.contains(l.depth())).toList();

    // 가까운 부서부터 정렬돼 있어, 1단계는 출발 부서의 첫 리더이고 2단계는 상위에서 처음 나오는 다른 사람이다.
    ChainLeader lead = usable.stream().filter(l -> l.depth() == 0).findFirst().orElse(null);
    ChainLeader upper =
        usable.stream()
            .filter(l -> l.depth() > 0 && (lead == null || l.userId() != lead.userId()))
            .findFirst()
            .orElse(null);
    List<Step> steps = new ArrayList<>();
    if (lead != null) {
      steps.add(approval(lead));
    }
    if (upper != null) {
      steps.add(approval(upper));
    }
    return steps;
  }

  /** 양식의 고정 단계를 종류·순서대로 뒤에 붙인다. 기안자, 결재선에 넣을 수 없는 사용자, 앞에 이미 있는 사용자는 뺀다. */
  private void appendFormSteps(long drafterId, List<DefaultLine.Step> fixed, List<Step> steps) {
    Map<Long, String> names =
        formRepository.findAssignableUserNames(
            fixed.stream().map(DefaultLine.Step::userId).toList());
    Set<Long> seen =
        steps.stream().map(Step::userId).collect(Collectors.toCollection(HashSet::new));
    seen.add(drafterId);
    for (DefaultLine.Step s : fixed) {
      if (names.containsKey(s.userId()) && seen.add(s.userId())) {
        steps.add(new Step(s.kind(), s.userId(), names.get(s.userId())));
      }
    }
  }

  /** 리더를 결재 단계로 바꾼다. */
  private static Step approval(ChainLeader leader) {
    return new Step(StepKind.APPROVAL, leader.userId(), leader.userName());
  }
}
