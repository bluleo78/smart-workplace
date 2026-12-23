package com.workplace.board.service;

import com.workplace.board.dto.CreatePostDraftRequest;
import com.workplace.board.dto.PersonRef;
import com.workplace.board.dto.PostDraftDetail;
import com.workplace.board.dto.PostDraftRow;
import com.workplace.board.exception.BoardDraftNotFoundException;
import com.workplace.board.outbound.BoardPostDraftCreatedEvent;
import com.workplace.board.repository.BoardPostDraftRepository;
import com.workplace.board.repository.PersonRefs;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AppWebLinks;
import com.workplace.user.dto.UserKind;
import com.workplace.user.repository.UserRepository;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 글 초안 만들기·목록·상세·버리기(WP-3169). 초안은 확인할 사람만 보고, 게시는 글쓰기({@link BoardPostService#create})가 한다. */
@Service
@RequiredArgsConstructor
public class BoardPostDraftService {

  private final BoardPostDraftRepository drafts;
  private final BoardPermissions permissions;
  private final BoardPostService postService;
  private final PersonRefs people;
  private final UserRepository users;
  private final AppWebLinks webLinks;
  private final ApplicationEventPublisher events;

  /** 초안 만들기 — 부른 쪽은 게시판을 읽을 수 있고, 확인할 사람은 쓸 수 있어야 한다. */
  @Transactional
  public PostDraftDetail create(long boardId, long callerId, CreatePostDraftRequest request) {
    permissions.requireRead(boardId, callerId);
    long reviewerId = reviewer(callerId, request.reviewer());
    if (!permissions.canWrite(boardId, reviewerId)) {
      throw new IllegalArgumentException("이 게시판에 글을 쓸 수 없는 사람입니다");
    }
    long draftId = drafts.insert(boardId, reviewerId, callerId, request.title(), request.body());
    if (reviewerId != callerId) {
      events.publishEvent(
          new BoardPostDraftCreatedEvent(
              TenantContext.require(), boardId, draftId, callerId, reviewerId));
    }
    return detail(draftId, reviewerId);
  }

  /** 내가 확인할 초안, 새것 먼저 — totalElements 가 배지 수다. */
  @Transactional(readOnly = true)
  public PageResponse<PostDraftRow> list(long userId, int page, int size) {
    int p = BoardPostService.page(page);
    int s = BoardPostService.size(size);
    List<BoardPostDraftRepository.ListRow> rows = drafts.findByReviewer(userId, (long) p * s, s);
    Map<Long, PersonRef> creators =
        people.byIds(rows.stream().map(BoardPostDraftRepository.ListRow::createdBy).toList());
    long total = drafts.countByReviewer(userId);
    return new PageResponse<>(
        rows.stream()
            .map(
                r ->
                    new PostDraftRow(
                        r.id(),
                        r.boardId(),
                        r.boardName(),
                        r.title(),
                        PersonRefs.of(creators, r.createdBy()),
                        r.createdAt()))
            .toList(),
        p,
        s,
        total,
        (int) Math.ceil((double) total / s));
  }

  /** 초안 상세 — 확인할 사람만. 게시판 읽기 권한을 잃어도 열린다. */
  @Transactional(readOnly = true)
  public PostDraftDetail get(long draftId, long userId) {
    return detail(draftId, userId);
  }

  /** 버리기 — 확인할 사람만. */
  @Transactional
  public void discard(long draftId, long userId) {
    if (!drafts.delete(draftId, userId)) {
      throw new BoardDraftNotFoundException();
    }
  }

  /**
   * 확인할 사람의 id. AI 계정은 이 워크스페이스의 활성 사람을 꼭 지정해야 한다. 사람(홈 AI 는 요청한 사람으로 부른다)은 자기 자신이며 남에게 넘기지 못한다. 오류
   * 문구에는 숫자 사용자 id 를 싣지 않는다.
   */
  private long reviewer(long callerId, String username) {
    Long tenantId = TenantContext.require();
    var caller = users.findAssigneeInfos(List.of(callerId), tenantId).getFirst();
    boolean named = username != null && !username.isBlank();
    if (!UserKind.isAgent(caller.kind())) {
      if (named && !caller.username().equals(username)) {
        throw new IllegalArgumentException("다른 사람을 확인할 사람으로 지정할 수 없습니다");
      }
      return callerId;
    }
    if (!named) {
      throw new IllegalArgumentException("확인할 사람을 지정해 주세요");
    }
    // 다른 워크스페이스 사람도 조회되지만 active 가 거짓이다.
    return users.findAssigneeInfosByUsernames(List.of(username), tenantId).stream()
        .filter(u -> u.isActive() && !UserKind.isAgent(u.kind()))
        .findFirst()
        .orElseThrow(() -> new IllegalArgumentException("확인할 사람은 이 워크스페이스의 활성 구성원이어야 합니다"))
        .id();
  }

  private PostDraftDetail detail(long draftId, long reviewerId) {
    BoardPostDraftRepository.DetailRow found =
        drafts.find(draftId, reviewerId).orElseThrow(BoardDraftNotFoundException::new);
    BoardPostDraftRepository.ListRow r = found.row();
    Map<Long, PersonRef> refs = people.byIds(Arrays.asList(r.createdBy(), reviewerId));
    return new PostDraftDetail(
        r.id(),
        r.boardId(),
        r.boardName(),
        r.title(),
        PersonRefs.of(refs, r.createdBy()),
        r.createdAt(),
        found.body(),
        postService.mentions(found.body()),
        permissions.canWrite(r.boardId(), reviewerId),
        PersonRefs.of(refs, reviewerId),
        webLinks.boardDraft(r.id()));
  }
}
