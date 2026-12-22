package com.workplace.approval.domain;

import com.workplace.approval.dto.ApprovalDocument.LineStep;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;

/**
 * 결재 문서의 「누가 어떤 동작을 할 수 있나」 규칙(WP-3190) — 처리 서비스(act)의 검증과 상세의 myActions 가 같은 판정을 쓰도록 한 곳에 둔다. 규칙이
 * 두 벌이 되면 화면이 보여 준 버튼과 서버가 받아 주는 동작이 갈라지기 때문이다.
 */
public final class ApprovalActionRules {

  private ApprovalActionRules() {}

  /** 의견이 필수인 동작 — 반대·반려·보류는 왜 그랬는지 남겨야 기안자가 고칠 수 있다. */
  public static final Set<HistoryAction> COMMENT_REQUIRED =
      EnumSet.of(HistoryAction.DISAGREE, HistoryAction.REJECT, HistoryAction.HOLD);

  /** 차례 단계의 종류별로 할 수 있는 동작 — 승인·반려는 결재, 동의·반대는 합의, 보류는 둘 다(합의자의 부정은 반려가 아니라 반대). */
  public static final Map<HistoryAction, Set<StepKind>> ALLOWED_KINDS =
      Map.of(
          HistoryAction.APPROVE, EnumSet.of(StepKind.APPROVAL),
          HistoryAction.AGREE, EnumSet.of(StepKind.AGREEMENT),
          HistoryAction.DISAGREE, EnumSet.of(StepKind.AGREEMENT),
          HistoryAction.REJECT, EnumSet.of(StepKind.APPROVAL),
          HistoryAction.HOLD, EnumSet.of(StepKind.APPROVAL, StepKind.AGREEMENT));

  /** 차례인 사람에게 보여 줄 동작의 순서 — 긍정 결정, 부정 결정, 보류 순. */
  private static final List<HistoryAction> TURN_ORDER =
      List.of(
          HistoryAction.APPROVE,
          HistoryAction.AGREE,
          HistoryAction.REJECT,
          HistoryAction.DISAGREE,
          HistoryAction.HOLD);

  /** 회수 조건 — 아직 아무도 승인·동의하지 않았을 때만 거둘 수 있다(첫 승인 뒤에는 이미 일이 시작된 것). */
  public static boolean canWithdraw(List<LineStep> line) {
    return line.stream()
        .noneMatch(s -> s.state() == StepState.APPROVED || s.state() == StepState.AGREED);
  }

  /**
   * 지금 이 사람(userId)이 문서에서 할 수 있는 동작 이름 목록 — DRAFT 기안자는 EDIT·DELETE·SUBMIT(SUBMIT 은 양식이 켜져 있을 때만 —
   * 꺼진 양식은 상신이 400 이다), 차례인 결재자·합의자는 단계 종류에 맞는 처리 동작, 진행 중 기안자는 (회수 조건이 맞으면) WITHDRAW, 반려·회수된 문서의
   * 기안자는 (아직 재기안하지 않았으면) REDRAFT. 그 밖에는 빈 목록.
   *
   * @param formEnabled 임시 저장의 지금 양식이 켜져 있는가(DRAFT 에서만 쓴다)
   * @param redrafted 이 문서를 원문서로 둔 재기안이 이미 있는가 — 반려·회수 문서를 기안자가 볼 때만 부른다(조회가 드는 값이라 늦게 묻는다)
   */
  public static List<String> myActions(
      long userId,
      long drafterId,
      DocumentStatus status,
      Integer currentSeq,
      List<LineStep> line,
      boolean formEnabled,
      BooleanSupplier redrafted) {
    List<String> out = new ArrayList<>();
    if (status == DocumentStatus.DRAFT) {
      if (drafterId == userId) {
        out.addAll(List.of("EDIT", "DELETE"));
        if (formEnabled) {
          out.add("SUBMIT");
        }
      }
      return out;
    }
    if (status == DocumentStatus.IN_PROGRESS) {
      LineStep turn = turnStep(currentSeq, line);
      if (turn != null && turn.userId() == userId) {
        for (HistoryAction a : TURN_ORDER) {
          if (ALLOWED_KINDS.get(a).contains(turn.kind())) {
            out.add(a.name());
          }
        }
      }
      if (drafterId == userId && canWithdraw(line)) {
        out.add("WITHDRAW");
      }
    } else if ((status == DocumentStatus.REJECTED || status == DocumentStatus.WITHDRAWN)
        && drafterId == userId
        && !redrafted.getAsBoolean()) {
      out.add("REDRAFT");
    }
    return out;
  }

  /** 지금 차례 단계 — 차례가 없으면 null. */
  public static LineStep turnStep(Integer currentSeq, List<LineStep> line) {
    if (currentSeq == null) {
      return null;
    }
    return line.stream().filter(s -> s.seq() == currentSeq).findFirst().orElse(null);
  }
}
