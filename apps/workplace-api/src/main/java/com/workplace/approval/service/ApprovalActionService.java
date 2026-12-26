package com.workplace.approval.service;

import static com.workplace.approval.domain.ApprovalActionRules.ALLOWED_KINDS;
import static com.workplace.approval.domain.ApprovalActionRules.COMMENT_REQUIRED;

import com.workplace.approval.domain.ApprovalActionRules;
import com.workplace.approval.domain.DocumentStatus;
import com.workplace.approval.domain.HistoryAction;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.domain.StepState;
import com.workplace.approval.dto.ActionRequest;
import com.workplace.approval.dto.ApprovalDocument;
import com.workplace.approval.dto.ApprovalDocument.LineStep;
import com.workplace.approval.exception.ApprovalForbiddenException;
import com.workplace.approval.exception.ApprovalStateException;
import com.workplace.approval.outbound.ApprovalChangeNotifier;
import com.workplace.approval.outbound.ApprovalNotifyKind;
import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.approval.repository.ApprovalDocumentRepository.DocumentRow;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 결재 문서 처리 서비스(WP-3190) — 상신된 문서의 승인·동의·반대·반려·보류(결재선 차례인 사람)와 회수·재기안(기안자). 규칙은 설계 「상태 전이」 표 그대로이고,
 * 거절 순서는 존재·열람(404) → 입력(400: version·의견) → 동작할 사람(403)·상태(409) → version 잠금(409) → 쓰기다. 동시 처리는 문서
 * 행의 version 조건 UPDATE 가 막는다 — 이긴 요청만 단계·이력을 쓴다(같은 트랜잭션).
 */
@Service
@RequiredArgsConstructor
public class ApprovalActionService {

  private final ApprovalDocumentRepository repository;
  private final ApprovalDocumentService documentService;
  private final ApprovalAttachmentService attachmentService;
  private final ApprovalNotifier notifier;
  private final ApprovalChangeNotifier changeNotifier;

  /**
   * 처리 한 건(APPROVE·AGREE·DISAGREE·REJECT·HOLD·WITHDRAW) — 처리 뒤 상세를 돌려준다. 처리마다 이력 한 줄(단계 순서·의견)을
   * 남긴다.
   */
  @Transactional
  public ApprovalDocument act(long userId, long id, HistoryAction action, ActionRequest req) {
    DocumentRow row = repository.requireVisible(id, userId);
    if (req == null || req.version() == null) {
      throw new IllegalArgumentException("version 이 필요합니다");
    }
    String comment = comment(req.comment());
    if (comment == null && COMMENT_REQUIRED.contains(action)) {
      throw new IllegalArgumentException("의견을 입력해 주세요");
    }
    if (action == HistoryAction.WITHDRAW) {
      withdraw(userId, row, req.version(), comment);
    } else if (ALLOWED_KINDS.containsKey(action)) {
      decide(userId, row, action, req.version(), comment);
    } else {
      throw new IllegalArgumentException("처리할 수 없는 동작입니다: " + action);
    }
    // 여기까지 왔으면 처리가 된 것 — 당사자의 열린 화면에 알린다(WP-3633). 거절(403·409)은 위에서 예외로 끝난다.
    changeNotifier.documentChanged(id, userId);
    return documentService.getDetail(userId, id);
  }

  /**
   * 재기안 — 반려·회수된 문서의 내용·결재선·첨부를 복사한 새 임시 저장(source_document_id = 원문서)을 만들고 상세를 돌려준다. 원문서는 그대로 두고
   * 이력에 REDRAFT 한 줄만 남긴다 — 원문서 행을 바꾸지 않으므로 version 을 받지 않는다. 한 문서의 재기안은 하나뿐이다: 원문서 행을 잠근 뒤 이미 재기안이
   * 있으면 409 — 두 번 누르거나 두 탭에서 보내도 같은 임시 저장이 여럿 생기지 않게(지운 재기안은 세지 않아 다시 할 수 있다).
   */
  @Transactional
  public ApprovalDocument redraft(long userId, long id) {
    DocumentRow row = repository.requireVisible(id, userId);
    if (row.drafterId() != userId) {
      throw new ApprovalForbiddenException();
    }
    if (row.status() != DocumentStatus.REJECTED && row.status() != DocumentStatus.WITHDRAWN) {
      throw new ApprovalStateException();
    }
    repository.lockRow(id);
    if (repository.hasRedraft(id)) {
      throw new ApprovalStateException();
    }
    long newId = repository.insertRedraft(row);
    // 결재선은 사람·종류·순서만 복사한다 — 상태·의견·처리 시각은 새 문서에서 처음부터.
    repository.replaceLine(newId, repository.findLineInputs(id));
    attachmentService.copy(id, newId, userId);
    repository.insertHistory(id, userId, HistoryAction.REDRAFT, null, null);
    return documentService.getDetail(userId, newId);
  }

  /** 결재선 차례인 사람의 처리 — 진행 중이 아니면 409, 차례가 아니거나 단계 종류에 맞지 않는 동작이면 403. */
  private void decide(
      long userId, DocumentRow row, HistoryAction action, int version, String comment) {
    long id = row.id();
    List<LineStep> line = repository.findLine(id);
    LineStep turn = ApprovalActionRules.turnStep(row.currentSeq(), line);
    if (row.status() != DocumentStatus.IN_PROGRESS || turn == null) {
      throw new ApprovalStateException();
    }
    int seq = turn.seq();
    if (turn.userId() != userId || !ALLOWED_KINDS.get(action).contains(turn.kind())) {
      throw new ApprovalForbiddenException();
    }
    repository.lockVersion(id, version);
    switch (action) {
      case APPROVE, AGREE -> {
        StepState done = action == HistoryAction.APPROVE ? StepState.APPROVED : StepState.AGREED;
        repository.decideStep(id, seq, done, comment);
        // 다음 차례 = seq 가 더 큰 첫 비참조 단계. 없으면 모든 결재·합의가 끝난 것.
        Optional<LineStep> next =
            line.stream().filter(s -> s.seq() > seq && s.kind() != StepKind.REFERENCE).findFirst();
        if (next.isPresent()) {
          repository.setStepState(id, next.get().seq(), StepState.CURRENT);
          repository.moveTurn(id, next.get().seq());
          notifier.turnStarted(id, row.drafterId(), userId, next.get().userId(), next.get().seq());
        } else {
          repository.finish(id, DocumentStatus.APPROVED);
          notifier.result(id, ApprovalNotifyKind.APPROVED, userId, row.drafterId());
        }
      }
      case DISAGREE -> {
        repository.decideStep(id, seq, StepState.DISAGREED, comment);
        repository.finish(id, DocumentStatus.REJECTED);
        notifier.result(id, ApprovalNotifyKind.REJECTED, userId, row.drafterId());
      }
      case REJECT -> {
        repository.decideStep(id, seq, StepState.REJECTED, comment);
        repository.finish(id, DocumentStatus.REJECTED);
        notifier.result(id, ApprovalNotifyKind.REJECTED, userId, row.drafterId());
      }
      // 보류는 상태·차례를 그대로 두고 표시만 — 같은 사람이 다시 승인·반려한다.
      case HOLD -> {
        repository.holdStep(id, seq, comment);
        notifier.result(id, ApprovalNotifyKind.HELD, userId, row.drafterId());
      }
      default -> throw new IllegalStateException("처리 동작이 아닙니다: " + action);
    }
    repository.insertHistory(id, userId, action, seq, comment);
  }

  /** 회수 — 기안자만(403), 진행 중이고 아직 아무도 승인·동의하지 않았을 때만(409). 차례 단계는 대기로 되돌린다. */
  private void withdraw(long userId, DocumentRow row, int version, String comment) {
    if (row.drafterId() != userId) {
      throw new ApprovalForbiddenException();
    }
    if (row.status() != DocumentStatus.IN_PROGRESS) {
      throw new ApprovalStateException();
    }
    long id = row.id();
    if (!ApprovalActionRules.canWithdraw(repository.findLine(id))) {
      throw new ApprovalStateException();
    }
    repository.lockVersion(id, version);
    if (row.currentSeq() != null) {
      // 끝난 문서에 「차례」가 남지 않게 — 내 차례 목록에서 빠진다.
      repository.setStepState(id, row.currentSeq(), StepState.WAITING); // held 도 함께 false 로 돌아간다
    }
    repository.finish(id, DocumentStatus.WITHDRAWN);
    repository.insertHistory(id, userId, HistoryAction.WITHDRAW, null, comment);
  }

  /** 의견 정리 — 앞뒤 공백을 지우고 비면 null(의견 없음). */
  private static String comment(String raw) {
    if (raw == null || raw.isBlank()) {
      return null;
    }
    return raw.strip();
  }
}
