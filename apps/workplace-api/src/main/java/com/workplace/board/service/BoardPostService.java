package com.workplace.board.service;

import com.workplace.board.dto.MatchedAttachment;
import com.workplace.board.dto.MentionCandidate;
import com.workplace.board.dto.PersonRef;
import com.workplace.board.dto.PostDetail;
import com.workplace.board.dto.PostNotice;
import com.workplace.board.dto.PostRow;
import com.workplace.board.dto.SavePostRequest;
import com.workplace.board.exception.BoardAuthorshipForbiddenException;
import com.workplace.board.exception.BoardDraftGoneException;
import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.exception.BoardNotFoundException;
import com.workplace.board.exception.BoardPostConflictException;
import com.workplace.board.exception.BoardPostNotFoundException;
import com.workplace.board.outbound.BoardChangeNotifier;
import com.workplace.board.outbound.BoardPostCreatedEvent;
import com.workplace.board.repository.BoardConfirmationRepository;
import com.workplace.board.repository.BoardFileRepository;
import com.workplace.board.repository.BoardPostDraftRepository;
import com.workplace.board.repository.BoardPostRepository;
import com.workplace.board.repository.BoardRepository;
import com.workplace.board.repository.BoardRow;
import com.workplace.board.repository.PersonRefs;
import com.workplace.board.service.BoardPermissions.ReadablePost;
import com.workplace.global.dto.MentionResponse;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.PermissionChecker;
import com.workplace.global.service.UserMentionHydrator;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AppWebLinks;
import com.workplace.global.util.MentionParser;
import com.workplace.global.util.UnicodeNames;
import com.workplace.user.dto.UserKind;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Arrays;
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
 * BoardPermissions} 를 거친다. 작성자·작성일 지정은 ADMIN 역할의 사람만 한다(WP-3446).
 */
@Service
@RequiredArgsConstructor
public class BoardPostService {

  /** 한 쪽의 최대 크기 — 넘게 요청하면 줄인다. */
  private static final int MAX_SIZE = 50;

  /** 작성일로 정할 수 있는 가장 이른 시각(WP-3446). */
  private static final OffsetDateTime MIN_CREATED_AT =
      OffsetDateTime.parse("1970-01-01T00:00:00+09:00");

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
  private final BoardConfirmationRepository confirmations;
  private final BoardReadStatusService readStatus;
  private final BoardPostDraftRepository drafts;
  private final AppWebLinks webLinks;
  private final PermissionChecker permissionChecker;
  private final BoardAudit audit;
  private final UserRepository users;
  private final BoardChangeNotifier changes;

  /** 게시판의 글 목록(읽기 권한). */
  @Transactional(readOnly = true)
  public PageResponse<PostRow> list(long boardId, long userId, String q, int page, int size) {
    permissions.requireRead(boardId, userId);
    int p = page(page);
    int s = size(size);
    // 저장된 파일 이름이 NFC 라 분해형(맥에서 복사한 한글) 검색어를 맞춘다(WP-3451).
    String term = UnicodeNames.toNfc(q);
    return response(
        posts.findByBoard(boardId, term, userId, BoardDates.today(), (long) p * s, s), p, s, term);
  }

  /** 읽을 수 있는 모든 게시판의 최근 글. q 가 있으면 제목·본문·작성자 이름·첨부(이름·추출 글자)로 거른다. */
  @Transactional(readOnly = true)
  public PageResponse<PostRow> recent(long userId, String q, int page, int size) {
    int p = page(page);
    int s = size(size);
    boolean hasManage = permissions.hasManagePermission(userId);
    String term = UnicodeNames.toNfc(q);
    return response(
        posts.findRecent(userId, hasManage, term, BoardDates.today(), (long) p * s, s), p, s, term);
  }

  /**
   * 통합 검색 한 건(WP-3444). excerpt 는 본문에만 맞은 글의 맞은 곳 둘레 평문, 그 밖은 null. matchedAttachment 는 첨부로만 맞은 글의
   * 맞은 첨부(WP-3451), 그 밖은 null.
   */
  public record SearchHit(
      long id,
      long boardId,
      String boardName,
      String title,
      String authorName,
      OffsetDateTime createdAt,
      String excerpt,
      MatchedAttachment matchedAttachment) {}

  /** 통합 검색 한 쪽. hasMore 는 다음 쪽이 있는가. */
  public record SearchHits(List<SearchHit> items, boolean hasMore) {}

  /** 읽을 수 있는 모든 게시판에서 검색(최신순, 최대 size 건). beforeAt·beforeId 는 이전 쪽 마지막 글 — 둘 다 있을 때만 쓴다. */
  @Transactional(readOnly = true)
  public SearchHits search(long userId, String q, Instant beforeAt, Long beforeId, int size) {
    String term = UnicodeNames.toNfc(q);
    List<BoardPostRepository.SearchRow> rows =
        posts.searchReadable(
            userId,
            permissions.hasManagePermission(userId),
            term,
            beforeAt == null ? null : beforeAt.atOffset(ZoneOffset.UTC),
            beforeId,
            size + 1);
    // 한 건 더 읽은 것은 hasMore 판정용이다 — 글쓴이와 발췌(본문 처리)를 만들지 않는다.
    boolean hasMore = rows.size() > size;
    List<BoardPostRepository.SearchRow> page = hasMore ? rows.subList(0, size) : rows;
    Map<Long, PersonRef> authors =
        people.byIds(page.stream().map(BoardPostRepository.SearchRow::authorId).toList());
    Map<Long, MatchedAttachment> matched =
        posts.matchedAttachments(
            // 본문이 맞은 글에는 맞은 첨부를 붙이지 않는다 — 넘기면 긴 본문을 다시 훑기만 한다.
            page.stream()
                .filter(r -> r.matchedBody() == null)
                .map(BoardPostRepository.SearchRow::id)
                .toList(),
            term);
    List<SearchHit> items =
        page.stream()
            .map(
                r ->
                    new SearchHit(
                        r.id(),
                        r.boardId(),
                        r.boardName(),
                        r.title(),
                        PersonRefs.of(authors, r.authorId()).name(),
                        r.createdAt(),
                        BoardPostExcerpt.around(r.matchedBody(), term),
                        matched.get(r.id())))
            .toList();
    return new SearchHits(items, hasMore);
  }

  /** 내가 담은 글. */
  @Transactional(readOnly = true)
  public PageResponse<PostRow> bookmarks(long userId, int page, int size) {
    int p = page(page);
    int s = size(size);
    boolean hasManage = permissions.hasManagePermission(userId);
    return response(
        posts.findBookmarked(userId, hasManage, BoardDates.today(), (long) p * s, s), p, s, null);
  }

  /** 확인할 필독(WP-3167) — totalElements 가 배지 수다. 대상이 아닌 사람(AI 포함)은 빈 목록. */
  @Transactional(readOnly = true)
  public PageResponse<PostRow> mustRead(long userId, int page, int size) {
    int p = page(page);
    int s = size(size);
    return response(posts.findMustRead(userId, BoardDates.today(), (long) p * s, s), p, s, null);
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

  /**
   * 글쓰기(쓰기 권한) — 번호 뽑기와 INSERT 가 한 트랜잭션이라 번호가 겹치지 않는다. draftId 가 있으면 초안을 게시한다(WP-3169): 초안 삭제와 글
   * 만들기가 한 트랜잭션이고, 글쓴이는 게시한 사람이다. 잠금 순서는 게시판 → 초안. 테넌트 관리자는 작성자·작성일을 정할 수 있고(WP-3446), 작성일을 정한 글은 새
   * 글 알림을 내지 않는다. 새 글을 바로 등록할 때는 본문의 파일 자리표시를 게시판 그림으로 바꾼다(WP-3447) — 초안 게시는 그대로 둔다.
   */
  @Transactional
  public PostDetail create(long boardId, long callerId, SavePostRequest request) {
    BoardRow board = permissions.requireWrite(boardId, callerId);
    requireAuthorshipPermission(callerId, request);
    Long draftId = request.draftId();
    if (draftId != null && setsAuthorship(request)) {
      throw new IllegalArgumentException("초안을 게시할 때는 작성자와 작성일을 바꿀 수 없습니다");
    }
    long authorId = request.authorId() == null ? callerId : request.authorId();
    if (authorId != callerId) {
      requireMemberAuthor(authorId);
    }
    OffsetDateTime createdAt = request.createdAt();
    requireValidCreatedAt(createdAt);
    PostNotice notice = request.notice() == null ? new PostNotice(null, null) : request.notice();
    // 기능이 켜져 있는지는 게시판을 잠근 뒤의 값으로 본다 — 그사이 저장된 설정을 놓치지 않게.
    BoardRepository.NoticeFeatures features =
        boards.lockForPostWrite(boardId).orElseThrow(BoardNotFoundException::new);
    requireValidNotice(features, new PostNotice(null, null), notice);
    // 내 것이고 이 게시판의 초안이어야 한다 — 먼저 게시·버린 쪽이 있으면 여기서 거절해 글이 두 번 생기지 않는다.
    if (draftId != null && !drafts.deleteForPublish(draftId, boardId, callerId)) {
      throw new BoardDraftGoneException();
    }
    // 권한·값 확인을 모두 지난 뒤에 파일을 넘겨받는다 — 거절되는 요청은 파일을 건드리지 않는다.
    BoardImageService.AdoptedBody adopted =
        draftId == null
            ? images.adoptPlaceholders(boardId, callerId, request.body())
            : new BoardImageService.AdoptedBody(request.body(), Collections.emptySet());
    int postNo = posts.nextPostNo(boardId).orElseThrow(BoardNotFoundException::new);
    long postId =
        posts.insert(
            boardId,
            postNo,
            request.title(),
            adopted.body(),
            authorId,
            createdAt,
            notice.mustReadUntil(),
            notice.pinnedUntil(),
            draftId != null);
    // 글쓴이는 필독을 켤 때 자동으로 확인된다(WP-3167).
    if (notice.mustReadUntil() != null) {
      confirmations.confirm(postId, authorId);
    }
    if (request.attachmentFileIds() != null) {
      // 본문 그림이 된 파일은 첨부로 또 붙이지 않는다.
      attachments.sync(
          postId,
          callerId,
          request.attachmentFileIds().stream()
              .filter(id -> !adopted.fileIds().contains(id))
              .toList());
    }
    images.sync(boardId, postId, callerId, adopted.body());
    if (authorId != callerId || createdAt != null) {
      audit.authorshipChanged(
          postId,
          callerId,
          boardId,
          true,
          authorId == callerId ? null : authorChange(callerId, authorId),
          createdAt == null ? null : new BoardAudit.DateChange(null, createdAt));
    }
    // 지난 날짜로 옮겨 온 글은 새 소식이 아니다.
    if (createdAt == null) {
      announce(boardId, postId, authorId, callerId);
      // 열려 있는 목록·홈 위젯이 새 글(과 필독)을 바로 보이게 한다(WP-3633). 옮겨 온 글은 한꺼번에 수백 건씩 들어와, 신호를 내면 게시판
      // 사람 모두의 화면이 그동안 목록을 되풀이해 다시 받는다.
      changes.postChanged(ResourceChangedEvent.OP_CREATED, boardId, postId, callerId);
    }
    return detail(postId, board, callerId);
  }

  /** 새 글 알림 이벤트 — 받을 사람이 없으면 내지 않는다. 글을 고칠 때는 알리지 않는다. 작성자 이름으로 알리고, 작성자와 등록한 사람은 받지 않는다. */
  private void announce(long boardId, long postId, long authorId, long callerId) {
    List<Long> recipients = posts.newPostRecipients(boardId, List.of(authorId, callerId));
    if (recipients.isEmpty()) return;
    events.publishEvent(
        new BoardPostCreatedEvent(TenantContext.require(), boardId, postId, authorId, recipients));
  }

  /**
   * 글 고치기 — 화면이 읽은 버전이 지금과 같을 때만. 글 행을 잠근 뒤 버전부터 보므로, 거절되는 저장은 파일을 건드리지 않는다. 제목·본문·첨부가 하나도 안 바뀌면
   * 버전·수정 시각·「수정됨」을 그대로 둔다. 필독·고정 날짜(WP-3167)나 작성자·작성일(WP-3446)만 바뀌면 버전만 올리고 수정 시각·「수정됨」은 둔다.
   */
  @Transactional
  public PostDetail update(long postId, long userId, SavePostRequest request) {
    ReadablePost access = editable(postId, userId);
    requireAuthorshipPermission(userId, request);
    if (request.version() == null) {
      throw new IllegalArgumentException("글 버전이 필요합니다");
    }
    if (request.draftId() != null) {
      throw new IllegalArgumentException("글을 고칠 때는 초안을 게시할 수 없습니다");
    }
    // 권한을 확인한 뒤 지워졌으면 충돌이 아니라 없음이다.
    BoardRepository.NoticeFeatures features =
        boards.lockForPostWrite(access.board().id()).orElseThrow(BoardPostNotFoundException::new);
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
    PostNotice stored = new PostNotice(before.mustReadUntil(), before.pinnedUntil());
    PostNotice notice = request.notice() == null ? stored : request.notice();
    requireValidNotice(features, stored, notice);
    // 요청 본문은 NFC 로 맞춰져 온다 — 예전에 분해형으로 저장된 본문도 맞춰 견줘야 필독·고정만 바꿀 때 「수정됨」이 붙지 않는다(WP-3451).
    boolean contentChanged =
        !before.title().equals(request.title())
            || !UnicodeNames.toNfcOutsideUrls(before.body()).equals(request.body())
            || !current.equals(wanted);
    if (!contentChanged && !before.body().equals(request.body())) {
      // 글은 같고 한글 저장 형태만 다르다 — 고친 것으로 치지 않고 맞춰 두어 이제부터 검색되게 한다.
      posts.replaceSameBody(postId, request.body());
    }
    boolean noticeChanged = !notice.equals(stored);
    // 저장된 작성자를 그대로 보내면 구성원인지 다시 보지 않는다 — 떠난 사람의 글도 고칠 수 있게.
    boolean authorChanged =
        request.authorId() != null && !request.authorId().equals(before.authorId());
    if (authorChanged) {
      requireMemberAuthor(request.authorId());
    }
    requireValidCreatedAt(request.createdAt());
    boolean dateChanged =
        request.createdAt() != null
            && !request.createdAt().toInstant().equals(before.createdAt().toInstant());
    boolean authorshipChanged = authorChanged || dateChanged;
    Long authorId = authorChanged ? request.authorId() : before.authorId();
    if (!contentChanged && !noticeChanged && !authorshipChanged) {
      return detail(postId, access.board(), userId);
    }
    boolean saved =
        contentChanged
            ? posts.updateIfVersion(postId, request.version(), request.title(), request.body())
            : posts.bumpVersion(postId, request.version());
    if (!saved) {
      throw new BoardPostConflictException();
    }
    if (authorshipChanged) {
      posts.updateAuthorship(
          postId, authorId, dateChanged ? request.createdAt() : before.createdAt());
      audit.authorshipChanged(
          postId,
          userId,
          access.board().id(),
          false,
          authorChanged ? authorChange(before.authorId(), authorId) : null,
          dateChanged ? new BoardAudit.DateChange(before.createdAt(), request.createdAt()) : null);
    }
    if (noticeChanged) {
      posts.updateNotice(postId, notice.mustReadUntil(), notice.pinnedUntil());
    }
    boolean newRound = startsNewRound(stored.mustReadUntil(), notice.mustReadUntil());
    if (newRound) {
      // 새 회차는 모두 다시 확인한다. 고친 사람이 아니라 글쓴이가 확인된 것으로 시작한다. 다시 알린 날은 남긴다 — 지우면 껐다 켜기를
      // 되풀이해 하루에 몇 번이고 보낼 수 있다.
      confirmations.clear(postId);
    }
    // 새 회차나 바뀐 작성자는 확인된 것으로 시작한다. 작성자만 바뀌면 다른 사람의 확인은 둔다.
    if ((newRound || (authorChanged && notice.mustReadUntil() != null)) && authorId != null) {
      confirmations.confirm(postId, authorId);
    }
    if (contentChanged) {
      // 제목·본문만 바뀐 저장은 첨부를 다시 쓰지 않는다.
      if (!current.equals(wanted)) {
        attachments.sync(postId, userId, wanted);
      }
      images.sync(access.board().id(), postId, userId, request.body());
    }
    // 실제로 저장한 때만 알린다 — 위의 「안 바뀜」 반환은 신호가 없다(WP-3633).
    changes.postChanged(ResourceChangedEvent.OP_UPDATED, access.board().id(), postId, userId);
    return detail(postId, access.board(), userId);
  }

  /**
   * 필독을 새로 요청하는 저장인가 — 꺼져 있었거나 기간이 끝난 필독을 다시 켤 때다. 필독 중에 끝 날짜만 옮기는 것은 같은 요청의 기간을 고친 것이라 이미 확인한 사람에게
   * 다시 묻지 않는다.
   */
  private static boolean startsNewRound(LocalDate before, LocalDate after) {
    return after != null
        && !after.equals(before)
        && (before == null || before.isBefore(BoardDates.today()));
  }

  /** 필독·고정 날짜는 바뀔 때만 확인한다 — 켜려면 게시판 기능이 켜져 있고 오늘(KST) 이후여야 한다. 끄는 것은 늘 된다(WP-3167). */
  private static void requireValidNotice(
      BoardRepository.NoticeFeatures features, PostNotice before, PostNotice after) {
    requireValidDate(
        features.mustReadEnabled(),
        "이 게시판은 필독 지정을 쓰지 않습니다",
        before.mustReadUntil(),
        after.mustReadUntil());
    requireValidDate(
        features.pinEnabled(), "이 게시판은 상단 고정을 쓰지 않습니다", before.pinnedUntil(), after.pinnedUntil());
  }

  /** 날짜 한 칸의 확인 — 그대로거나 끄는 값은 통과, 새로 넣은 값은 기능이 켜져 있고 오늘 이후여야 한다. */
  private static void requireValidDate(
      boolean enabled, String disabledMessage, LocalDate before, LocalDate after) {
    if (after == null || after.equals(before)) {
      return;
    }
    if (!enabled) {
      throw new IllegalArgumentException(disabledMessage);
    }
    if (after.isBefore(BoardDates.today())) {
      throw new IllegalArgumentException("끝 날짜는 오늘 이후로 골라 주세요");
    }
  }

  /** 글 지우기 — 파일에 만료를 먼저 건다(정션이 CASCADE 로 사라지면 파일을 찾을 길이 없다). */
  @Transactional
  public void delete(long postId, long userId) {
    ReadablePost access = editable(postId, userId);
    boards.lockForPostWrite(access.board().id());
    BoardPostRepository.Content locked =
        posts.lockContent(postId).orElseThrow(BoardPostNotFoundException::new);
    // 권한을 본 뒤 작성자가 바뀌었을 수 있다 — 잠근 뒤의 작성자로 다시 본다(WP-3446).
    if (!canEdit(locked.authorId(), access.board(), userId)) {
      throw new BoardForbiddenException();
    }
    images.handOverBeforeDelete(access.board().id(), postId);
    files.expireFilesOfPost(postId);
    posts.delete(postId);
    // 지운 필독 글이 다른 사람의 홈·목록에 남지 않게 한다(WP-3633).
    changes.postChanged(ResourceChangedEvent.OP_DELETED, access.board().id(), postId, userId);
  }

  /** 작성자·작성일을 정하는 요청인가. */
  private static boolean setsAuthorship(SavePostRequest request) {
    return request.authorId() != null || request.createdAt() != null;
  }

  /** 두 값 중 하나라도 보내면(저장된 값과 같아도) ADMIN 역할의 사람이어야 한다 — AI 계정은 역할이 있어도 안 된다(WP-3446). */
  private void requireAuthorshipPermission(long userId, SavePostRequest request) {
    if (!setsAuthorship(request)) {
      return;
    }
    if (!permissionChecker.userHasRole(userId, "ADMIN") || !isHuman(userId)) {
      throw new BoardAuthorshipForbiddenException();
    }
  }

  /** 작성자는 이 워크스페이스의 사람 구성원(정지 포함)만 된다. */
  private void requireMemberAuthor(long authorId) {
    if (!membershipGuard.nonMemberUserIds(List.of(authorId)).isEmpty() || !isHuman(authorId)) {
      throw new IllegalArgumentException("작성자는 이 워크스페이스의 구성원이어야 합니다");
    }
  }

  private boolean isHuman(long userId) {
    return users.findById(userId).filter(u -> !UserKind.isAgent(u.kind())).isPresent();
  }

  /** 작성일은 1970-01-01 0시(KST)부터 지금까지 — 아래 한계는 연도를 잘못 넣은 값(24 → 0024 년)을 막는다. */
  private static void requireValidCreatedAt(OffsetDateTime createdAt) {
    if (createdAt == null) {
      return;
    }
    if (createdAt.isBefore(MIN_CREATED_AT)) {
      throw new IllegalArgumentException("작성일은 1970년 1월 1일 이후여야 합니다");
    }
    if (createdAt.isAfter(OffsetDateTime.now())) {
      throw new IllegalArgumentException("작성일은 지금보다 앞이어야 합니다");
    }
  }

  /** 감사 로그에 남길 작성자 바꿈 — 이름까지 남겨 계정이 지워져도 알아볼 수 있게 한다. */
  private BoardAudit.AuthorChange authorChange(Long from, Long to) {
    Map<Long, PersonRef> refs = people.byIds(Arrays.asList(from, to));
    return new BoardAudit.AuthorChange(PersonRefs.of(refs, from), PersonRefs.of(refs, to));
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

  static int page(int page) {
    return Math.max(page, 0);
  }

  static int size(int size) {
    return Math.max(1, Math.min(size, MAX_SIZE));
  }

  /** 한 쪽의 글쓴이를 한 번에 읽어 붙인다. q(검색어)가 있으면 첨부로만 맞은 글의 맞은 첨부도 붙인다. */
  private PageResponse<PostRow> response(
      BoardPostRepository.Slice slice, int page, int size, String q) {
    Map<Long, PersonRef> authors =
        people.byIds(slice.rows().stream().map(BoardPostRepository.ListRow::authorId).toList());
    Map<Long, BoardReadStatusService.Counts> counts = readStatus.counts(slice.rows());
    Map<Long, MatchedAttachment> matched =
        posts.matchedAttachments(
            slice.rows().stream()
                .filter(BoardPostRepository.ListRow::hasAttachment)
                .map(BoardPostRepository.ListRow::id)
                .toList(),
            q);
    List<PostRow> rows =
        slice.rows().stream()
            .map(
                r ->
                    row(
                        r,
                        PersonRefs.of(authors, r.authorId()),
                        counts.get(r.id()),
                        matched.get(r.id())))
            .toList();
    return new PageResponse<>(
        rows, page, size, slice.total(), (int) Math.ceil((double) slice.total() / size));
  }

  /** 목록 한 줄의 응답. */
  private PostRow row(
      BoardPostRepository.ListRow r,
      PersonRef author,
      BoardReadStatusService.Counts counts,
      MatchedAttachment matchedAttachment) {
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
        excerpt.coverImageUrl(),
        r.mustRead(),
        r.pinned(),
        counts == null ? null : counts.read(),
        counts == null ? null : counts.target(),
        matchedAttachment,
        webLinks.boardPost(r.id()));
  }

  private PostDetail detail(long postId, BoardRow board, long userId) {
    BoardPostRepository.DetailRow found =
        posts
            .findDetail(postId, userId, BoardDates.today())
            .orElseThrow(BoardPostNotFoundException::new);
    BoardPostRepository.ListRow r = found.row();
    PersonRef author =
        PersonRefs.of(people.byIds(Collections.singletonList(r.authorId())), r.authorId());
    BoardReadStatusService.Counts counts = readStatus.counts(List.of(r)).get(postId);
    OffsetDateTime confirmedAt = confirmations.confirmedAt(postId, userId).orElse(null);
    boolean canConfirm =
        r.mustRead() && confirmedAt == null && confirmations.isTarget(board.id(), userId);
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
        new PostDetail.BoardRef(board.id(), board.name(), board.scope(), board.departmentName()),
        r.mustRead(),
        r.pinned(),
        counts == null ? null : counts.read(),
        counts == null ? null : counts.target(),
        found.mustReadUntil(),
        found.pinnedUntil(),
        canConfirm,
        confirmedAt,
        BoardReadStatusService.canViewReadStatus(found, board, userId),
        found.aiDrafted());
  }

  /** 본문 멘션 토큰의 사용자. 토큰은 누구나 쓸 수 있고 사용자 표는 워크스페이스를 가리지 않으므로, 이 워크스페이스 구성원(정지 포함)만 싣는다. */
  public List<MentionResponse> mentions(String body) {
    List<Long> ids = MentionParser.parse(body);
    if (ids.isEmpty()) {
      return List.of();
    }
    var foreign = new HashSet<>(membershipGuard.nonMemberUserIds(ids));
    return mentionHydrator.asMentionResponses(
        ids.stream().filter(id -> !foreign.contains(id)).toList());
  }
}
