package com.workplace.board.service;

import com.workplace.board.dto.PersonRef;
import com.workplace.board.dto.ReadStatus;
import com.workplace.board.dto.RemindResult;
import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.exception.BoardPostAlreadyRemindedException;
import com.workplace.board.exception.BoardPostNotFoundException;
import com.workplace.board.outbound.BoardChangeNotifier;
import com.workplace.board.outbound.BoardPostRemindedEvent;
import com.workplace.board.repository.BoardConfirmationRepository;
import com.workplace.board.repository.BoardPostRepository;
import com.workplace.board.repository.BoardRepository;
import com.workplace.board.repository.BoardRow;
import com.workplace.board.repository.PersonRefs;
import com.workplace.board.service.BoardPermissions.ReadablePost;
import com.workplace.global.share.MustReadReminderPort;
import com.workplace.global.tenant.TenantContext;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 필독 글의 「확인」·읽음 현황·다시 알림(WP-3167). 대상은 늘 {@code BoardAccess} 의 「범위 안 활성 사람」이고, 읽음 수는 확인한 사람 중 지금도
 * 대상인 사람만 센다.
 */
@Service
@RequiredArgsConstructor
public class BoardReadStatusService {

  private static final String NOT_CONFIRMABLE = "확인할 필독 글이 아닙니다";
  private static final String NOT_REMINDABLE = "필독 중인 글이 아닙니다";
  private static final String NO_ONE_TO_REMIND = "다시 알림을 받을 사람이 없습니다";

  private final BoardConfirmationRepository confirmations;
  private final BoardPostRepository posts;
  private final BoardRepository boards;
  private final PersonRefs people;
  private final BoardPermissions permissions;
  private final MustReadReminderPort reminders;
  private final ApplicationEventPublisher events;
  private final BoardChangeNotifier changes;

  /** 글의 읽음 수와 대상 수. */
  record Counts(int read, int target) {}

  /**
   * 목록 한 쪽(또는 글 하나)의 읽음 수 — 필독 중이고 게시판이 읽음 현황을 켠 글만 결과에 담는다. 대상 수는 그런 글이 있는 게시판마다 한 번만 센다(글마다 세지
   * 않는다).
   */
  Map<Long, Counts> counts(List<BoardPostRepository.ListRow> rows) {
    Map<Long, List<Long>> byBoard =
        rows.stream()
            .filter(r -> r.mustRead() && r.readStatusEnabled())
            .collect(
                Collectors.groupingBy(
                    BoardPostRepository.ListRow::boardId,
                    Collectors.mapping(BoardPostRepository.ListRow::id, Collectors.toList())));
    Map<Long, Counts> result = new HashMap<>();
    byBoard.forEach(
        (boardId, postIds) -> {
          int target = boards.countHumansInScope(boardId);
          Map<Long, Integer> read = confirmations.readCounts(boardId, postIds);
          postIds.forEach(id -> result.put(id, new Counts(read.getOrDefault(id, 0), target)));
        });
    return result;
  }

  /** 「확인」(멱등). 읽을 수 없으면 403, 필독 중이 아니거나 대상이 아니면 400. */
  @Transactional
  public void confirm(long postId, long userId) {
    ReadablePost access = permissions.requireReadablePost(postId, userId);
    BoardPostRepository.DetailRow found = find(postId, userId, BoardDates.today());
    if (!found.row().mustRead() || !confirmations.isTarget(access.board().id(), userId)) {
      throw new IllegalArgumentException(NOT_CONFIRMABLE);
    }
    confirmations.confirm(postId, userId);
    // 같은 사람의 다른 탭·기기에 남은 필독 항목을 지운다(WP-3633).
    changes.postConfirmed(access.board().id(), postId, userId);
  }

  /** 읽음 현황 — 글쓴이(읽을 수 있는 동안) 또는 게시판 관리 권한. 기간이 끝난 글도 보인다. */
  @Transactional(readOnly = true)
  public ReadStatus readStatus(long postId, long userId) {
    ReadablePost access = permissions.requireReadablePost(postId, userId);
    LocalDate today = BoardDates.today();
    BoardPostRepository.DetailRow found = find(postId, userId, today);
    if (!canViewReadStatus(found, access.board(), userId)) {
      throw new BoardForbiddenException();
    }
    List<Long> targets = confirmations.targetIds(access.board().id());
    Map<Long, OffsetDateTime> confirmed = confirmations.confirmations(postId);
    Map<Long, PersonRef> refs = people.byIds(targets);
    List<ReadStatus.Read> read = new ArrayList<>();
    List<PersonRef> unread = new ArrayList<>();
    // 명단의 사람은 그사이 지워졌으면 id 가 비므로, 다시 알릴 사람은 대상 id 로 따로 센다.
    List<Long> unreadIds = new ArrayList<>();
    for (Long id : targets) {
      OffsetDateTime at = confirmed.get(id);
      if (at == null) {
        unread.add(PersonRefs.of(refs, id));
        unreadIds.add(id);
      } else {
        read.add(new ReadStatus.Read(PersonRefs.of(refs, id), at));
      }
    }
    boolean remindedToday = today.equals(found.lastRemindedOn());
    boolean canRemind =
        found.row().mustRead()
            && !remindedToday
            && !reminderRecipients(unreadIds, userId).isEmpty();
    return new ReadStatus(targets.size(), read.size(), read, unread, remindedToday, canRemind);
  }

  /**
   * 안 읽은 대상에게 다시 알림 — 현황을 볼 수 있는 사람만(403). 필독 중이 아니거나 받을 사람이 없으면 400 이고 하루치를 쓰지 않는다. 하루(KST) 한 번은
   * 조건부 UPDATE 가 지키며 이미 보냈으면 409.
   */
  @Transactional
  public RemindResult remind(long postId, long userId) {
    ReadablePost access = permissions.requireReadablePost(postId, userId);
    LocalDate today = BoardDates.today();
    BoardPostRepository.DetailRow found = find(postId, userId, today);
    if (!canViewReadStatus(found, access.board(), userId)) {
      throw new BoardForbiddenException();
    }
    if (!found.row().mustRead()) {
      throw new IllegalArgumentException(NOT_REMINDABLE);
    }
    List<Long> recipients =
        reminderRecipients(confirmations.unreadTargetIds(access.board().id(), postId), userId);
    if (recipients.isEmpty()) {
      throw new IllegalArgumentException(NO_ONE_TO_REMIND);
    }
    if (!posts.markReminded(postId, today)) {
      // 그사이 글이 지워져도 갱신된 행이 없다 — 그때는 「이미 알림」이 아니라 없음이다.
      find(postId, userId, today);
      throw new BoardPostAlreadyRemindedException();
    }
    events.publishEvent(
        new BoardPostRemindedEvent(
            TenantContext.require(), access.board().id(), postId, userId, recipients));
    return new RemindResult(recipients.size());
  }

  /** 안 읽은 사람 중 다시 알림이 실제로 갈 사람 — 보내는 사람 자신과, 알림 설정에서 「필독 확인 요청」(또는 게시판 앱 전체)을 끈 사람은 뺀다. */
  private List<Long> reminderRecipients(List<Long> unreadIds, long senderId) {
    return reminders.remindable(unreadIds.stream().filter(id -> id != senderId).toList(), senderId);
  }

  /** 현황을 볼 수 있는가 — 글쓴이나 관리 권한이고, 게시판이 읽음 현황을 켰고(필독을 끄면 함께 꺼진다), 필독 날짜가 있는 글. 읽기는 호출부가 이미 확인했다. */
  static boolean canViewReadStatus(
      BoardPostRepository.DetailRow post, BoardRow board, long userId) {
    return (board.canManage() || Objects.equals(post.row().authorId(), userId))
        && board.readStatusEnabled()
        && post.mustReadUntil() != null;
  }

  /** 글 한 건을 오늘 기준 필독 표시와 함께 읽는다 — 지워졌으면 없음(404). */
  private BoardPostRepository.DetailRow find(long postId, long userId, LocalDate today) {
    return posts.findDetail(postId, userId, today).orElseThrow(BoardPostNotFoundException::new);
  }
}
