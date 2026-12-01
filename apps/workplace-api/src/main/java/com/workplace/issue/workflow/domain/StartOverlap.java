package com.workplace.issue.workflow.domain;

import com.workplace.issue.domain.IssueTypeNames;
import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Trigger;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * 시작 겹침 판정(WP-2119, 트리거로 넓힘 WP-2182) — 같은 프로젝트에서 켜진 두 워크플로우가 같은 이벤트에 함께 시작될 수 있으면 어느 쪽이 시작될지 정해지지
 * 않는다. 켜기·게시하고 켜기 전에 이 순수 함수(DB 없음)로 거른다.
 *
 * <p>겹침 = 두 정의가 같은 자동 트리거 종류(담당 지정·이슈 생성·라벨 추가·상태 변경)를 갖고, 한 이벤트가 두 트리거 거르기와 시작 단계에 모두 맞을 수 있을 때다.
 * 수동 시작은 사람이 고르므로 겹치지 않는다. 담당 지정은 시작 단계 역할 줄(+담당 역할 거르기)의 구성원이 같은 사람인지로 본다.
 *
 * <p>역할 구성원은 실제 시작과 같은 표({@link RunRoleMembers})로 해석해, 나간 사람·다른 대소문자 username 이 겹침으로 잡히지 않는다.
 */
public final class StartOverlap {

  private StartOverlap() {}

  /**
   * 이미 켜진 다른 워크플로우 하나.
   *
   * @param name 정의 이름(거절 문구에 쓴다)
   * @param model 그 정의의 활성 게시 모델
   * @param assignments 그 정의(자기 workflow id)의 담당 지정표 — 다른 정의의 역할 구성원은 그 정의의 지정표로 푼다(WP-2230)
   */
  public record Other(String name, WorkflowModel model, WorkflowAssignments assignments) {}

  /**
   * 겹친 상대와 겹친 트리거·사람.
   *
   * @param otherName 겹친 워크플로우 이름
   * @param personName 겹친 사람의 username(담당 지정 겹침의 첫 사람, 그 밖의 트리거는 빈 글)
   * @param triggerText 겹친 트리거의 화면 문구(예: 「담당 지정」, 「이슈 생성 · 버그」)
   */
  public record Overlap(String otherName, String personName, String triggerText) {}

  /**
   * 내 모델과 다른 워크플로우가 같은 이벤트에 함께 시작될 수 있는 첫 경우를 찾는다.
   *
   * @param mine 켜려는(게시하려는) 모델
   * @param others 같은 프로젝트에서 켜져 있고 게시된 다른 정의들(자기 자신은 뺀 것)
   * @param mineAssignments 켜려는 정의의 담당 지정표
   * @param active 프로젝트의 지금 활성 구성원 — 모든 모델이 같은 표를 쓴다
   */
  public static Optional<Overlap> find(
      WorkflowModel mine,
      WorkflowAssignments mineAssignments,
      List<Other> others,
      Collection<ActiveMember> active) {
    RunRoleMembers mineMembers = RunRoleMembers.of(mine, active, mineAssignments);
    for (Other other : others) {
      RunRoleMembers otherMembers = RunRoleMembers.of(other.model(), active, other.assignments());
      for (Trigger a : mine.effectiveTriggers()) {
        // 수동·일정 시작은 대상 정의가 정해져 있어 같은 기존 이슈를 두고 경합하지 않는다.
        if (a.kind() == TriggerKind.MANUAL || a.kind() == TriggerKind.SCHEDULE) {
          continue;
        }
        for (Trigger b : other.model().effectiveTriggers()) {
          if (b.kind() != a.kind()) {
            continue;
          }
          Optional<Overlap> hit =
              a.kind() == TriggerKind.ASSIGNED
                  ? assignedOverlap(a, b, mine, mineMembers, other, otherMembers)
                  : filterOverlap(a, b, mine, mineMembers, other, otherMembers);
          if (hit.isPresent()) {
            return hit;
          }
        }
      }
    }
    return Optional.empty();
  }

  /** 담당 지정 — 시작 단계 역할 줄(트리거 담당 역할 거르기 적용)의 구성원이 겹치는 첫 사람. */
  private static Optional<Overlap> assignedOverlap(
      Trigger a,
      Trigger b,
      WorkflowModel mine,
      RunRoleMembers mineMembers,
      Other other,
      RunRoleMembers otherMembers) {
    Set<Long> mineIds = assignedIds(mine, mineMembers, a.role());
    if (mineIds.isEmpty()) {
      return Optional.empty();
    }
    for (Long id : assignedIds(other.model(), otherMembers, b.role())) {
      if (mineIds.contains(id)) {
        String person = otherMembers.username(id).orElse("");
        String role = a.role() != null ? a.role() : b.role();
        String text = role == null ? "담당 지정" : "담당 지정 · " + role;
        return Optional.of(new Overlap(other.name(), person, text));
      }
    }
    return Optional.empty();
  }

  /** 담당 지정 트리거로 시작될 수 있는 사람 — 시작 단계 역할 줄의 구성원 합집합(담당 역할 거르기가 있으면 그 역할 구성원만). */
  private static Set<Long> assignedIds(WorkflowModel model, RunRoleMembers members, String filter) {
    Set<Long> ids = new LinkedHashSet<>();
    for (Condition c : model.start()) {
      if (c.issueType() == null && c.issueLabel() == null && c.assigneeRole() != null) {
        ids.addAll(members.ids(c.assigneeRole()));
      }
    }
    if (filter != null) {
      ids.retainAll(members.idSet(filter));
    }
    return ids;
  }

  /** 이슈 생성·라벨 추가·상태 변경 — 거르기 칸이 겹치고 시작 단계 두 줄이 함께 맞을 수 있으면 겹침. */
  private static Optional<Overlap> filterOverlap(
      Trigger a,
      Trigger b,
      WorkflowModel mine,
      RunRoleMembers mineMembers,
      Other other,
      RunRoleMembers otherMembers) {
    // 라벨 거르기 비교(WP-2186 리뷰 후속) — 이슈 생성만 건너뛴다(생성 흐름은 라벨이 달라도 겹침으로 보수적으로 막는 WP-2182 의도).
    // 라벨 추가는 라벨로 흐름을 나누는 기본 사용을 막지 않으려고 비교한다. 한꺼번에 두 라벨을 붙인 드문 사건은
    // WorkflowTriggerService.pick 이 id 가 작은 정의 하나만 시작한다.
    boolean skipLabel = a.kind() == TriggerKind.ISSUE_CREATED;
    if (!typeCompatible(a.type(), b.type())
        || (!skipLabel && !compatible(a.label(), b.label()))
        || !compatible(a.status(), b.status())) {
      return Optional.empty();
    }
    // WP-2182 리뷰 후속 — 트리거의 유형 거르기는 이슈 유형을 그 유형으로 고정한다. 두 거르기는 위에서 겹친다고 봤으니 비지 않은 쪽 하나가 그
    // 사건의 유형이다. 이 유형을 시작 단계 대조에 넘겨, 다른 유형 줄만 가진 쪽과는 함께 시작할 수 없다고 보게 한다(과잉 409 막기).
    String fixedType = a.type() != null ? a.type() : b.type();
    if (!startsCanCoMatch(mine, mineMembers, other.model(), otherMembers, fixedType)) {
      return Optional.empty();
    }
    return Optional.of(new Overlap(other.name(), "", text(a, b)));
  }

  /** 거르기 칸이 겹치는지 — 한쪽이 비었거나(전체) 이름이 같다(대소문자·앞뒤 공백 무시). */
  private static boolean compatible(String x, String y) {
    return x == null || y == null || WorkflowRouting.sameName(x, y);
  }

  /**
   * 유형 거르기 칸이 겹치는지 — 한쪽이 비었거나(전체) 같은 유형을 부른다. 시스템 유형은 저장 코드(BUG)와 화면 이름(버그)이 같은 유형이므로 별칭까지
   * 본다(WP-2182 리뷰 후속).
   */
  private static boolean typeCompatible(String x, String y) {
    return x == null || y == null || sameType(x, y);
  }

  /**
   * 두 유형 이름이 같은 유형을 부르는지(WP-2182 리뷰 후속) — 실제 시작 판정은 이슈 유형의 이름들({@link IssueTypeNames#namesOf}: 저장
   * 코드와 화면 이름)과 대소문자·앞뒤 공백 무시로 견주므로, 겹침도 같은 별칭 규칙으로 본다. 그러지 않으면 한쪽이 BUG, 다른 쪽이 버그라 적은 두 정의가 같은 이슈에
   * 함께 맞는데도 겹침 409 를 비켜 간다.
   */
  private static boolean sameType(String x, String y) {
    if (x == null || y == null) {
      return false;
    }
    for (String a : typeAliases(x)) {
      for (String b : typeAliases(y)) {
        if (WorkflowRouting.sameName(a, b)) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * 유형 이름 하나가 부를 수 있는 이름들 — 적은 그대로와, 시스템 유형 코드면(대소문자 무시 — 시작 판정이 bug 도 BUG 로 받는다) 그 화면 이름까지. 화면
   * 이름(버그)은 상대 쪽 코드의 별칭과 맞닿아 같은 유형으로 잡힌다.
   */
  private static Set<String> typeAliases(String name) {
    String stripped = name.strip();
    Set<String> names = new LinkedHashSet<>(IssueTypeNames.namesOf(stripped));
    names.addAll(IssueTypeNames.namesOf(stripped.toUpperCase(Locale.ROOT)));
    return names;
  }

  /**
   * 시작 단계 두 줄이 함께 맞을 수 있는지 — 역할 줄끼리는 구성원이 겹쳐야, 유형 줄끼리는 유형이 같아야 하고 그 밖은 맞을 수 있다.
   *
   * @param fixedType 트리거 유형 거르기로 고정된 이슈 유형(없으면 null) — 이와 다른 유형 줄은 그 사건에 맞을 수 없다(WP-2182 리뷰 후속)
   */
  private static boolean startsCanCoMatch(
      WorkflowModel mine,
      RunRoleMembers mineMembers,
      WorkflowModel other,
      RunRoleMembers otherMembers,
      String fixedType) {
    for (Condition x : mine.start()) {
      if (!fitsFixedType(x, fixedType)) {
        continue;
      }
      for (Condition y : other.start()) {
        if (!fitsFixedType(y, fixedType)) {
          continue;
        }
        if (linesCanCoMatch(x, mineMembers, y, otherMembers)) {
          return true;
        }
      }
    }
    return false;
  }

  /** 유형이 고정된 사건에서 이 시작 줄이 맞을 수 있는지 — 유형 줄은 고정 유형과 같아야 하고, 그 밖의 줄과 고정이 없을 때는 막지 않는다. */
  private static boolean fitsFixedType(Condition c, String fixedType) {
    return fixedType == null || c.issueType() == null || sameType(c.issueType(), fixedType);
  }

  /** 시작 줄 둘이 함께 맞을 수 있는지. 이슈에 여러 라벨을 붙일 수 있고 역할·유형은 라벨과 독립적이므로 라벨 줄은 다른 라벨·역할·유형 줄과 동시에 맞을 수 있다. */
  private static boolean linesCanCoMatch(
      Condition x, RunRoleMembers xm, Condition y, RunRoleMembers ym) {
    boolean xType = x.issueType() != null;
    boolean yType = y.issueType() != null;
    boolean xLabel = x.issueLabel() != null;
    boolean yLabel = y.issueLabel() != null;
    boolean xRole = !xType && !xLabel && x.assigneeRole() != null;
    boolean yRole = !yType && !yLabel && y.assigneeRole() != null;
    if (!(xType || xLabel || xRole) || !(yType || yLabel || yRole)) {
      return false;
    }
    if (xType && yType) {
      // WP-2182 리뷰 후속 — 저장 코드(BUG)와 화면 이름(버그)을 같은 유형으로 본다.
      return sameType(x.issueType(), y.issueType());
    }
    if (xRole && yRole) {
      Set<Long> ids = new LinkedHashSet<>(xm.ids(x.assigneeRole()));
      ids.retainAll(ym.idSet(y.assigneeRole()));
      return !ids.isEmpty();
    }
    return true;
  }

  /** 겹친 트리거의 화면 문구 — 두 거르기를 합쳐(비지 않은 쪽) 「종류 · 유형 · 라벨 / 상태」로 적는다. */
  private static String text(Trigger a, Trigger b) {
    StringBuilder sb = new StringBuilder(kindText(a.kind()));
    appendIf(sb, pick(a.type(), b.type()));
    appendIf(sb, pick(a.label(), b.label()));
    appendIf(sb, pick(a.status(), b.status()));
    return sb.toString();
  }

  private static String pick(String x, String y) {
    return x != null ? x.strip() : (y == null ? null : y.strip());
  }

  private static void appendIf(StringBuilder sb, String value) {
    if (value != null && !value.isEmpty()) {
      sb.append(" · ").append(value);
    }
  }

  /** 트리거 종류의 화면 문구. */
  private static String kindText(TriggerKind kind) {
    return switch (kind) {
      case MANUAL -> "수동 시작";
      case ASSIGNED -> "담당 지정";
      case ISSUE_CREATED -> "이슈 생성";
      case LABEL_ADDED -> "라벨 추가";
      case STATUS_CHANGED -> "상태 변경";
      case SCHEDULE -> "일정";
    };
  }
}
