package com.workplace.board.service;

import com.workplace.board.dto.BoardImageResponse;
import com.workplace.board.dto.SavePostRequest;
import com.workplace.board.exception.BoardFileNotFoundException;
import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.exception.BoardImageLimitException;
import com.workplace.board.exception.BoardNotFoundException;
import com.workplace.board.repository.BoardFileRepository;
import com.workplace.board.repository.BoardRepository;
import com.workplace.file.api.ImageSniffer;
import com.workplace.file.api.StagedFile;
import com.workplace.file.api.StagedFileClaimer;
import com.workplace.file.api.StagedFilePlaceholders;
import com.workplace.file.api.StorageQuotaGuard;
import com.workplace.file.exception.FileBlobMissingException;
import com.workplace.file.exception.StagedFileUnusableException;
import com.workplace.file.storage.FilePathBuilder;
import com.workplace.file.storage.FileStore;
import com.workplace.file.storage.StorageDomain;
import com.workplace.global.util.SafeFileNames;
import java.time.OffsetDateTime;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

/**
 * 게시글 본문 그림 — 올리기, 새 글 본문의 파일 자리표시 넘겨받기, 글 저장 때의 연결, 보여 주기. 올리면 임시(만료 있음)이고, 본문이 가리키는 채로 저장되면 영구가
 * 되며, 본문에서 빠지면 행을 둔 채 유예 만료를 건다(되돌려 저장하면 풀린다). 같은 게시판의 다른 글이 아직 가리키는 그림은 만료시키지 않고 그 글로 넘긴다. 제한은 이슈
 * 본문 그림과 같다.
 */
@Service
@RequiredArgsConstructor
public class BoardImageService {

  /** 본문의 그림 주소 — group(1)=게시판, group(2)=파일. 화면이 쓰는 {@link #urlOf} 와 짝이다. */
  static final Pattern REF =
      Pattern.compile("/api/v1/boards/(\\d{1,18})/images/(\\d{1,18})(?!\\d)");

  private final BoardRepository boards;
  private final BoardFileRepository files;
  private final BoardPermissions permissions;
  private final FilePathBuilder pathBuilder;
  private final FileStore fileStore;
  private final StorageQuotaGuard quotaGuard;
  private final StagedFileClaimer stagedFileClaimer;

  @Value("${workplace.storage.board-image.max-file-size-bytes:10485760}")
  private long maxFileSizeBytes;

  @Value("${workplace.storage.board-image.max-pending-per-user:50}")
  private int maxPendingPerUser;

  /** 본문에서 빠진 그림을 지우기까지의 유예 — 되돌리기·다시 넣기 여유. */
  @Value("${workplace.storage.board-image.demote-grace-hours:168}")
  private int demoteGraceHours;

  /** 저장하지 않은 업로드의 수명. */
  @Value("${workplace.storage.attachment.temp-expiry-hours:24}")
  private int tempExpiryHours;

  /** 올리기(쓰기 권한) — 형식은 브라우저가 준 값이 아니라 매직바이트로 판정한다. */
  @Transactional
  public BoardImageResponse upload(long boardId, long callerId, MultipartFile file) {
    permissions.requireWrite(boardId, callerId);
    if (file == null || file.isEmpty()) {
      throw new IllegalArgumentException("빈 파일입니다.");
    }
    if (file.getSize() > maxFileSizeBytes) {
      throw new IllegalArgumentException(
          "이미지는 " + maxFileSizeBytes / (1024 * 1024) + "MB 까지 올릴 수 있습니다.");
    }
    String mime =
        ImageSniffer.detectUpload(file)
            .orElseThrow(() -> new IllegalArgumentException("PNG·JPEG·GIF·WebP 이미지만 올릴 수 있습니다."));
    // 저장 없이 올리기만 반복하는 남용을 막는다 — 글을 저장하거나 만료되면 풀린다.
    if (files.countPendingImages(boardId, callerId) >= maxPendingPerUser) {
      throw new BoardImageLimitException();
    }
    quotaGuard.assertWithinQuotaLocked(file.getSize());

    String name = SafeFileNames.sanitize(file.getOriginalFilename(), "image");
    String relativePath = pathBuilder.build(StorageDomain.BOARD, name);
    fileStore.store(relativePath, file);
    fileStore.deleteOnRollback(relativePath);
    // 권한을 확인한 뒤 게시판이 지워지면 그림 행의 외래 키가 깨진다 — 삭제와 줄을 세우고, 이미 지워졌으면 404. 용량 잠금과 파일
    // 쓰기를 기다리는 동안 설정 저장까지 막지 않게 행을 넣기 직전에 잡는다.
    if (!boards.lockAgainstDelete(boardId)) {
      throw new BoardNotFoundException();
    }
    long fileId =
        files.insertPendingImage(
            boardId,
            callerId,
            new BoardFileRepository.StoredFile(name, mime, file.getSize(), relativePath),
            OffsetDateTime.now().plusHours(tempExpiryHours));
    return new BoardImageResponse(fileId, urlOf(boardId, fileId), name);
  }

  /**
   * 보여 주기. 게시판을 읽을 수 없으면 403(그림이 있는지 드러나지 않게 먼저 본다), 이 게시판의 그림이 아니면 404. 아직 글에 묶이지 않은 그림은 올린 사람만
   * 본다(403) — id 를 추측해 남의 작성 중 그림을 보지 못하게.
   */
  @Transactional(readOnly = true)
  public BoardFileContent load(long boardId, long userId, long fileId) {
    permissions.requireRead(boardId, userId);
    BoardFileRepository.Image image =
        files
            .findImage(fileId)
            .filter(found -> found.boardId() == boardId)
            .orElseThrow(BoardFileNotFoundException::new);
    if (image.postId() == null && !Objects.equals(image.uploadedBy(), userId)) {
      throw new BoardForbiddenException();
    }
    return BoardFileContent.of(fileId, image.file(), fileStore);
  }

  /** 자리표시를 그림 주소로 바꾼 본문. fileIds 는 본문 그림이 된 파일 — 첨부 목록에서 뺀다. */
  public record AdoptedBody(String body, Set<Long> fileIds) {}

  /**
   * 새 글 본문의 코드 밖 자리표시(``![설명](file:N)``·``[이름](file:N)``)를 게시판 그림으로 넘겨받고 주소로 바꾼다(WP-3447) — 외부 AI 는
   * 바이트를 본문에 넣을 수 없다. 파일은 호출한 사람 기준으로 확인한다(지정한 작성자가 아니다). 만료는 이어지는 {@link #sync} 가 푼다. 자리표시가 없으면
   * 원문과 빈 집합. 인가하지 않는다 — 글 쓰기의 확인을 통과한 같은 트랜잭션에서 부르며, 거절되면 함께 되돌아간다.
   */
  @Transactional
  public AdoptedBody adoptPlaceholders(long boardId, long callerId, String body) {
    List<StagedFilePlaceholders.Placeholder> found = StagedFilePlaceholders.find(body);
    if (found.isEmpty()) {
      return new AdoptedBody(body, Collections.emptySet());
    }
    Set<Long> ids = StagedFilePlaceholders.fileIds(found, BoardImageService::unusable);
    for (StagedFile f : claim(callerId, List.copyOf(ids))) {
      adopt(boardId, callerId, f);
    }
    String resolved =
        StagedFilePlaceholders.replace(
            body,
            found,
            // 링크 꼴도 그림으로 넣는다 — 그림 주소는 인증 헤더가 있어야 열려 링크로는 쓸 수 없다.
            p -> "![" + p.alt() + "](" + urlOf(boardId, Long.parseLong(p.rawId())) + ")");
    // 주소가 자리표시보다 길어 요청 검증을 지난 본문이 상한을 넘을 수 있다.
    if (resolved.length() > SavePostRequest.BODY_MAX) {
      throw new IllegalArgumentException(
          String.format(
              Locale.ROOT,
              "파일 자리표시를 그림 주소로 바꾸면 본문이 %,d자를 넘습니다. 본문을 줄여 주세요",
              SavePostRequest.BODY_MAX));
    }
    return new AdoptedBody(resolved, Collections.unmodifiableSet(ids));
  }

  /** 내가 올린 살아 있는 임시 파일인지 확인한다. 번호는 호출자가 본문에 직접 적은 값이라 알려 주되, 없는·남의·만료·쓴 파일은 가르지 않는다. */
  private List<StagedFile> claim(long callerId, List<Long> ids) {
    try {
      return stagedFileClaimer.claim(callerId, ids, StagedFileClaimer.Retention.KEEP_TEMPORARY);
    } catch (StagedFileUnusableException e) {
      throw unusable(String.valueOf(e.fileId()));
    }
  }

  private static IllegalArgumentException unusable(String id) {
    return new IllegalArgumentException(
        "본문의 file:" + id + " 은 넣을 수 없습니다 — 내가 올렸고 아직 쓰지 않은, 24시간이 지나지 않은 파일만 됩니다. 파일을 다시 올려 주세요");
  }

  /** 파일 하나를 게시판 그림으로 — 올리기({@link #upload})와 같은 판정(매직바이트)·상한을 쓴다. */
  private void adopt(long boardId, long callerId, StagedFile f) {
    String label = "본문의 file:" + f.fileId() + "(" + f.originalName() + ")";
    if (!fileStore.exists(f.storagePath())) {
      throw new FileBlobMissingException(f.fileId());
    }
    String mime =
        ImageSniffer.detectFile(fileStore.resolve(f.storagePath()))
            .orElseThrow(
                () ->
                    new IllegalArgumentException(
                        label
                            + " 은 그림이 아닙니다 — PNG·JPEG·GIF·WebP 만 본문에 넣을 수 있습니다. 다른 파일은 첨부(fileIds)로"
                            + " 넣어 주세요"));
    if (f.sizeBytes() > maxFileSizeBytes) {
      throw new IllegalArgumentException(
          label + " 그림은 " + maxFileSizeBytes / (1024 * 1024) + "MB까지 넣을 수 있습니다");
    }
    files.adoptStagedImage(boardId, callerId, f.fileId(), mime);
  }

  /**
   * 저장한 본문에 맞춰 그림 연결을 맞춘다. 다른 게시판·남의 미연결·다른 글이 쓰는 그림 id 를 적어도 건너뛸 뿐 저장은 실패시키지 않는다. 인가하지 않는다 — 글 쓰기·
   * 고치기의 확인을 통과한 같은 트랜잭션에서 부른다.
   */
  @Transactional
  public void sync(long boardId, long postId, long callerId, String savedBody) {
    Set<Long> referenced = idsIn(boardId, savedBody);
    files.bindImages(boardId, postId, callerId, referenced);
    handOver(boardId, postId, referenced);
    files.expireImagesExcept(postId, referenced, OffsetDateTime.now().plusHours(demoteGraceHours));
  }

  /**
   * 글을 지우기 전에 — 다른 글이 아직 쓰는 그림을 그 글로 넘긴다. 남은 것은 호출부가 만료시킨다(매핑 행이 CASCADE 로 사라지면 그림을 내려 줄 수 없으므로 순서를
   * 지킨다). 게시판 행을 잠근 트랜잭션에서 부른다.
   */
  @Transactional
  public void handOverBeforeDelete(long boardId, long postId) {
    handOver(boardId, postId, Set.of());
  }

  /** 이 글의 그림 중 kept 에 없는 것을, 같은 게시판에서 그 그림을 가리키는 가장 오래된 글로 넘긴다. */
  private void handOver(long boardId, long postId, Set<Long> kept) {
    for (long fileId : files.imageIds(postId)) {
      if (kept.contains(fileId)) continue;
      files
          .oldestOtherPostMatching(boardId, postId, refRegex(boardId, fileId))
          .ifPresent(other -> files.moveImage(fileId, other));
    }
  }

  /** 본문(SQL 정규식)이 이 그림을 가리키는가 — {@link #REF} 처럼 id 뒤에 숫자가 더 이어지면 다른 그림이다. */
  private static String refRegex(long boardId, long fileId) {
    return "/api/v1/boards/0*" + boardId + "/images/0*" + fileId + "([^0-9]|$)";
  }

  private static String urlOf(long boardId, long fileId) {
    return "/api/v1/boards/" + boardId + "/images/" + fileId;
  }

  /** 본문이 가리키는 이 게시판의 그림 id. */
  private static Set<Long> idsIn(long boardId, String body) {
    Set<Long> ids = new LinkedHashSet<>();
    Matcher matcher = REF.matcher(body);
    while (matcher.find()) {
      if (Long.parseLong(matcher.group(1)) == boardId) {
        ids.add(Long.parseLong(matcher.group(2)));
      }
    }
    return ids;
  }
}
