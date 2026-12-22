package com.workplace.board.service;

import com.workplace.board.dto.MentionCandidate;
import com.workplace.board.dto.PersonRef;
import com.workplace.board.dto.PostDetail;
import com.workplace.board.dto.PostRow;
import com.workplace.board.dto.SavePostRequest;
import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.exception.BoardNotFoundException;
import com.workplace.board.exception.BoardPostConflictException;
import com.workplace.board.exception.BoardPostNotFoundException;
import com.workplace.board.outbound.BoardPostCreatedEvent;
import com.workplace.board.repository.BoardFileRepository;
import com.workplace.board.repository.BoardPostRepository;
import com.workplace.board.repository.BoardRepository;
import com.workplace.board.repository.BoardRow;
import com.workplace.board.repository.PersonRefs;
import com.workplace.board.service.BoardPermissions.ReadablePost;
import com.workplace.global.dto.MentionResponse;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.service.UserMentionHydrator;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.MentionParser;
import java.time.OffsetDateTime;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 게시글 목록·상세·쓰기·고치기·지우기·조회수·북마크. 없는 글은 404, 있는데 읽을 수 없는 게시판의 글은 403 이며 게시판 권한은 {@link
 * BoardPermissions} 를 거친다.
 */
@Service
@RequiredArgsConstructor
public class BoardPostService {

  /** 한 쪽의 최대 크기 — 넘게 요청하면 줄인다. */
  private static final int MAX_SIZE = 50;

  private final BoardPostRepository posts;
  private final BoardRepository boards;
  private final PersonRefs people;
  private final BoardPermissions permissions;
  private final UserMentionHydrator mentionHydrator;
  private final MembershipGuard membershipGuard;
  private final BoardFileRepository files;
  private final BoardAttachmentService attachments;
  private final BoardImageService images;
  private final ApplicationEventPublisher events;

  /** 게시판의 글 목록(읽기 권한). */
  @Transactional(readOnly = true)
  public PageResponse<PostRow> list(long boardId, long userId, String q, int page, int size) {
    permissions.requireRead(boardId, userId);
    int p = page(page);
    int s = size(size);
    return response(posts.findByBoard(boardId, q, userId, (long) p * s, s), p, s);
  }

  /** 읽을 수 있는 모든 게시판의 최근 글. */
  @Transactional(readOnly = true)
  public PageResponse<PostRow> recent(long userId, int page, int size) {
    int p = page(page);
    int s = size(size);
    boolean hasManage = permissions.hasManagePermission(userId);
    return response(posts.findRecent(userId, hasManage, (long) p * s, s), p, s);
  }

  /** 내가 담은 글. */
  @Transactional(readOnly = true)
  public PageResponse<PostRow> bookmarks(long userId, int page, int size) {
    int p = page(page);
    int s = size(size);
    boolean hasManage = permissions.hasManagePermission(userId);
    return response(posts.findBookmarked(userId, hasManage, (long) p * s, s), p, s);
  }

  /** 글 상세 — 조회수는 바꾸지 않는다. */
  @Transactional(readOnly = true)
  public PostDetail get(long postId, long userId) {
    return detail(postId, permissions.requireReadablePost(postId, userId).board(), userId);
  }

  /** 링크 카드 칸(WP-3168). */
  public record PostLink(
      String title, String boardName, String authorName, OffsetDateTime createdAt) {}

  /** 앱 링크 카드 — 읽기 권한은 상세와 같지만, 읽을 수 없는 글도 없는 글처럼 404 로 돌려 제목이 새지 않게 한다. 조회수는 바꾸지 않는다. */
  @Transactional(readOnly = true)
  public PostLink linkCard(long postId, long userId) {
    BoardPostRepository.LinkRow r =
        posts
            .findReadableLink(postId, userId, permissions.hasManagePermission(userId))
            .orElseThrow(BoardPostNotFoundException::new);
    PersonRef author =
        PersonRefs.of(people.byIds(Collections.singletonList(r.authorId())), r.authorId());
    return new PostLink(r.title(), r.boardName(), author.name(), r.createdAt());
  }

  /** 글쓰기(쓰기 권한) — 번호 뽑기와 INSERT 가 한 트랜잭션이라 번호가 겹치지 않는다. */
  @Transactional
  public PostDetail create(long boardId, long callerId, SavePostRequest request) {
    BoardRow board = permissions.requireWrite(boardId, callerId);
    int postNo = posts.nextPostNo(boardId).orElseThrow(BoardNotFoundException::new);
    long postId = posts.insert(boardId, postNo, request.title(), request.body(), callerId);
    if (request.attachmentFileIds() != null) {
      attachments.sync(postId, callerId, request.attachmentFileIds());
    }
    images.sync(boardId, postId, callerId, request.body());
    announce(boardId, postId, callerId);
    return detail(postId, board, callerId);
  }

  /** 새 글 알림 이벤트 — 받을 사람이 없으면 내지 않는다. 글을 고칠 때는 알리지 않는다. */
  private void announce(long boardId, long postId, long authorId) {
    List<Long> recipients = posts.newPostRecipients(boardId, authorId);
    if (recipients.isEmpty()) return;
    events.publishEvent(
        new BoardPostCreatedEvent(TenantContext.require(), boardId, postId, authorId, recipients));
  }

  /**
   * 글 고치기 — 화면이 읽은 버전이 지금과 같을 때만. 글 행을 잠근 뒤 버전부터 보므로, 거절되는 저장은 파일을 건드리지 않는다. 제목·본문·첨부가 하나도 안 바뀌면
   * 버전·수정 시각·「수정됨」을 그대로 둔다.
   */
  @Transactional
  public PostDetail update(long postId, long userId, SavePostRequest request) {
    ReadablePost access = editable(postId, userId);
    if (request.version() == null) {
      throw new IllegalArgumentException("글 버전이 필요합니다");
    }
    boards.lockForPostWrite(access.board().id());
    // 권한을 확인한 뒤 지워졌으면 충돌이 아니라 없음이다.
    BoardPostRepository.Content before =
        posts.lockContent(postId).orElseThrow(BoardPostNotFoundException::new);
    if (before.version() != request.version()) {
      throw new BoardPostConflictException();
    }
    List<Long> current = files.attachmentIds(postId);
    List<Long> wanted =
        request.attachmentFileIds() == null
            ? current
            : BoardAttachmentService.normalize(request.attachmentFileIds());
    if (before.title().equals(request.title())
        && before.body().equals(request.body())
        && current.equals(wanted)) {
      return detail(postId, access.board(), userId);
    }
    if (!posts.updateIfVersion(postId, request.version(), request.title(), request.body())) {
      throw new BoardPostConflictException();
    }
    // 제목·본문만 바뀐 저장은 첨부를 다시 쓰지 않는다.
    if (!current.equals(wanted)) {
      attachments.sync(postId, userId, wanted);
    }
    images.sync(access.board().id(), postId, userId, request.body());
    return detail(postId, access.board(), userId);
  }

  /** 글 지우기 — 파일에 만료를 먼저 건다(정션이 CASCADE 로 사라지면 파일을 찾을 길이 없다). */
  @Transactional
  public void delete(long postId, long userId) {
    ReadablePost access = editable(postId, userId);
    boards.lockForPostWrite(access.board().id());
    posts.lockContent(postId).orElseThrow(BoardPostNotFoundException::new);
    images.handOverBeforeDelete(access.board().id(), postId);
    files.expireFilesOfPost(postId);
    posts.delete(postId);
  }

  /** 상세를 열 때 화면이 한 번 부르는 조회수 올리기. */
  @Transactional
  public void view(long postId, long userId) {
    permissions.requireReadablePost(postId, userId);
    posts.incrementViews(postId);
  }

  /** 북마크(멱등). */
  @Transactional
  public void bookmark(long postId, long userId) {
    permissions.requireReadablePost(postId, userId);
    posts.bookmark(postId, userId);
  }

  /** 북마크 빼기(멱등). */
  @Transactional
  public void unbookmark(long postId, long userId) {
    permissions.requireReadablePost(postId, userId);
    posts.unbookmark(postId, userId);
  }

  /** 본문 멘션 후보(쓰기 권한) — 새 글 알림의 후보와 같다(범위 밖 게시판 관리자 포함). 글을 읽을 수 없는 범위 밖 사람과 AI 는 넣지 않는다. */
  @Transactional(readOnly = true)
  public List<MentionCandidate> mentionCandidates(long boardId, long userId) {
    permissions.requireWrite(boardId, userId);
    return posts.mentionCandidates(boardId);
  }

  /** 고치거나 지울 수 있는 글 — 읽을 수 있는 글쓴이이거나 게시판 관리 권한. */
  private ReadablePost editable(long postId, long userId) {
    ReadablePost access = permissions.requireReadablePost(postId, userId);
    if (!canEdit(access.post().authorId(), access.board(), userId)) {
      throw new BoardForbiddenException();
    }
    return access;
  }

  /** 읽기를 이미 통과한 사람 기준 — 글쓴이이거나 게시판 관리 권한. */
  private static boolean canEdit(Long authorId, BoardRow board, long userId) {
    return board.canManage() || Objects.equals(authorId, userId);
  }

  private static int page(int page) {
    return Math.max(page, 0);
  }

  private static int size(int size) {
    return Math.max(1, Math.min(size, MAX_SIZE));
  }

  /** 한 쪽의 글쓴이를 한 번에 읽어 붙인다. */
  private PageResponse<PostRow> response(BoardPostRepository.Slice slice, int page, int size) {
    Map<Long, PersonRef> authors =
        people.byIds(slice.rows().stream().map(BoardPostRepository.ListRow::authorId).toList());
    List<PostRow> rows =
        slice.rows().stream().map(r -> row(r, PersonRefs.of(authors, r.authorId()))).toList();
    return new PageResponse<>(
        rows, page, size, slice.total(), (int) Math.ceil((double) slice.total() / size));
  }

  /** 목록 한 줄의 응답. */
  private static PostRow row(BoardPostRepository.ListRow r, PersonRef author) {
    BoardPostExcerpt.Excerpt excerpt = BoardPostExcerpt.of(r.boardId(), r.bodyHead());
    return new PostRow(
        r.id(),
        r.boardId(),
        r.boardName(),
        r.postNo(),
        r.title(),
        author,
        r.createdAt(),
        r.viewCount(),
        r.commentCount(),
        r.hasAttachment(),
        r.bookmarked(),
        excerpt.summary(),
        excerpt.coverImageUrl());
  }

  private PostDetail detail(long postId, BoardRow board, long userId) {
    BoardPostRepository.DetailRow found =
        posts.findDetail(postId, userId).orElseThrow(BoardPostNotFoundException::new);
    BoardPostRepository.ListRow r = found.row();
    PersonRef author =
        PersonRefs.of(people.byIds(Collections.singletonList(r.authorId())), r.authorId());
    return new PostDetail(
        r.id(),
        r.boardId(),
        r.boardName(),
        r.postNo(),
        r.title(),
        author,
        r.createdAt(),
        r.viewCount(),
        r.commentCount(),
        r.hasAttachment(),
        r.bookmarked(),
        found.body(),
        mentions(found.body()),
        files.attachments(postId),
        found.version(),
        found.updatedAt(),
        found.edited(),
        canEdit(r.authorId(), board, userId),
        board.commentsEnabled(),
        new PostDetail.BoardRef(board.id(), board.name(), board.scope(), board.departmentName()));
  }

  /** 본문 멘션 토큰의 사용자. 토큰은 누구나 쓸 수 있고 사용자 표는 워크스페이스를 가리지 않으므로, 이 워크스페이스 구성원(정지 포함)만 싣는다. */
  private List<MentionResponse> mentions(String body) {
    List<Long> ids = MentionParser.parse(body);
    if (ids.isEmpty()) {
      return List.of();
    }
    var foreign = new HashSet<>(membershipGuard.nonMemberUserIds(ids));
    return mentionHydrator.asMentionResponses(
        ids.stream().filter(id -> !foreign.contains(id)).toList());
  }
}
