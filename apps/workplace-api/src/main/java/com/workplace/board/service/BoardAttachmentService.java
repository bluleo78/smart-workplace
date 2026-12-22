package com.workplace.board.service;

import com.workplace.board.dto.PostDetail;
import com.workplace.board.exception.BoardFileNotFoundException;
import com.workplace.board.repository.BoardFileRepository;
import com.workplace.file.api.StagedFileClaimer;
import com.workplace.file.dto.StagedFileResponse;
import com.workplace.file.service.StagedUploadService;
import com.workplace.file.storage.FileStore;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/**
 * 게시글 첨부 — 임시 업로드, 글 저장 때의 연결·해제, 내려받기. 임시 업로드는 다른 곳의 첨부와 같은 스테이징 파일이라, 글에 붙이기 전에는 올린 사람만 쓸 수 있고
 * 붙이지 않으면 만료 스윕이 지운다.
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

  /** 파일 하나 상한 — 다른 첨부와 같은 값(25MB). */
  private final long maxFileBytes;

  public BoardAttachmentService(
      BoardFileRepository files,
      BoardPermissions permissions,
      StagedUploadService stagedUploadService,
      StagedFileClaimer stagedFileClaimer,
      FileStore fileStore,
      @Value("${workplace.storage.attachment.max-file-size-bytes:26214400}") long maxFileBytes) {
    this.files = files;
    this.permissions = permissions;
    this.stagedUploadService = stagedUploadService;
    this.stagedFileClaimer = stagedFileClaimer;
    this.fileStore = fileStore;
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
    stagedFileClaimer.claim(callerId, added, StagedFileClaimer.Retention.PERMANENT);
    List<Long> removed = new ArrayList<>(current);
    removed.removeAll(wanted);
    files.removeAttachments(removed);
    files.saveAttachments(postId, wanted, callerId);
  }

  /** 내려받을 첨부 — 글이 없으면 404, 읽을 수 없으면 403, 그 글에 붙은 파일이 아니면 404. */
  @Transactional(readOnly = true)
  public BoardFileContent load(long userId, long postId, long fileId) {
    permissions.requireReadablePost(postId, userId);
    return BoardFileContent.of(
        fileId,
        files.findAttachment(postId, fileId).orElseThrow(BoardFileNotFoundException::new),
        fileStore);
  }
}
