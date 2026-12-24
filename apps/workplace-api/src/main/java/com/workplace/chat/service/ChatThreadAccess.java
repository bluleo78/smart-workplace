package com.workplace.chat.service;

import com.workplace.chat.exception.ChatThreadNotMemberException;
import com.workplace.chat.outbound.ChatThreadChangeNotifier;
import com.workplace.chat.repository.ChatThreadMemberRepository;
import com.workplace.chat.repository.IssueStakeholderLookup;
import com.workplace.project.service.ProjectAccessGuard;
import java.util.List;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 이슈 토크(chat thread) 읽기·쓰기 접근 판정 (WP-213).
 *
 * <p>쓰기 권한은 이슈 댓글과 같은 규칙 — 프로젝트 멤버/ADMIN, 또는 OPEN 프로젝트에서 이슈 reporter 본인 ({@link
 * ProjectAccessGuard#canWriteContent}). 규칙이 두 곳에서 따로 진화하지 않도록 chat 모듈이 project 의 가드를 직접 쓴다 — chat 은
 * project 서비스를 import 하지 않는 원칙의 의도된 예외다. 스레드 멤버가 아니어도 쓰기 권한이 있으면 메시지를 보내는 순간 대화에 자동 참여한다(댓글을 달면 자동
 * 구독되는 것과 같은 흐름).
 *
 * <p>읽기 권한은 프로젝트 조회 규칙(OPEN·멤버·ADMIN)이다.
 *
 * <p>스레드 멤버십만으로는 통과시키지 않는다(WP-475) — 멤버십은 추가만 되던 기록이라 프로젝트에서 빠진 사람도 남아 있을 수 있다. 예외는 멘션으로 대화에 들어온
 * AGENT(프로젝트 비멤버)뿐이다 — 이슈 첨부 열람({@link ChatIssueAttachmentService})과 같은 규칙.
 */
@Component
@RequiredArgsConstructor
public class ChatThreadAccess {

  private final ChatThreadMemberRepository memberRepo;
  private final ChatThreadContextResolver contextResolver;
  private final IssueStakeholderLookup lookup;
  private final ProjectAccessGuard accessGuard;
  private final ChatThreadChangeNotifier notifier;

  /** 프로젝트 쓰기 권한(댓글과 동일 규칙). 스레드 멤버십과 무관한 판정 — 이미 이슈 정보를 가진 호출부(스레드 조회)용. */
  public boolean canWriteContent(long projectId, Long reporterId, long userId) {
    return accessGuard.canWriteContent(projectId, reporterId, userId);
  }

  /**
   * 글쓰기·자기 글 고치기 판정(WP-3067) — {@link #canWriteContent} 에 「보기 전용 멤버 댓글」이 켜진 보기 전용 멤버를 더한다. 첨부·멤버
   * 관리는 이 판정이 아니라 {@link #canWriteContent}/{@link #ensureCanWrite} 를 그대로 쓴다.
   */
  public boolean canPost(long projectId, Long reporterId, long userId) {
    return accessGuard.canPostChat(projectId, reporterId, userId);
  }

  /**
   * 글쓴이가 AI 를 깨우거나 AI 작업을 재개해도 되는 쓰기 주체인지(WP-3067) — 거짓이면 「보기 전용 멤버 댓글」로 글만 쓰는 사람(보기 전용 멤버)이다. AI
   * 글쓴이는 늘 true 다: 프로젝트 비멤버지만 스레드 멤버로 글을 쓰는 AI(멘션 AGENT)가 다른 AI 를 멘션해 스레드에 넣던 기존 동작을 막지 않는다. 스레드를 못
   * 찾으면 true.
   */
  public boolean actorCanWriteContent(long threadId, long userId) {
    var ctx = contextResolver.resolve(threadId);
    return ctx == null
        || lookup.isAgentUser(userId)
        || canWriteContent(ctx.projectId(), ctx.reporterId(), userId);
  }

  /**
   * 프로젝트를 볼 수 있는지 확인 — 없거나 볼 수 없으면 같은 404. 이슈를 찾기 전에 불러야 한다(WP-3396): 이슈를 찾은 뒤에 보면 볼 수 없는 프로젝트의 있는
   * 번호와 없는 번호의 응답이 갈려 이슈 존재가 드러난다.
   */
  public void ensureProjectReadable(String projectKey, long userId) {
    accessGuard.assertReadable(projectKey, userId);
  }

  /** 읽기 권한 판정 — {@link #ensureProjectReadable} 과 같은 규칙을 projectId 로 본다. */
  public boolean canRead(long projectId, long userId) {
    return accessGuard.canRead(projectId, userId);
  }

  /** 프로젝트 권한 없이도 스레드 멤버십으로 통과하는 사용자 — 멘션으로 대화에 들어온 AGENT. 사람은 늘 프로젝트 권한으로 판정한다(WP-475). */
  public boolean isAgentThreadMember(long threadId, long userId) {
    return memberRepo.isMember(threadId, userId) && lookup.isAgentUser(userId);
  }

  /**
   * 쓰기 권한 확인(참여 없음). 타이핑 알림·첨부 선업로드·전송 전 검증용 — 읽기 전용 트랜잭션에서도 호출 가능. 없으면
   * ChatThreadNotMemberException(403).
   *
   * @return 이미 스레드 멤버면 null, 아니면 {@link #join} 에 넘길 스레드 컨텍스트(참여가 필요한 쓰기 권한자)
   */
  public ChatThreadContextResolver.Context ensureCanWrite(long threadId, long userId) {
    return ensureAllowed(threadId, userId, false);
  }

  /**
   * 글쓰기·자기 글 고치기·타이핑 권한 확인(WP-3067) — {@link #ensureCanWrite} 와 같되 「보기 전용 멤버 댓글」이 켜진 보기 전용 멤버도
   * 통과한다. 대화 참여 규칙은 같다(스레드 멤버가 아니면 보내는 순간 {@link #join}). 첨부·멤버 관리 경로는 이것을 쓰지 않는다.
   */
  public ChatThreadContextResolver.Context ensureCanPost(long threadId, long userId) {
    return ensureAllowed(threadId, userId, true);
  }

  private ChatThreadContextResolver.Context ensureAllowed(
      long threadId, long userId, boolean viewerCommentOpens) {
    var ctx = contextResolver.resolve(threadId);
    if (ctx != null
        && (viewerCommentOpens
            ? canPost(ctx.projectId(), ctx.reporterId(), userId)
            : canWriteContent(ctx.projectId(), ctx.reporterId(), userId))) {
      return memberRepo.isMember(threadId, userId) ? null : ctx;
    }
    if (isAgentThreadMember(threadId, userId)) return null;
    throw new ChatThreadNotMemberException(threadId, userId);
  }

  /**
   * {@link #ensureCanWrite} 가 참여 필요(non-null)로 판정한 사용자를 대화에 자동 참여시키고 멤버 변경을 알린다(이슈 화면 멤버 수·목록 갱신).
   * ctx 가 null(이미 멤버)이면 no-op. 쓰기 트랜잭션 안에서 호출해야 하며, 이후 같은 트랜잭션의 멤버십 검사(드라이브 링크 등)가 새 멤버 row 를 본다.
   */
  public void join(ChatThreadContextResolver.Context ctx, long threadId, long userId) {
    if (ctx == null) return;
    memberRepo.insertIgnoreConflict(threadId, List.of(userId));
    notifier.membersChanged(
        ctx.projectId(), ctx.projectKey(), ctx.issueNumber(), threadId, userId, Set.of());
  }

  /** 읽기 권한 확인 — {@link #canReadThread} 가 아니면 ChatThreadNotMemberException(403). */
  public void ensureCanRead(long threadId, long userId) {
    if (!canReadThread(threadId, userId)) throw new ChatThreadNotMemberException(threadId, userId);
  }

  /** 스레드를 볼 수 있는지 — {@link #canRead} 이거나 스레드 멤버인 AGENT. */
  public boolean canReadThread(long threadId, long userId) {
    var ctx = contextResolver.resolve(threadId);
    if (ctx != null && canRead(ctx.projectId(), userId)) return true;
    return isAgentThreadMember(threadId, userId);
  }
}
