package com.workplace.board.service;

import com.workplace.board.dto.PostDetail;
import com.workplace.board.exception.BoardFileNotFoundException;
import com.workplace.board.repository.BoardFileRepository;
import com.workplace.file.api.StagedFile;
import com.workplace.file.api.StagedFileClaimer;
import com.workplace.file.dto.StagedFileResponse;
import com.workplace.file.service.StagedUploadService;
import com.workplace.file.storage.FileStore;
import com.workplace.fileai.ExtractionProfile;
import com.workplace.fileai.dto.ExtractedTextSlice;
import com.workplace.fileai.inbound.FileExtractionRequestedEvent;
import com.workplace.fileai.service.ExtractedTextService;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/**
 * 게시글 첨부 — 임시 업로드, 글 저장 때의 연결·해제, 내려받기, 추출 글자·쪽 이미지 읽기(WP-3450). 임시 업로드는 다른 곳의 첨부와 같은 스테이징 파일이라, 글에
 * 붙이기 전에는 올린 사람만 쓸 수 있고 붙이지 않으면 만료 스윕이 지운다.
 */
@Service
public class BoardAttachmentService {

  /** 글 하나의 첨부 상한(설계). */
  private static final int MAX_ATTACHMENTS = 20;

  private final BoardFileRepository files;
  private final BoardPermissions permissions;
  private final StagedUploadService stagedUploadService;
  private final StagedFileClaimer stagedFileClaimer;
  private final FileStore fileStore;

  /** 글에 붙어 영구 파일이 될 때 글자 추출 요청을 낸다(WP-3450). */
  private final ApplicationEventPublisher eventPublisher;

  /** 추출 글자 구간 읽기(공용 fileai, WP-3450). */
  private final ExtractedTextService extractedText;

  /** 파일 하나 상한 — 다른 첨부와 같은 값(25MB). */
  private final long maxFileBytes;

  public BoardAttachmentService(
      BoardFileRepository files,
      BoardPermissions permissions,
      StagedUploadService stagedUploadService,
      StagedFileClaimer stagedFileClaimer,
      FileStore fileStore,
      ApplicationEventPublisher eventPublisher,
      ExtractedTextService extractedText,
      @Value("${workplace.storage.attachment.max-file-size-bytes:26214400}") long maxFileBytes) {
    this.files = files;
    this.permissions = permissions;
    this.stagedUploadService = stagedUploadService;
    this.stagedFileClaimer = stagedFileClaimer;
    this.fileStore = fileStore;
    this.eventPublisher = eventPublisher;
    this.extractedText = extractedText;
    this.maxFileBytes = maxFileBytes;
  }

  /**
   * 첨부로 쓸 파일 하나를 임시 저장한다. 쓰기가 아니라 읽기 권한으로 받는다 — 게시판이 관리자만 쓰도록 바뀌어도 글쓴이는 자기 글을 고치며 파일을 더할 수 있어야 한다.
   * 실제로 글에 붙는 것은 글 저장의 권한 확인을 통과한 뒤다.
   */
  public PostDetail.Attachment upload(long boardId, long userId, MultipartFile file) {
    permissions.requireRead(boardId, userId);
    if (file == null) {
      throw new IllegalArgumentException("첨부할 파일을 골라 주세요");
    }
    if (file.getSize() > maxFileBytes) {
      throw new IllegalArgumentException(
          "파일은 하나에 " + (maxFileBytes / (1024 * 1024)) + "MB까지 첨부할 수 있습니다");
    }
    StagedFileResponse staged = stagedUploadService.createFromMultipart(userId, file);
    return new PostDetail.Attachment(
        staged.fileId(), staged.name(), staged.mimeType(), staged.sizeBytes());
  }

  /** 저장 요청의 목록을 정리한다 — 중복은 접고, 빈 값과 상한 초과는 400. */
  static List<Long> normalize(List<Long> fileIds) {
    if (fileIds.stream().anyMatch(id -> id == null)) {
      throw new IllegalArgumentException("첨부 파일 id 에 빈 값이 있어요.");
    }
    List<Long> distinct = fileIds.stream().distinct().toList();
    if (distinct.size() > MAX_ATTACHMENTS) {
      throw new IllegalArgumentException("첨부는 " + MAX_ATTACHMENTS + "개까지 할 수 있습니다");
    }
    return distinct;
  }

  /**
   * 글의 첨부를 요청한 목록·순서로 맞춘다. 새로 들어온 것만 클레임하므로(내가 올린 임시 파일이어야 한다, 아니면 400) 관리자가 남의 글을 고쳐도 글쓴이의 첨부는
   * 남는다. 빠진 파일은 만료시킨다. 인가하지 않는다 — 글 쓰기·고치기의 확인을 통과한 같은 트랜잭션에서 부른다.
   */
  @Transactional
  public void sync(long postId, long callerId, List<Long> fileIds) {
    List<Long> wanted = normalize(fileIds);
    List<Long> current = files.attachmentIds(postId);
    List<Long> added = new ArrayList<>(wanted);
    added.removeAll(current);
    List<StagedFile> claimed =
        stagedFileClaimer.claim(callerId, added, StagedFileClaimer.Retention.PERMANENT);
    List<Long> removed = new ArrayList<>(current);
    removed.removeAll(wanted);
    files.removeAttachments(removed);
    files.saveAttachments(postId, wanted, callerId);
    // WP-3450: 새로 붙은 파일만 추출을 요청한다 — 이미 붙어 있던 것은 다시 뽑지 않고, 임시 업로드만 하고 버린 파일은 여기 오지 않는다. 글 저장과 같은
    // 트랜잭션이라 추출 행도 함께 커밋·롤백된다.
    for (StagedFile f : claimed) {
      eventPublisher.publishEvent(
          FileExtractionRequestedEvent.of(f.fileId(), f.mimeType(), ExtractionProfile.TEXT_ONLY));
    }
  }

  /** 내려받을 첨부 — 글이 없으면 404, 읽을 수 없으면 403, 그 글에 붙은 파일이 아니면 404. */
  @Transactional(readOnly = true)
  public BoardFileContent load(long userId, long postId, long fileId) {
    return BoardFileContent.of(fileId, findReadable(userId, postId, fileId), fileStore);
  }

  /** 첨부의 추출 글자 구간(WP-3450). 가드는 내려받기와 같고, 상태·사유·자르기는 fileai 공용 서비스가 맡는다. */
  @Transactional(readOnly = true)
  public ExtractedTextSlice readText(long userId, long postId, long fileId, int offset, int limit) {
    findReadable(userId, postId, fileId);
    return extractedText.read(fileId, offset, limit);
  }

  /** 쪽 이미지로 볼 파일 id 확인(WP-3450) — 가드만 거치고, 렌더는 이 트랜잭션이 끝난 뒤 컨트롤러가 연다(워커 호출 동안 커넥션을 잡지 않게). */
  @Transactional(readOnly = true)
  public long resolveViewFileId(long userId, long postId, long fileId) {
    findReadable(userId, postId, fileId);
    return fileId;
  }

  /**
   * 내려받기·글자·쪽 이미지가 함께 쓰는 첨부 가드(WP-3450) — 경로마다 거절 범위가 갈라지지 않게 한 곳에 둔다. 글이 없으면 404, 읽을 수 없으면 403, 그
   * 글에 붙은 파일이 아니면(다른 글의 것·뺀 것) 404.
   */
  private BoardFileRepository.StoredFile findReadable(long userId, long postId, long fileId) {
    permissions.requireReadablePost(postId, userId);
    return files.findAttachment(postId, fileId).orElseThrow(BoardFileNotFoundException::new);
  }
}
