package com.workplace.board.service;

import com.workplace.board.dto.CreatePostDraftRequest;
import com.workplace.board.dto.PersonRef;
import com.workplace.board.dto.PostDraftDetail;
import com.workplace.board.dto.PostDraftRow;
import com.workplace.board.exception.BoardDraftNotFoundException;
import com.workplace.board.outbound.BoardPostDraftCreatedEvent;
import com.workplace.board.repository.BoardPostDraftRepository;
import com.workplace.board.repository.PersonRefs;
import com.workplace.global.dto.MentionResponse;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AppWebLinks;
import com.workplace.global.util.MentionParser;
import com.workplace.user.dto.UserKind;
import com.workplace.user.repository.UserRepository;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 글 초안 만들기·목록·상세·버리기(WP-3169). 초안은 확인할 사람만 보고, 게시는 글쓰기({@link BoardPostService#create})가 한다. */
@Service
@RequiredArgsConstructor
public class BoardPostDraftService {

  /** 본문에서 서식·링크·문자 참조를 만드는 문자. */
  private static final Pattern MARKDOWN_SPECIAL = Pattern.compile("[\\\\`*_\\[\\]|~&]");

  /** 화면이 저절로 링크로 만드는 {@code www.} 의 앞부분. */
  private static final Pattern WWW = Pattern.compile("(?i)(www)\\.");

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
    long draftId =
        drafts.insert(
            boardId, reviewerId, callerId, request.title(), withoutMentionTokens(request.body()));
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

  /** AI 가 적은 멘션 토큰을 이름 글자로 바꾼다 — 그대로 두면 사람이 고르지 않은 멘션 알림이 게시와 함께 간다. */
  private String withoutMentionTokens(String body) {
    Map<Long, String> names =
        postService.mentions(body).stream()
            .collect(Collectors.toMap(MentionResponse::id, m -> asPlainText(m.name())));
    String named = MentionParser.replaceWithNames(body, names);
    // 넣은 이름이 둘레 글자와 이어져 새 토큰이 되면(이름 「1」 과 본문 「<…2>」) 글자로 남긴다.
    return MentionParser.replace(named, id -> asPlainText(MentionParser.token(id)));
  }

  /**
   * 마크다운 본문에 글자로만 보이게 — 이름은 본인이 바꿀 수 있어, 그대로 넣으면 링크나 서식이 확인자의 글에 실린다. 멘션 토큰과 맨 주소는 화면이 이스케이프를 푼 뒤의
   * 글자에서 찾으므로 백슬래시로 막지 못한다. 그 문자는 전각으로 바꾼다.
   */
  private static String asPlainText(String text) {
    String inert = text.replace('<', '＜').replace('>', '＞').replace('@', '＠').replace("://", "：//");
    inert = WWW.matcher(inert).replaceAll("$1．");
    return MARKDOWN_SPECIAL.matcher(inert).replaceAll("\\\\$0");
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
