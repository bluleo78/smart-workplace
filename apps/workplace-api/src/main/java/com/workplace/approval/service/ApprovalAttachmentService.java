package com.workplace.approval.service;

import com.workplace.approval.exception.ApprovalAttachmentNotFoundException;
import com.workplace.approval.repository.ApprovalAttachmentRepository;
import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.global.share.AttachmentFilePort;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/**
 * 결재 문서 첨부(WP-3193) — 임시 업로드, 임시 저장·상신 때의 연결·해제, 재기안 복사, 내려받기. 연결·해제는 인가하지 않는다 — 문서 쓰기의 확인(기안자·
 * DRAFT·version)을 통과한 같은 트랜잭션에서 부른다. 그래서 상신된 문서의 첨부는 바뀌지 않는다.
 */
@Service
@RequiredArgsConstructor
public class ApprovalAttachmentService {

  /** 문서 하나의 첨부 상한(설계). */
  private static final int MAX_ATTACHMENTS = 20;

  private final ApprovalAttachmentRepository repository;
  private final ApprovalDocumentRepository documentRepository;
  private final AttachmentFilePort files;

  /** 첨부로 쓸 파일 하나를 임시 저장한다 — 문서에 붙기 전에는 올린 사람만 쓸 수 있다. */
  public AttachmentFilePort.Attachment upload(long userId, MultipartFile file) {
    return files.stage(userId, file);
  }

  /**
   * 문서의 첨부를 요청한 목록·순서로 맞춘다(null 이면 그대로, 중복은 접음). 새로 들어온 것만 클레임하고(내가 올린 임시 파일이 아니면 400) 빠진 파일은
   * 만료시킨다.
   */
  @Transactional
  public void sync(long documentId, long userId, List<Long> fileIds) {
    if (fileIds == null) {
      return;
    }
    List<Long> wanted = normalize(fileIds);
    List<Long> current = repository.fileIds(documentId);
    // 화면은 저장할 때마다 목록을 보낸다 — 그대로면 행을 다시 쓰지 않는다.
    if (wanted.equals(current)) {
      return;
    }
    List<Long> added = new ArrayList<>(wanted);
    added.removeAll(current);
    files.claim(userId, added);
    List<Long> removed = new ArrayList<>(current);
    removed.removeAll(wanted);
    files.expire(removed);
    repository.remove(removed);
    repository.save(documentId, wanted, userId);
  }

  /** 재기안 — 원문서 첨부를 새 파일로 복사해 붙인다. 파일을 나눠 쓰면 새 임시 저장에서 빼거나 지울 때 원문서 첨부까지 만료된다. */
  // 첫 복사에서 잡은 테넌트 용량 잠금을 커밋까지 쥔다 — 최대 20개·500MB 를 복사하는 동안 같은 테넌트의 다른 업로드는 기다린다.
  @Transactional
  public void copy(long sourceDocumentId, long documentId, long userId) {
    List<Long> copies =
        repository.fileIds(sourceDocumentId).stream()
            .map(fileId -> files.copyOwned(userId, fileId))
            .toList();
    files.claim(userId, copies);
    repository.save(documentId, copies, userId);
  }

  /** 문서를 지우기 전에 — 첨부 파일을 지금 만료시킨다(정션 행은 문서 FK CASCADE 로 지워진다). */
  @Transactional
  public void expireAll(long documentId) {
    files.expire(repository.fileIds(documentId));
  }

  /** 내려받을 첨부 — 문서를 볼 수 없으면 404, 그 문서에 붙은 파일이 아니어도 404. */
  @Transactional(readOnly = true)
  public AttachmentFilePort.Content load(long userId, long documentId, long fileId) {
    documentRepository.requireVisible(documentId, userId);
    if (!repository.exists(documentId, fileId)) {
      throw new ApprovalAttachmentNotFoundException();
    }
    return files.load(fileId);
  }

  /** 저장 요청의 목록을 정리한다 — 중복은 접고, 빈 값과 상한 초과는 400. */
  private static List<Long> normalize(List<Long> fileIds) {
    if (fileIds.stream().anyMatch(id -> id == null)) {
      throw new IllegalArgumentException("첨부 파일 id 에 빈 값이 있어요.");
    }
    List<Long> distinct = fileIds.stream().distinct().toList();
    if (distinct.size() > MAX_ATTACHMENTS) {
      throw new IllegalArgumentException("첨부는 " + MAX_ATTACHMENTS + "개까지 할 수 있습니다");
    }
    return distinct;
  }
}
