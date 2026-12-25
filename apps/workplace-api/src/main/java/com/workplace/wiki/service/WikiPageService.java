package com.workplace.wiki.service;

import com.workplace.global.service.UserMentionHydrator;
import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.RevisionReason;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiAiAction;
import com.workplace.wiki.dto.WikiMovePreviewResponse;
import com.workplace.wiki.dto.WikiMovePreviewResponse.SharedPage;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageKind;
import com.workplace.wiki.dto.WikiPageSummary;
import com.workplace.wiki.dto.WikiSearchResult;
import com.workplace.wiki.dto.WikiShareGrant;
import com.workplace.wiki.exception.CollabBodyRejectedException;
import com.workplace.wiki.exception.WikiBaseExpiredException;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiEditPermissionLostException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiHtmlLockedException;
import com.workplace.wiki.exception.WikiInvalidMoveException;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.exception.WikiPageKindMismatchException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.outbound.CollabClient;
import com.workplace.wiki.outbound.CollabClient.CollabApplyResult;
import com.workplace.wiki.outbound.CollabClient.MergeBase;
import com.workplace.wiki.outbound.CollabProperties;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageAccessRevokedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageCreatedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageDeletedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageEditLockChangedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageMovedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageSpaceChangedEvent;
import com.workplace.wiki.recording.service.RecordingReclaimer;
import com.workplace.wiki.repository.WikiBodyHistoryRepository;
import com.workplace.wiki.repository.WikiEditLockLogRepository;
import com.workplace.wiki.repository.WikiPageDocRepository.RevisionBasis;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.repository.WikiRevisionRepository;
import com.workplace.wiki.repository.WikiShareRepository.ShareDetail;
import com.workplace.wiki.repository.WikiSpaceMemberRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/** 위키 페이지 트리 + 저장. 인가는 페이지의 공간 역할로 해석. 동시 편집 도입 후 본문 저장은 동기화 서버로 위임한다(WP-285, {@link #save}). */
@Service
@RequiredArgsConstructor
@Slf4j
public class WikiPageService {
  private final WikiPageRepository pages;
  private final WikiRevisionRepository revisions;
  private final WikiEditLockLogRepository lockLog;
  // WP-289 AI 병합 기준본 — 읽은 판·쓴 판을 기록한다.
  private final WikiBodyHistoryRepository bodies;
  private final WikiPermissions perms;
  // 만들기·옮기기·삭제의 권한 판정 — 트리 락·멤버 행을 잠근 뒤 읽은 역할(WP-3489).
  private final WikiEditorLocks editorLocks;
  private final WikiSpaceMemberRepository spaceMembers;
  // WP-579 공유 링크(X-Wiki-Share-Token) 판정 — 페이지 조회·제목 저장이 멤버 역할과 공유 역할 중 높은 쪽으로 판정한다.
  private final WikiShareAccess shareAccess;
  private final WikiHtmlLockService htmlLocks;
  private final WikiBodyEffects bodyEffects;
  private final WikiAttachmentService attachments;
  // WP-3231: 페이지 삭제 때 녹음 소리 파일 회수.
  private final RecordingReclaimer recordings;
  // WP-579 이동·삭제에 따른 공유 기록·감사·재검증.
  private final WikiShareLifecycle shareLifecycle;
  private final ApplicationEventPublisher publisher;
  private final CollabClient collab;
  private final CollabProperties collabProps;
  // WP-290 표시 이름 조회 — wiki 는 다른 도메인(user) 패키지를 import 하지 않으므로 global 하이드레이터를 쓴다(Task 3 와 동일).
  private final UserMentionHydrator users;
  // save() 는 트랜잭션 경계를 직접 나눈다(위임 중 행 잠금 금지) — TransactionTemplate 용.
  private final PlatformTransactionManager txManager;

  /** 페이지 생성(말단 position). EDITOR 이상. */
  @Transactional
  public WikiPageDetail create(long callerId, long spaceId, CreatePageRequest req) {
    return create(callerId, spaceId, req, WikiPageKind.NOTE);
  }

  /** 종류를 정해 만든다(WP-1307) — HTML 문서는 {@link WikiHtmlPageService#create} 가 이것으로 만든 뒤 첫 원본을 넣는다. */
  @Transactional
  public WikiPageDetail create(
      long callerId, long spaceId, CreatePageRequest req, WikiPageKind kind) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    // WP-3468: 트리 락을 기다리는 사이 편집 권한을 잃었을 수 있다 — 잡은 뒤의 역할로 다시 판정한다. 공간의 멤버·부서 API 는 트리 락도
    // 잡지만(WP-3512) 프로젝트 노트 공간 맞추기와 AI 삭제는 잡지 않으므로, 부서 행·직접 멤버 행까지 잠가 커밋 전인 강등·내보내기를 기다린다(WP-3489).
    // 같은 트랜잭션이라 insertPage 가 트리 락을 다시 잡아도 된다.
    editorLocks.lockSpaces(callerId, spaceId);
    return insertPage(callerId, spaceId, req, kind);
  }

  /**
   * 역할 검사 없이 페이지를 만든다 — 서버가 스스로 만드는 페이지(프로젝트 노트 공간의 첫 「리포트」, WP-1480) 전용. 작성자(프로젝트 소유자)가 백필 시점에 공간
   * 멤버가 아닐 수 있어 사람의 요청 경로({@link #create})를 쓰지 못한다. 위치 계산·생성 알림 등 나머지는 같다. 같은 패키지 안에서만 부른다.
   */
  @Transactional
  WikiPageDetail createWithoutRoleCheck(long authorId, long spaceId, CreatePageRequest req) {
    return insertPage(authorId, spaceId, req, WikiPageKind.NOTE);
  }

  /** 페이지 생성 본체 — 호출자 권한은 부르는 쪽이 이미 확인했다. */
  private WikiPageDetail insertPage(
      long callerId, long spaceId, CreatePageRequest req, WikiPageKind kind) {
    // 루트·자식 모두 위치 계산부터 삽입까지 직렬화해 동시 생성이 같은 말단 위치를 받지 않게 한다(WP-1438).
    // 부모의 다른 스페이스 이동(WP-988)도 커밋을 기다린 뒤 검증해 옛 스페이스에 자식이 남지 않게 한다.
    pages.lockSpaceTree(spaceId);
    // #758: 생성 시점의 parentId 도 검증한다 — 이동만 막으면 "다른 공간 페이지를 부모로" 를 생성으로 그대로 만들 수 있다.
    if (req.parentId() != null) {
      requireParentInSpace(spaceId, req.parentId());
    }
    int pos = pages.nextPosition(spaceId, req.parentId());
    long id = pages.insert(spaceId, req.parentId(), req.title(), pos, kind);
    // 생성 응답의 version 으로 곧바로 본문을 저장하는 흐름(create_wiki_page → update_wiki_page)도 기준본이 있게 한다.
    WikiPageDetail detail = detailRecordingBase(id);
    // #724: 생성 사실을 스페이스 멤버에게 SSE 로 알려 열린 노트 화면이 즉시 갱신되도록 한다(AFTER_COMMIT fan-out).
    publisher.publishEvent(
        new WikiPageCreatedEvent(
            spaceId, id, req.parentId(), detail.title(), callerId, Instant.now()));
    return detail;
  }

  /** 공간 페이지 트리(경량). VIEWER 이상. */
  @Transactional(readOnly = true)
  public List<WikiPageSummary> listTree(long callerId, long spaceId) {
    perms.requireRole(spaceId, callerId, "VIEWER");
    return pages.listBySpace(spaceId);
  }

  /** 단건 상세(본문 + version). VIEWER 이상. 공유 토큰 없이 — {@link #get(long, long, String)}. */
  @Transactional(readOnly = true)
  public WikiPageDetail get(long callerId, long pageId) {
    return get(callerId, pageId, null);
  }

  /**
   * 단건 상세(본문 + version). VIEWER 이상 — 스페이스 멤버 역할 또는 공유 링크 권한(WP-579).
   *
   * @param shareToken 공유 화면이 보낸 {@link WikiShareAccess#HEADER}, 없으면 null(지금과 같은 멤버 판정)
   */
  @Transactional(readOnly = true)
  public WikiPageDetail get(long callerId, long pageId, String shareToken) {
    requireViewer(callerId, pageId, shareToken);
    return withUpdatedByName(
        pages.findDetail(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId)));
  }

  /**
   * 노트를 여는 조회에 마지막 수정자 이름을 얹는다(WP-1483 노트 머리 「AI 작성 · {이름} 수정」). 수정자가 없거나 사용자 행을 못 찾으면 이름 없이 — 화면은
   * 「수정 {시각}」만 보인다.
   */
  private WikiPageDetail withUpdatedByName(WikiPageDetail detail) {
    // 수정자와 잠근 사람(WP-3210)이 같으면 한 번만 조회한다.
    String updatedByName = nameOrNull(detail.updatedBy());
    String lockedByName =
        Objects.equals(detail.updatedBy(), detail.editLockedBy())
            ? updatedByName
            : nameOrNull(detail.editLockedBy());
    WikiPageDetail named = detail;
    if (updatedByName != null) {
      named = named.withUpdatedByName(updatedByName);
    }
    if (lockedByName != null) {
      named = named.withEditLockedByName(lockedByName);
    }
    return named;
  }

  /** 사용자 이름 — id 가 없거나 사용자 행을 못 찾으면 null(화면은 이름 없는 문구로 보인다). */
  private String nameOrNull(Long userId) {
    if (userId == null) {
      return null;
    }
    try {
      return users.summaryOf(userId).name();
    } catch (IllegalStateException e) {
      return null;
    }
  }

  /**
   * 멘션 하이드레이션용 상세 — {@link #get(long, long, String)} 과 같은 VIEWER 판정을 <b>한 번</b> 하고, 그 판정 결과의 멘션 가림
   * 권한을 함께 돌려준다(WP-579). 판정을 페이지 조회와 가림 권한 조회로 두 번 돌지 않게.
   */
  @Transactional(readOnly = true)
  public MentionSource mentionSource(long callerId, long pageId, String shareToken) {
    long spaceId =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    WikiShareGrant masking =
        shareAccess.effectiveAccess(spaceId, pageId, callerId, shareToken, "VIEWER").maskingGrant();
    WikiPageDetail page =
        pages.findDetail(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    return new MentionSource(page, masking);
  }

  /**
   * 멘션을 풀 페이지와 가림 권한.
   *
   * @param maskingGrant 공유 링크로 들어온 비멤버면 그 공유 권한(볼 수 없는 대상을 가린다), 멤버·토큰 없음이면 null
   */
  public record MentionSource(WikiPageDetail page, WikiShareGrant maskingGrant) {}

  /**
   * 페이지 상세 조회 + AI 병합 기준본 기록(스펙 §3.3). 기본은 기록한다 — 쿼리를 모르는 구버전 웹(캐시된 PWA)·MCP 가 이 version 으로 본문을 저장할
   * 때 병합 기준이 있어야 409 없이 합쳐진다. 새 웹 에디터는 본문을 REST 로 저장하지 않으므로 {@code recordBase=false}.
   */
  @Transactional
  public WikiPageDetail read(long callerId, long pageId, boolean recordBase) {
    return read(callerId, pageId, recordBase, null);
  }

  /** {@link #read(long, long, boolean)} + 공유 토큰(WP-579, nullable) — 공유 링크로 들어온 사람도 같은 규칙으로 읽는다. */
  @Transactional
  public WikiPageDetail read(long callerId, long pageId, boolean recordBase, String shareToken) {
    if (!recordBase) {
      return get(callerId, pageId, shareToken);
    }
    // 권한 검사(없는 페이지 404·권한 없음 403)를 기록보다 먼저 — 실패하면 아무것도 남기지 않는다.
    requireViewer(callerId, pageId, shareToken);
    return withUpdatedByName(detailRecordingBase(pageId));
  }

  /**
   * 채팅 앱 링크 카드(WP-896) — 노트를 열 때와 같은 VIEWER 판정(멤버 역할, 공유 토큰 없음) 뒤 제목·스페이스 이름만 읽는다. 볼 수 없는 페이지도 없는
   * 페이지와 같은 404 로 돌려 카드 요청으로 페이지 id 가 있는지 알 수 없게 한다. 비멤버의 「공간 없음」도 「페이지 없음」으로 바꾼다(WP-1165 — 지금은 전역
   * 처리기가 둘을 같은 문구로 내지만, 그 처리기에 기대지 않고 드라이브 카드와 같은 규칙을 여기서 지킨다).
   */
  @Transactional(readOnly = true)
  public WikiPageRepository.TitleInSpace linkCard(long callerId, long pageId) {
    // 권한 확인용 spaceId 를 같은 조회로 받는다 — requireViewer 처럼 따로 읽지 않는다(한 번 조회).
    WikiPageRepository.TitleInSpace card =
        pages.findTitleInSpace(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    try {
      shareAccess.effectiveRole(card.spaceId(), pageId, callerId, null, "VIEWER");
    } catch (WikiForbiddenException | WikiSpaceNotFoundException e) {
      throw new WikiPageNotFoundException(pageId);
    }
    return card;
  }

  /** 페이지 조회 권한 — 없는 페이지면 404, VIEWER 미만이면 403. 공유 토큰이 있으면 멤버·공유 중 높은 역할(WP-579). */
  private void requireViewer(long callerId, long pageId, String shareToken) {
    long spaceId =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    shareAccess.effectiveRole(spaceId, pageId, callerId, shareToken, "VIEWER");
  }

  /** 사람(웹) 저장 — {@link #save(long, long, SavePageRequest, boolean)} 의 ai=false. */
  public WikiPageDetail save(long callerId, long pageId, SavePageRequest req) {
    return save(callerId, pageId, req, false);
  }

  /**
   * 노트 저장. 동시 편집 도입(WP-171) 후 규칙:
   *
   * <ul>
   *   <li>제목만(body null): 버전 검사 없이 나중 값 우선(WP-290) — 파생 저장으로 version 이 수 초마다 올라 검사하면 409 가 잦다.
   *   <li>본문 포함 + 동기화 서버 켜짐: 실시간 문서가 원본이므로 DB 를 직접 덮지 않고, 요청 version 의 기준본 후보({@link
   *       #resolveBase})로 동기화 서버에 3-way 병합을 맡긴다(WP-289). 기준본이 만료됐고 현재 version 도 아니며 판
   *       기록(wiki_revision)에도 없으면 409. 응답 version 에는 병합본과 제출 본문을 함께 기준본으로 남긴다. AI 적용 직전 스냅샷은 동기화
   *       서버의 snapshot 저장이 남긴다.
   *   <li>본문 포함 + 동기화 서버 꺼짐(테스트·비상): 기존 낙관적 저장(version 필수). 리비전은 collab 경로와 같은 시간 규칙.
   * </ul>
   *
   * <p><b>트랜잭션 경계가 load-bearing 이다.</b> 이 메서드는 의도적으로 {@code @Transactional} 이 아니다. 위임 경로에서 동기화 서버는
   * 응답 전에 이 API 의 {@code PUT /internal/wiki/pages/{id}/doc} 로 같은 wiki_page 행을 갱신한다. 제목 저장과 위임을 한
   * 트랜잭션에 두면 제목 UPDATE 의 행 잠금을 쥔 채 그 콜백을 기다려 매 저장이 타임아웃까지 막힌다(구버전 웹·MCP 는 제목과 본문을 늘 함께 보낸다). 그래서 ①
   * 권한 확인·기준본 해석·제목 저장을 자기 트랜잭션으로 먼저 커밋하고 ② 트랜잭션 밖에서 위임한 뒤 ③ 짧은 트랜잭션으로 응답 판의 기준본을 남기고 응답을 만든다. 위임이
   * 실패하면 제목은 이미 커밋된 채 남고 본문 저장만 503 으로 실패한다(본문을 조용히 버리지 않는다).
   *
   * @param ai MCP·채팅 비서 등 AI 경로면 true — 동기화 서버가 ✦ 표시·스냅샷 귀속에 쓴다
   */
  public WikiPageDetail save(long callerId, long pageId, SavePageRequest req, boolean ai) {
    return save(callerId, pageId, req, ai, null);
  }

  /**
   * {@link #save(long, long, SavePageRequest, boolean)} + 공유 토큰(WP-579, nullable). 공유 링크 권한은
   * <b>제목만</b> 저장(body null)에 쓴다 — 설계 「접근 판정」이 공유 경로로 받아들이는 저장은 제목 PUT 뿐이고, 공유 화면의 본문 편집은 동기화
   * 서버(collab-access)로 간다. 본문을 실은 요청은 토큰을 무시하고 지금처럼 멤버 EDITOR 를 요구한다.
   */
  public WikiPageDetail save(
      long callerId, long pageId, SavePageRequest req, boolean ai, String shareToken) {
    String titleShareToken = req.body() == null ? shareToken : null;
    // WP-327: 새 웹은 편집 중인 본문을 PUT 하지 않으므로(동기화 서버로 저장) 사람(ai=false)의 본문 PUT 은 캐시된 구버전 PWA 와
    // 새 웹의 「HTML 파일로 새 노트」 처음 본문 심기(WP-1241 — 만든 직후 그 version 으로 한 번)뿐이다. 구버전이 사라졌는지 볼 때는 심기를 빼고 본다
    // — 심기는 늘 만든 직후 페이지의 첫 본문 저장이다. 제출 본문 기준본 후보(submitted_body)를 걷어낼 시점을 판단하는 근거. id 만 남긴다.
    if (req.body() != null && !ai) {
      log.info("wiki.legacy_body_save page={} user={}", pageId, callerId);
    }
    boolean delegate = req.body() != null && collabProps.enabled();
    TransactionTemplate tx = new TransactionTemplate(txManager);
    if (!delegate) {
      return tx.execute(
          s -> {
            // WP-3210: 제목만·전체 폭만 담은 요청도 쓰기다 — 본문이 없어도 잠금이면 거절한다.
            WikiPageDetail current = loadForWrite(callerId, pageId, titleShareToken);
            return saveInTx(current, callerId, req);
          });
    }
    // snapshot 은 AI 적용일 때만(판정 R8) — 동기화 서버의 적용 저장이 직전 판을 리비전으로 남긴다. 사람 저장은 시간 규칙(5분 정적·30분)이
    // 판단하므로 req.snapshot 은 무시한다.
    // WP-3210: 동기화 서버에 위임하기 전(① 트랜잭션의 로드)에 잠금을 거절한다 — 제목 커밋·위임이 일어나지 않는다.
    return delegatedSave(
        tx,
        callerId,
        pageId,
        req,
        () -> {
          return loadForWrite(callerId, pageId, null);
        },
        true,
        ai,
        ai);
  }

  /**
   * 본문 위임 저장 ①~③ — 사람 저장({@link #save(long, long, SavePageRequest, boolean, String)})과 서버 저장({@link
   * #saveAsSystem})이 공유한다. 둘은 ①의 페이지 로드(권한 검사 여부)와 스냅숏 판단만 다르다.
   *
   * @param load ① 트랜잭션 안에서 페이지를 읽는다(사람 경로는 EDITOR 검사 포함)
   * @param byUser 사람 요청 경로면 true — 제목 UPDATE 가 「아직 풀려 있음」도 보고(WP-3210), 동기화 서버가 저장을 확정할 때 actorId 의
   *     편집 권한을 다시 확인한다(WP-3524). 서버 쓰기는 false(잠금 무시·확인 없음 — 작성자가 멤버가 아닐 수 있다)
   * @param snapshot 동기화 서버가 적용 직전 판을 리비전으로 남길지
   */
  private WikiPageDetail delegatedSave(
      TransactionTemplate tx,
      long actorId,
      long pageId,
      SavePageRequest req,
      Supplier<WikiPageDetail> load,
      boolean byUser,
      boolean ai,
      boolean snapshot) {
    // 호출자가 트랜잭션을 열어 두었으면 ①이 거기에 합류해 제목 행 잠금이 위임 내내 남는다 — 교착 대신 즉시 실패시킨다.
    if (TransactionSynchronizationManager.isActualTransactionActive()) {
      throw new IllegalStateException("동기화 서버 본문 위임은 트랜잭션 밖에서 호출해야 합니다: page=" + pageId);
    }
    // ① 로드(권한 확인) + 기준본 해석 + 제목 커밋. 기준본이 없으면(만료) 여기서 409 — 제목 커밋·위임 전이라 아무것도 남기지 않는다.
    //    작성자 표시 이름도 여기서(트랜잭션 안 — RLS GUC 필요) 구해 둔다. AGENT 주체(MCP·비서 계정)면 에이전트 자신의 이름이다.
    Delegation d =
        tx.execute(
            s -> {
              WikiPageDetail current = requireNote(load.get());
              requireVersionPresent(req, pageId);
              MergeBase base = resolveBase(current, req.version());
              saveTitleIfPresent(current, req, actorId, byUser);
              return new Delegation(base, users.summaryOf(actorId).name(), current);
            });

    // ② 트랜잭션 밖에서 병합 위임(동기화 서버가 이 API 의 PUT /doc 으로 같은 행을 갱신한다 — 잠금 금지). 실패·타임아웃이면 예외로
    //    끝나 ③의 기준본 기록도 하지 않는다(결과를 모르는 판을 기준으로 남기지 않는다).
    //    본문 저장은 공유 토큰을 받지 않으므로(① 이 멤버 역할로 판정) 확인도 토큰 없이 한다.
    Supplier<CollabApplyResult> apply =
        () ->
            collab.applyMarkdown(
                TenantContext.require(),
                pageId,
                d.base(),
                req.body(),
                actorId,
                d.actorName(),
                ai,
                snapshot,
                false,
                byUser,
                null);
    CollabApplyResult applied =
        byUser ? applyAsEditor(tx, pageId, actorId, null, apply) : apply.get();

    // ③ 응답 판의 기준본을 남기고 응답을 만든다.
    return finishDelegation(tx, pageId, d.current(), req.title(), req.body(), actorId, applied);
  }

  /**
   * 정한 기준본으로 3-way 병합한다(WP-3233 회의록 넣기·되돌리기). 사람 저장({@link #save})과 달리 기준본을 version 으로 찾지 않고 호출자가 준
   * baseBody 문자열을 그대로 동기화 서버에 보낸다 — 그래야 「넣기 전 본문→조립한 본문」의 차이만 얹고, 되돌릴 때 「조립한 본문→넣기 전 본문」의 차이만
   * 뺀다(그사이 동료가 쓴 줄은 남는다). 트랜잭션 밖에서 불러야 한다({@link #delegatedSave} 와 같은 이유).
   *
   * <p>언제나 ai=true, snapshot=true — 사람 병합의 snapshot 은 동기화 서버가 남기지 않아, 되돌릴 때 사라진 수정이 기록에 없게 된다. 동기화
   * 서버가 꺼졌으면 현재 본문이 baseBody 와 같을 때만 newBody 로 바꾸고 아니면 409.
   *
   * @param allowEmpty true 면 빈 newBody 도 받는다(기준본의 내용만 빼는 되돌리기)
   */
  public WikiPageDetail applyFromBase(
      long callerId, long pageId, String baseBody, String newBody, boolean allowEmpty) {
    if (TransactionSynchronizationManager.isActualTransactionActive()) {
      throw new IllegalStateException("동기화 서버 본문 위임은 트랜잭션 밖에서 호출해야 합니다: page=" + pageId);
    }
    TransactionTemplate tx = new TransactionTemplate(txManager);
    if (!collabProps.enabled()) {
      // 비위임(동기화 서버 꺼짐): 병합할 수 없으니 현재 본문이 기준본과 같을 때만 바꾼다. 스냅숏은 AI 사유.
      return tx.execute(
          s -> {
            WikiPageDetail current = requireNote(loadForWrite(callerId, pageId));
            // 위임 경로(동기화 서버)와 같게 — 내용이 있는 노트를 allowEmpty 없이 빈 본문으로 바꾸는 요청은 400 으로 거절한다.
            if (!allowEmpty && newBody.isBlank() && !current.body().isBlank()) {
              throw new CollabBodyRejectedException(
                  "빈 본문은 내용이 있는 노트에 적용할 수 없습니다. 노트 전체 본문을 보내 주세요.", null);
            }
            if (!baseBody.equals(current.body())) {
              throw new WikiConflictException(pageId);
            }
            return saveInTx(
                current,
                callerId,
                new SavePageRequest(null, newBody, current.version(), false),
                RevisionReason.AI);
          });
    }
    // ① 트랜잭션 안에서 로드(EDITOR·잠금·HTML 문서 거절)와 작성자 이름 — 기준본은 해석하지 않고 주어진 문자열을 쓴다.
    Delegation d =
        tx.execute(
            s -> {
              WikiPageDetail current = requireNote(loadForWrite(callerId, pageId));
              return new Delegation(
                  new MergeBase(baseBody, null), users.summaryOf(callerId).name(), current);
            });
    // ② 트랜잭션 밖에서 병합 위임.
    CollabApplyResult applied =
        applyAsEditor(
            tx,
            pageId,
            callerId,
            null,
            () ->
                collab.applyMarkdown(
                    TenantContext.require(),
                    pageId,
                    d.base(),
                    newBody,
                    callerId,
                    d.actorName(),
                    true,
                    true,
                    allowEmpty,
                    true,
                    null));
    // ③ 응답 판 기준본 기록 — 병합 뒤 본문이 제출 본문(newBody)과 다를 수 있어 둘 다 후보로 남긴다.
    return finishDelegation(tx, pageId, d.current(), null, newBody, callerId, applied);
  }

  /**
   * 권한 확인을 요청한 동기화 서버 적용(WP-3524) — 본문 저장·회의록 병합·버전 복원이 공유한다. 저장 확정 때 편집 권한이 없어 거절되면 새 트랜잭션에서 다시
   * 판정해 호출자에게 지금의 권한 오류(멤버 아님 404, 보기 전용 403)로 답한다. 그사이 권한이 돌아왔어도 아무것도 저장되지 않았으므로 성공이 아니라 403. 권한이
   * 바뀌는 중(409)은 그대로 나간다. 트랜잭션 밖에서 부른다.
   *
   * <p>동기화 서버가 바뀐 것이 없어 저장 없이 답하면(unchanged) 저장 확정의 권한 확인이 없었다 — 본문을 돌려주기 전에 새 트랜잭션에서 다시 확인하고, 권한이
   * 없으면 {@link WikiEditPermissionLostException}(403).
   *
   * @param shareToken apply 가 동기화 서버에 실은 공유 토큰(멤버 권한이면 null) — 두 재판정도 같은 토큰으로 한다(로그 금지)
   * @param apply requireEditor=true 로 부르는 적용
   */
  CollabApplyResult applyAsEditor(
      TransactionTemplate tx,
      long pageId,
      long callerId,
      String shareToken,
      Supplier<CollabApplyResult> apply) {
    CollabApplyResult applied;
    try {
      applied = apply.get();
    } catch (WikiEditPermissionLostException e) {
      // 수정 잠금은 보지 않는다 — 권한 거절의 답이 잠금 오류에 가려지지 않게.
      Long spaceId = tx.execute(s -> shareAccess.lockForEdit(pageId, callerId, shareToken));
      throw new WikiForbiddenException(spaceId, callerId);
    }
    if (applied.isUnchanged()) {
      tx.executeWithoutResult(s -> shareAccess.lockForEditOrLost(pageId, callerId, shareToken));
    }
    return applied;
  }

  /**
   * 서버가 쓰는 본문 저장(WP-1483 프로젝트 리포트·템플릿) — {@link #save(long, long, SavePageRequest, boolean)} 의
   * 위임/비위임 두 경로를 그대로 따르되 공간 역할 검사를 하지 않는다. 실행기에는 사용자 세션이 없고, 작성자(리포트 작성자 규칙 — 소유자 또는 가장 작은 OWNER
   * id)나 설정한 ADMIN 이 공간 멤버가 아닐 수 있어서다. 같은 패키지의 {@link WikiSystemPageWriter} 만 부른다.
   *
   * <p>트랜잭션 밖에서 불러야 한다(위임 경로는 {@link #save} 와 같은 이유로 막는다). 비위임 경로(동기화 서버 꺼짐)에서 snapshot 이면 시간 규칙과
   * 무관하게 직전 판을 남긴다 — AI 쓰기면 AI, 아니면(템플릿 되돌리기) RESTORE 사유.
   *
   * @param ai AI 가 쓴 본문이면 true(동기화 서버의 ✦ 표시)
   * @param snapshot 적용 직전 판을 리비전으로 남길지
   */
  WikiPageDetail saveAsSystem(
      long authorId, long pageId, SavePageRequest req, boolean ai, boolean snapshot) {
    boolean delegate = req.body() != null && collabProps.enabled();
    TransactionTemplate tx = new TransactionTemplate(txManager);
    if (!delegate) {
      RevisionReason forced = snapshot ? (ai ? RevisionReason.AI : RevisionReason.RESTORE) : null;
      // WP-3210: 서버 쓰기는 수정 잠금을 보지 않는다(잠겨도 리포트 페이지는 계속 쓴다는 판정) — 읽은 뒤 사람이 잠가도 409 로 실패하지 않게 false.
      // WP-3416: 사람 저장(loadForEdit)과 같이 노트 행을 먼저 쥔다 — 판 기록을 먼저 넣으면 겹친 사람 저장과 서로 기다려 교착할 수 있다.
      return tx.execute(
          s -> {
            pages.lockSpaceId(pageId);
            return saveInTx(loadUnchecked(pageId), authorId, req, forced, false);
          });
    }
    // 역할 검사 없는 로드로 사람 경로와 같은 ①~③ — 스냅숏은 부른 쪽이 정한다(템플릿 되돌리기는 사람 쓰기지만 직전 판을 남긴다).
    // WP-3210: 잠금 조건 없이(false) — 위와 같은 이유.
    return delegatedSave(
        tx, authorId, pageId, req, () -> loadUnchecked(pageId), false, ai, snapshot);
  }

  /** 역할 검사 없이 페이지 상세를 읽는다(서버 쓰기 전용). 없으면 404. 트랜잭션 안에서 호출. */
  private WikiPageDetail loadUnchecked(long pageId) {
    return pages.findDetail(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
  }

  /**
   * 위임 ③ — 동기화 서버 적용이 끝난 뒤 응답 판의 기준본을 남기고 응답 상세를 만든다. 본문 저장 위임과 버전 복원(WP-297, {@link
   * WikiRevisionService#restore})이 공유한다.
   *
   * @param current ①에서 읽은 상세(응답 재조회 실패 시 대체)
   * @param newTitle 이번 요청이 바꾼 제목(없으면 null — 대체 응답에 ①의 제목을 쓴다)
   * @param submittedBody 이번에 제출한 본문 — 응답 판의 제출 본문 기준본 후보
   */
  WikiPageDetail finishDelegation(
      TransactionTemplate tx,
      long pageId,
      WikiPageDetail current,
      String newTitle,
      String submittedBody,
      long callerId,
      CollabApplyResult applied) {
    // ③ 여기부터 본문은 이미 저장됐다 — 무엇이 실패해도 저장 성공(동기화 서버 version)으로 답한다(거짓 500 이면 호출자가 재시도해 중복 적용).
    //    응답 판 기준본 기록은 최선 노력: 자기 트랜잭션으로 시도하고(실패한 SQL 은 트랜잭션을 깨므로 응답 조회와 분리) 실패하면 경고만 남긴다.
    //    persisted=false(적용은 됐지만 동기화 서버의 즉시 저장이 시간 안에 끝나지 않음 — 재시도가 저장한다)도 성공이다. 돌려받은 version 은
    //    적용분이 없는 판이라 이 본문의 기준본으로 남기지 않는다.
    if (!applied.isPersisted()) {
      log.warn("동기화 서버 적용 저장 미완료(적용됨, 재시도 저장 예정): page={} version={}", pageId, applied.version());
    } else {
      try {
        tx.executeWithoutResult(
            s -> bodies.recordApplied(pageId, applied.version(), applied.body(), submittedBody));
      } catch (RuntimeException e) {
        log.warn("기준본 기록 실패(저장은 성공): page={} version={}", pageId, applied.version(), e);
      }
    }
    return appliedDetail(tx, pageId, current, newTitle, callerId, applied);
  }

  /**
   * 위임 저장의 응답 상세 — 재조회에 동기화 서버가 저장한 body·version 을 덮는다. 재조회가 실패하면(DB 일시 장애·그새 삭제) ①에서 읽은 상세에 이번
   * 제목·본문을 얹어 답한다 — 이미 저장된 변경을 500·404 로 보이지 않게.
   */
  private WikiPageDetail appliedDetail(
      TransactionTemplate tx,
      long pageId,
      WikiPageDetail c,
      String newTitle,
      long callerId,
      CollabApplyResult applied) {
    try {
      return tx.execute(
          s ->
              pages
                  .findDetailWithBody(pageId, applied.body(), applied.version())
                  .orElseThrow(() -> new WikiPageNotFoundException(pageId)));
    } catch (RuntimeException e) {
      log.warn("저장 응답 재조회 실패 — ① 상세로 답한다(저장은 성공): page={}", pageId, e);
      return new WikiPageDetail(
          c.id(),
          c.spaceId(),
          c.parentId(),
          newTitle != null ? newTitle : c.title(),
          applied.body(),
          applied.version(),
          callerId,
          OffsetDateTime.now(),
          c.aiLastUsedAt(),
          c.aiLastAction(),
          c.shared(),
          c.shareExpired(),
          c.fullWidth(),
          c.kind(),
          c.html(),
          null,
          c.editLockedBy(),
          c.editLockedAt(),
          null);
    }
  }

  /** 위임 ①의 결과 — 병합 기준본 후보, 적용 주체 표시 이름, ①에서 읽은 상세(응답 재조회 실패 시 대체). */
  private record Delegation(MergeBase base, String actorName, WikiPageDetail current) {}

  /**
   * 요청 version 의 병합 기준본 후보(스펙 §5.1-1).
   *
   * <ol>
   *   <li>기록이 있고 1시간 안이면 그 행(실제 본문 + 있으면 제출 본문). 현재 version 의 기록은 오래돼도 쓴다 — 제출 본문 후보를 잃으면 자기 본문에서
   *       이어 쓰는 구버전 웹의 다음 저장이 남의 수정을 지운다.
   *   <li>기록이 없어도 현재 version 이면 현재 본문이 곧 그 판이다(배포 전에 페이지를 연 구버전 웹).
   *   <li>기준본이 없거나 만료여도 그 판이 판 기록(wiki_revision)에 본문과 함께 있으면 그 본문을 기준으로 쓴다(제출 본문 후보 없음).
   *   <li>그 밖 — 409. 무엇을 기준으로 고쳤는지 모르는 본문으로 실시간 문서를 덮지 않는다. 문구는 사유별로 — 현재보다 새 판(잘못된 version), 기록
   *       없음(이 API 로 읽지 않은 판·정리됨), 만료(읽은 지 1시간 초과).
   * </ol>
   */
  private MergeBase resolveBase(WikiPageDetail current, int version) {
    long pageId = current.id();
    boolean isCurrent = version == current.version();
    if (version > current.version()) {
      throw WikiBaseExpiredException.newerThanCurrent(pageId, version, current.version());
    }
    Optional<WikiBodyHistoryRepository.BaseRow> row = bodies.find(pageId, version);
    // 1시간 만료는 조회에서 DB 시계로 판정한 fresh 로 본다 — read_at 이 DB now() 로 찍혀 앱 시계와 견주면 시계 차이만큼 밀린다(WP-1033).
    if (row.isPresent() && (isCurrent || row.get().fresh())) {
      return new MergeBase(row.get().body(), row.get().submittedBody());
    }
    if (isCurrent) {
      return new MergeBase(current.body(), null);
    }
    // 기준본이 없거나 만료여도 그 판이 판 기록에 남아 있으면 그 본문을 기준으로 쓴다(WP-2507).
    // 제출 본문 후보는 기준본 행이 있을 때만 알 수 있다. HTML 문서 판(html 있음 — body 는 뽑은 글자뿐)·본문 null 은 기준이 못 되어 409.
    Optional<String> revisionBody =
        revisions.find(pageId, version).filter(r -> r.html() == null).map(r -> r.body());
    if (revisionBody.isPresent()) {
      // 기준본 행이 만료로 남아 있으면 그 행의 본문·제출 본문 후보를 그대로 쓴다 — 제출 본문에서 이어 쓰는 저장이
      // 병합본에 섞인 남의 수정을 지운 것으로 처리되지 않게. 행이 없을 때만 판 기록 본문(제출 본문 후보 없음).
      return row.isPresent()
          ? new MergeBase(row.get().body(), row.get().submittedBody())
          : new MergeBase(revisionBody.get(), null);
    }
    throw row.isPresent()
        ? WikiBaseExpiredException.expired(pageId, version)
        : WikiBaseExpiredException.notFound(pageId, version);
  }

  /** 본문 저장에는 기준 version 이 필요하다 — 없으면 400(위임·기존 낙관적 저장 공통). */
  private static void requireVersionPresent(SavePageRequest req, long pageId) {
    if (req.version() == null) {
      throw new IllegalArgumentException("본문을 저장하려면 version 이 필요합니다");
    }
  }

  /**
   * 제목이 있으면 버전 검사 없이 저장하고(나중 값 우선, WP-290) SSE 로 알린다. 트랜잭션 안에서 호출.
   *
   * @param requireUnlocked 사람 경로면 true — 읽은 뒤 잠겼으면 UPDATE 가 막고 409(WP-3210). 서버 쓰기는 false(잠금 무시)
   */
  private void saveTitleIfPresent(
      WikiPageDetail current, SavePageRequest req, long callerId, boolean requireUnlocked) {
    if (req.title() != null) {
      pages.saveTitle(current.id(), req.title(), callerId, requireUnlocked);
      bodyEffects.publishUpdated(current.id(), callerId);
    }
  }

  /**
   * 「전체 폭」이 요청에 있고 지금 값과 다르면 저장하고 SSE 로 알린다(WP-793). 트랜잭션 안에서 호출. 제목과 같은 자리·같은 권한이지만 보기 설정이라
   * version·수정자·수정 시각·버전 기록은 건드리지 않는다. SSE 는 제목 저장과 같은 {@code wiki.page.updated} — 다른 접속자의 웹이 페이지를
   * 다시 읽어 폭이 바로 따라온다(제목도 바꿨다면 saveTitleIfPresent 가 이미 보냈으므로 중복 발행하지 않는다). 본문 없는 요청에서만 부른다 — 폭은 웹 ⋯
   * 메뉴만 보내고 늘 본문 없이 오며, 본문과 함께 온 fullWidth 는 무시한다({@link SavePageRequest}).
   */
  private void saveFullWidthIfPresent(
      WikiPageDetail current, SavePageRequest req, long callerId, boolean requireUnlocked) {
    if (req.fullWidth() == null) {
      return;
    }
    // WP-3210: 제목과 같게 — 사람 경로(requireUnlocked)는 읽은 뒤 잠겼으면 409.
    // WP-3413: 「지금 값」은 읽어 둔 current 가 아니라 저장소가 행을 잠그고 비교한다.
    boolean changed = pages.saveFullWidth(current.id(), req.fullWidth(), requireUnlocked);
    if (changed && req.title() == null) {
      bodyEffects.publishUpdated(current.id(), callerId);
    }
  }

  /**
   * 마크다운 본문을 저장·병합할 수 있는 노트인지(WP-1307) — HTML 문서면 409. HTML 문서의 원본은 {@link WikiHtmlPageService} 로만
   * 바꾼다(여기로 오면 body 의 뽑은 글자만 바뀌어 원본과 어긋난다). 제목·전체 폭만 바꾸는 요청은 종류와 무관해 이 검사를 거치지 않는다.
   */
  static WikiPageDetail requireNote(WikiPageDetail page) {
    if (page.kind() == WikiPageKind.HTML) {
      throw new WikiPageKindMismatchException("HTML 문서의 본문은 원본 HTML 저장으로만 바꿀 수 있습니다");
    }
    return page;
  }

  /**
   * 수정 잠금이 켜진 페이지면 거절한다(WP-3210) — 제목·본문·전체 폭·복원·HTML 저장 등 쓰기 경로가 loadForEdit 뒤에 부른다. 잠금은 권한이 아니라
   * 쓰기를 막는 표지라 이동·삭제·공유 같은 경로는 부르지 않는다.
   *
   * @throws WikiPageEditLockedException 잠겨 있을 때(409 PAGE_EDIT_LOCKED)
   */
  public void requireNotEditLocked(WikiPageDetail page) {
    if (page.editLocked()) {
      throw new WikiPageEditLockedException(page.id());
    }
  }

  /**
   * 수정 잠금을 켜거나 끈다(WP-3210). 권한은 그 페이지 편집 권한(loadForEdit 와 같다 — 스페이스 EDITOR 이상 또는 편집 공유). 이미 그 상태면
   * 아무것도 바꾸지 않고(기록·SSE·재검증 없음) 지금 상세를 돌려준다. 그 판정은 노트 행을 쥔 뒤 읽은 값으로 하므로 겹친 켜기·끄기는 나중 요청이
   * 남는다(WP-3416). 잠그려는데 남이 살아 있는 HTML 편집 세션을 쥐고 있으면 409(HTML_LOCKED) — 내 세션이면 잠그고, 그 세션의 원본 저장은 이후
   * PAGE_EDIT_LOCKED 로 거절된다. 바뀌면 현재 본문을 그대로 버전 기록 행(켬/끔)으로 남기고, 다른 접속자의 웹이 다시 읽도록 SSE 를, 열린 동시 편집
   * 연결의 역할을 다시 판정하도록 재검증 이벤트를 커밋 뒤에 보낸다.
   */
  @Transactional
  public WikiPageDetail setEditLock(long callerId, long pageId, boolean locked, String shareToken) {
    WikiPageDetail current = loadForEdit(callerId, pageId, shareToken);
    if (current.editLocked() == locked) {
      return withUpdatedByName(current);
    }
    if (locked && current.kind() == WikiPageKind.HTML) {
      htmlLocks
          .liveHolderOtherThan(pageId, callerId)
          .ifPresent(
              h -> {
                throw new WikiHtmlLockedException(
                    h.userId(), h.userName(), h.userName() + " 님이 편집 중 — 저장하거나 취소한 뒤 잠글 수 있습니다");
              });
    }
    int version = pages.saveEditLock(pageId, locked ? callerId : null);
    // 켬/끔 기록은 버전 기록(wiki_revision, version 키)이 아니라 별도 로그에 남긴다 — 목록 조회가 시각 순으로 섞어 보여 준다.
    lockLog.insert(pageId, callerId, locked, version);
    bodyEffects.publishUpdated(pageId, callerId);
    publisher.publishEvent(new WikiPageEditLockChangedEvent(TenantContext.require(), pageId));
    return withUpdatedByName(loadUnchecked(pageId));
  }

  /** 쓰기 경로용 로드 — {@link #loadForEdit(long, long, String)} 뒤 수정 잠금이면 거절한다(WP-3210). 트랜잭션 안에서 호출. */
  WikiPageDetail loadForWrite(long callerId, long pageId, String shareToken) {
    WikiPageDetail current = loadForEdit(callerId, pageId, shareToken);
    requireNotEditLocked(current);
    return current;
  }

  /** {@link #loadForWrite(long, long, String)} 공유 토큰 없이. */
  WikiPageDetail loadForWrite(long callerId, long pageId) {
    return loadForWrite(callerId, pageId, null);
  }

  /** 페이지를 읽고 EDITOR 이상인지 확인한다. 트랜잭션 안에서 호출. */
  WikiPageDetail loadForEdit(long callerId, long pageId) {
    return loadForEdit(callerId, pageId, null);
  }

  /**
   * {@link #loadForEdit(long, long)} + 공유 토큰(nullable) — 멤버·공유 중 높은 역할이 EDITOR 이상인지(WP-579). 돌아온 뒤
   * 노트 행은 트랜잭션 끝까지 잠겨 있고, 돌려주는 상세는 잠근 뒤 읽은 값이다(WP-3416).
   *
   * <p>권한 확인과 행 잠금의 순서·교착하지 않는 까닭은 {@link WikiShareAccess#lockForEdit} 에 있다. 상세는 잠근 뒤에 읽어 「이미 그 상태」
   * 판정(수정 잠금·HTML 저장)도 최신 값으로 한다. 판 기록도 노트 행을 쥔 뒤에 넣는다.
   */
  private WikiPageDetail loadForEdit(long callerId, long pageId, String shareToken) {
    shareAccess.lockForEdit(pageId, callerId, shareToken);
    return pages.findDetail(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
  }

  /**
   * 위임하지 않는 저장(트랜잭션 안). 제목만이면 버전 무관 저장, 본문이 있으면 기존 낙관적 저장. 본문이 바뀌면 동기화 서버 경로와 같은 시간 규칙({@link
   * WikiCollabDocService#timedReason})으로 직전 판을 리비전으로 남긴다 — 기준 시각은 wiki_page.updated_at(이 경로엔
   * wiki_page_doc 이 없다). req.snapshot 은 무시한다(판정 R8).
   */
  WikiPageDetail saveInTx(WikiPageDetail current, long callerId, SavePageRequest req) {
    return saveInTx(current, callerId, req, null);
  }

  /**
   * {@link #saveInTx(WikiPageDetail, long, SavePageRequest)} 에 스냅샷 사유를 강제한다 — 버전 복원(WP-297, {@link
   * WikiRevisionService#restore} 의 꺼진 경로)이 시간 규칙과 무관하게 직전 판을 RESTORE 로 남길 때.
   *
   * @param forcedReason 시간 규칙 대신 쓸 스냅샷 사유, null 이면 시간 규칙
   */
  WikiPageDetail saveInTx(
      WikiPageDetail current, long callerId, SavePageRequest req, RevisionReason forcedReason) {
    return saveInTx(current, callerId, req, forcedReason, true);
  }

  /**
   * {@link #saveInTx(WikiPageDetail, long, SavePageRequest, RevisionReason)} 에 수정 잠금 쓰기 조건을
   * 정한다(WP-3210). 사람 경로(저장·복원)는 위 두 오버로드로 늘 true, 서버 쓰기({@link #saveAsSystem})만 false 로 부른다 — 읽은
   * 상태로 정하면 서버 쓰기가 읽은 뒤 잠긴 페이지에서 409 로 실패한다.
   *
   * @param requireUnlocked true 면 UPDATE 가 「아직 풀려 있음」도 보고, 그 사이 잠겼으면 409 PAGE_EDIT_LOCKED
   */
  WikiPageDetail saveInTx(
      WikiPageDetail current,
      long callerId,
      SavePageRequest req,
      RevisionReason forcedReason,
      boolean requireUnlocked) {
    long pageId = current.id();
    if (req.body() == null) {
      // 제목만 — 기준본을 남기지 않는다(제목 저장마다 본문 전체 사본을 쓰지 않게). 응답 version 이 현재인 동안은 현재 본문이 곧 기준이다.
      saveTitleIfPresent(current, req, callerId, requireUnlocked);
      saveFullWidthIfPresent(current, req, callerId, requireUnlocked);
      return pages.findDetail(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    }
    requireNote(current);
    requireVersionPresent(req, pageId);

    snapshotIfDue(current, req.body(), forcedReason);

    String body = req.body();
    // WP-3210: 사람 경로면 「아직 풀려 있음」도 쓰기 조건 — 저장 도중 잠기면 0 행이 되고 잠금 409 로 알린다.
    // 서버 쓰기(saveAsSystem)는 조건 없이 쓴다(잠겨도 리포트 페이지는 계속 쓴다는 판정).
    // WP-3339: 요청에 제목이 없으면 null 을 그대로 넘긴다 — 앞서 읽은 current.title() 을 다시 쓰면 동시에 바뀐 제목을 덮는다.
    int affected =
        pages.saveIfVersion(pageId, req.title(), body, req.version(), callerId, requireUnlocked);
    if (affected == 0) {
      if (requireUnlocked) {
        pages.throwIfEditLocked(pageId);
      }
      throw new WikiConflictException(pageId);
    }
    // 백링크 교체·첨부 영구화/강등·SSE — 동기화 서버 파생 저장과 같은 후처리(WikiBodyEffects).
    bodyEffects.afterBodySaved(pageId, body, callerId);
    return detailRecordingBase(pageId);
  }

  /**
   * 동기화 서버가 꺼진 경로의 스냅샷 — 강제 사유(복원)가 있으면 그것, 없으면 시간 규칙. 본문이 그대로거나 비었으면(판정 R6) 남기지 않는다. 누적 편집자를 따로
   * 기록하지 않는 경로라 그 판의 편집자는 직전 수정자 하나, 본문이 바뀐 시각은 wiki_page.updated_at 이다.
   *
   * <p>한계: wiki_page.updated_at 은 제목만 바꾸는 저장도 갱신하므로, 이 경로에선 제목 저장이 정적 간격의 기준 시각을 리셋한다(collab 경로의
   * body_changed_at 과 다름). 동기화 서버가 꺼진 테스트·비상 경로 전용이라 감수한다.
   *
   * <p>한계: 이 경로의 AI(MCP) 본문 저장도 시간 규칙만 따른다 — AI 사유 리비전(✦)과 AI 귀속을 남기지 않는다(AI 스냅샷은 동기화 서버 경로 전용).
   */
  private void snapshotIfDue(WikiPageDetail current, String newBody, RevisionReason forcedReason) {
    if (newBody.equals(current.body()) || current.body().isBlank()) {
      return;
    }
    RevisionReason reason =
        forcedReason != null
            ? forcedReason
            // 기준 시각 updated_at·리비전 created_at 모두 DB now() 로 찍히므로 판정도 DB 시계로 잰다(앱 시계면 시계 차이만큼 5분 경계가
            // 밀린다).
            : WikiCollabDocService.timedReason(
                revisions.dbNow(),
                current.updatedAt(),
                () -> revisions.latestCreatedAt(current.id()));
    if (reason != null) {
      revisions.snapshot(
          current, reason, RevisionBasis.editorsOf(current.updatedBy()), null, current.updatedAt());
    }
  }

  /** 응답으로 돌려줄 상세를 읽고 그 판을 기준본으로 남긴다 — 한 SQL 문(응답 version 으로 이어 저장할 수 있게). 권한 검사는 호출자 몫. */
  private WikiPageDetail detailRecordingBase(long pageId) {
    return pages
        .findDetailRecordingBase(pageId)
        .orElseThrow(() -> new WikiPageNotFoundException(pageId));
  }

  /**
   * #736 AI 생성 attribution 기록. {@link WikiAiService} 의 스트림 완료(delta 1개 이상 전달된 완료/취소/에러) 지점에서 호출되는
   * 유일한 기록 지점 — PUT 저장 경로에서는 기록하지 않는다(§3, 중복 기록 방지). 권한/버전 체크 없이 컬럼 2개만 갱신하는 {@link
   * WikiPageRepository#recordAiUsage} 를 그대로 위임.
   */
  @Transactional
  public void recordAiUsage(long pageId, WikiAiAction action) {
    pages.recordAiUsage(pageId, action.wire(), Instant.now().atOffset(java.time.ZoneOffset.UTC));
  }

  /**
   * 트리 이동(parent/position 변경) + 형제 재배열로 타이 제거. EDITOR 이상. targetSpaceId 가 지금 스페이스와 다르면 다른 스페이스로
   * 옮긴다(WP-988 — 대상 스페이스도 EDITOR 이상).
   */
  @Transactional
  public void move(long callerId, long pageId, MovePageRequest req) {
    long spaceId =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    perms.requireRole(spaceId, callerId, "EDITOR");
    if (req.targetSpaceId() != null && !req.targetSpaceId().equals(spaceId)) {
      moveAcrossSpaces(callerId, pageId, spaceId, req);
      return;
    }
    // #758: 사이클 검사와 UPDATE 사이의 check-then-act 간극을 공간 단위 어드바이저리 락으로 닫는다 —
    // 락 없이는 "X 를 Y 밑으로" 와 "Y 를 X 밑으로" 가 동시에 통과해 되돌릴 수 없는 사이클이 남는다.
    // WP-3458·WP-3489: 락을 기다리는 사이 편집 권한을 잃었을 수 있다 — 트리 락을 잡고 멤버 행을 잠근 뒤의 역할로 다시 판정한다.
    editorLocks.lockSpaces(callerId, spaceId);
    requireStillInSpace(pageId, spaceId);
    requireMovable(pageId, spaceId, req.parentId());
    // WP-579: 옮기기 전 부모 — 하위 포함 공유 범위에서 빠지는지·들어가는지를 비교한다.
    Long oldParentId = pages.findParentId(pageId);
    // 부모 변경을 먼저 반영(같은 부모면 no-op 수준).
    pages.move(pageId, req.parentId(), req.position());
    // requireMovable 이 통과했으므로 (spaceId, req.parentId()) 는 같은 공간에 속한다 — 가드가 없으면 다른 공간의
    // 부모를 지정했을 때 이 쌍이 어긋나 형제 목록이 비고 재배열이 조용히 아무것도 하지 않는다.
    reorderSiblings(spaceId, req.parentId(), pageId, req.position());
    shareLifecycle.onMoved(spaceId, pageId, oldParentId, req.parentId(), callerId);
    // #724: 트리 이동을 스페이스 멤버에게 알려 사이드바 트리가 재조회되도록 한다.
    publisher.publishEvent(new WikiPageMovedEvent(spaceId, pageId, callerId, Instant.now()));
  }

  /**
   * 서버가 하는 같은 공간 안 자리 옮기기(WP-1483 — 리포트·템플릿을 「리포트」 아래 맨 위로). {@link #move} 의 같은 공간 분기에서 역할 검사만 뺀
   * 것이다 — 트리 잠금·사이클/공간 검사·형제 재번호·공유 범위 기록·이동 이벤트는 같다. 같은 패키지의 {@link WikiSystemPageWriter} 만 부른다.
   *
   * @param actorId 이벤트·공유 기록의 행위자(없으면 null — 부모가 바뀌는 공유 기록은 건너뛴다)
   * @param parentId 새 부모(같은 공간), null 이면 맨 위
   */
  @Transactional
  void moveAsSystem(Long actorId, long pageId, Long parentId, int position) {
    long spaceId =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    pages.lockSpaceTree(spaceId);
    requireStillInSpace(pageId, spaceId);
    requireMovable(pageId, spaceId, parentId);
    Long oldParentId = pages.findParentId(pageId);
    pages.move(pageId, parentId, position);
    reorderSiblings(spaceId, parentId, pageId, position);
    if (actorId != null) {
      shareLifecycle.onMoved(spaceId, pageId, oldParentId, parentId, actorId);
    }
    publisher.publishEvent(new WikiPageMovedEvent(spaceId, pageId, actorId, Instant.now()));
  }

  /**
   * 락을 잡은 뒤 페이지가 아직 그 스페이스에 있는지 다시 본다(WP-988). 스페이스는 락 전에 읽었으므로, 그 사이 다른 요청이 페이지를 다른 스페이스로 옮겼으면 엉뚱한
   * 스페이스의 락·권한으로 진행하게 된다(새 스페이스 페이지가 옛 스페이스 부모에 매달리는 등) — 409 로 돌려보내 다시 시도하게 한다.
   */
  private void requireStillInSpace(long pageId, long spaceId) {
    long current =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    if (current != spaceId) {
      throw new WikiConflictException(pageId);
    }
  }

  /** 새 부모의 형제들을 현재 순서로 가져와 이동 노드를 목표 인덱스에 삽입 후 0..n 재부여(타이 제거). */
  private void reorderSiblings(long spaceId, Long parentId, long pageId, int position) {
    java.util.List<Long> ids = pages.childIdsOrdered(spaceId, parentId);
    ids.remove(Long.valueOf(pageId)); // 박싱 remove(Object) — 인덱스 remove 아님
    int idx = Math.max(0, Math.min(position, ids.size()));
    ids.add(idx, pageId);
    for (int i = 0; i < ids.size(); i++) {
      pages.setPosition(ids.get(i), i);
    }
  }

  /**
   * 페이지를 하위 페이지와 함께 다른 스페이스로 옮긴다(WP-988). 페이지 id 를 그대로 두어 판 기록·첨부·멘션·백링크가 모두 따라가고, 링크 공유는 토큰 그대로 함께
   * 옮기되 만든 사람이 대상 스페이스 편집자가 아니면 해제한다. 원본·대상 스페이스 모두 EDITOR 이상 — 트리 락·멤버 행을 잠근 뒤 양쪽을 다시
   * 확인한다(WP-3458·WP-3489).
   */
  private void moveAcrossSpaces(
      long callerId, long pageId, long sourceSpaceId, MovePageRequest req) {
    long targetSpaceId = req.targetSpaceId();
    // 대상에서 멤버가 아니면 NotFound(존재 은닉), 보기 전용이면 Forbidden.
    perms.requireRole(targetSpaceId, callerId, "EDITOR");
    // WP-3458·WP-3489: 락을 기다리는 사이 어느 쪽이든 편집 권한을 잃었을 수 있다 — 두 스페이스를 잠근 뒤의 역할로 다시 판정한다.
    editorLocks.lockSpaces(callerId, sourceSpaceId, targetSpaceId);
    requireStillInSpace(pageId, sourceSpaceId);
    // 새 부모는 대상 스페이스의 페이지여야 한다. 옮길 서브트리는 원본 스페이스에 있으니 사이클은 생길 수 없다.
    if (req.parentId() != null) {
      requireParentInSpace(targetSpaceId, req.parentId());
    }
    List<Long> subtree = pages.subtreeIdsInclusive(pageId);
    Long oldParentId = pages.findParentId(pageId);
    // 옮기면서 해제될 공유는 스페이스를 바꾸기 전에 해제한다 — 기록·감사의 스페이스가 옛 스페이스로 남는다.
    boolean stoppedBefore =
        shareLifecycle.beforeSpaceMove(pageId, subtree, targetSpaceId, callerId);
    pages.moveToSpace(subtree, targetSpaceId);
    pages.move(pageId, req.parentId(), req.position());
    reorderSiblings(targetSpaceId, req.parentId(), pageId, req.position());
    shareLifecycle.afterSpaceMove(
        targetSpaceId, pageId, subtree, oldParentId, req.parentId(), callerId, stoppedBefore);
    // 열린 동기화 연결을 다시 판정한다 — 옛 스페이스에만 있던 사람은 접근을 잃는다.
    publisher.publishEvent(new WikiPageSpaceChangedEvent(TenantContext.require(), subtree));
    // 양쪽 스페이스 멤버의 사이드바 트리가 다시 그려지게 한다(옛 쪽은 빠지고 새 쪽은 들어온다).
    Instant now = Instant.now();
    publisher.publishEvent(new WikiPageMovedEvent(sourceSpaceId, pageId, callerId, now));
    publisher.publishEvent(new WikiPageMovedEvent(targetSpaceId, pageId, callerId, now));
  }

  /**
   * 다른 스페이스로 옮기기 전의 영향(WP-988) — 함께 옮겨 가는 페이지 수, 더는 볼 수 없게 되는 멤버 수, 함께 옮겨 가는·해제되는 링크 공유. 원본·대상 스페이스
   * 모두 EDITOR 이상이어야 볼 수 있다(옮길 수 없는 사람에게 상대 스페이스의 멤버 수를 알려 주지 않는다).
   */
  @Transactional(readOnly = true)
  public WikiMovePreviewResponse movePreview(long callerId, long pageId, long targetSpaceId) {
    long sourceSpaceId =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    perms.requireRole(sourceSpaceId, callerId, "EDITOR");
    perms.requireRole(targetSpaceId, callerId, "EDITOR");
    List<Long> subtree = pages.subtreeIdsInclusive(pageId);
    if (sourceSpaceId == targetSpaceId) {
      // 같은 스페이스 안 이동은 공유를 해제하지 않는다(move 의 같은 스페이스 경로) — 미리보기도 영향 없음으로 맞춘다.
      return new WikiMovePreviewResponse(subtree.size(), 0, 0, List.of(), List.of());
    }
    int lost = spaceMembers.countMissingFrom(sourceSpaceId, targetSpaceId);
    int gained = spaceMembers.countMissingFrom(targetSpaceId, sourceSpaceId);
    WikiShareLifecycle.SpaceMoveShares split =
        shareLifecycle.splitSharesForSpaceMove(subtree, targetSpaceId, false);
    Map<Long, String> titles =
        pages.findTitles(
            Stream.concat(split.kept().stream(), split.revoked().stream())
                .map(ShareDetail::pageId)
                .toList());
    Function<ShareDetail, SharedPage> toPage =
        share -> new SharedPage(share.pageId(), titles.getOrDefault(share.pageId(), ""));
    return new WikiMovePreviewResponse(
        subtree.size(),
        lost,
        gained,
        split.kept().stream().map(toPage).toList(),
        split.revoked().stream().map(toPage).toList());
  }

  /**
   * #758 이동 가드 — 트리를 깨는 parentId 를 사전 거부한다. wiki_page.parent_id 는 self-FK 라 DB 는 자기참조·순환·공간 불일치를 모두
   * 허용하고, 그렇게 만들어진 페이지는 사이드바 트리에서 사라져 사용자가 되돌릴 수 없다.
   *
   * @param spaceId 이동 대상 페이지의 공간(호출자가 이미 조회한 값을 재사용)
   * @param parentId 새 부모. {@code null} 은 "루트로 이동" 이라 정상 경로이므로 검사 대상이 아니다.
   */
  private void requireMovable(long pageId, long spaceId, Long parentId) {
    if (parentId == null) {
      return;
    }
    requireParentInSpace(spaceId, parentId);
    // 새 부모의 조상 체인(자기 자신 포함)에 이동 대상이 있으면 사이클이 된다 — parentId == pageId 도 체인 첫 행이라 여기서 걸린다.
    if (pages.ancestorIdsInclusive(parentId).contains(pageId)) {
      throw new WikiInvalidMoveException("자기 자신이나 자기 하위 페이지를 부모로 지정할 수 없습니다");
    }
  }

  /**
   * #758 부모 지정 공통 가드 — 부모가 실제로 존재하고 같은 공간에 속하는지. {@link #create} 와 {@link #move} 가 공유한다(신규 생성은 새 id
   * 라 사이클이 불가능하므로 조상 체인 검사는 필요 없다).
   *
   * <p>생성 경로에도 반드시 걸어야 한다 — 다른 공간의 페이지를 부모로 삼으면 <b>{@code parent_id} 가 ON DELETE CASCADE</b> 라, 나중에
   * 그 부모를 지우는 사람이 자기 공간 밖의 페이지·리비전·첨부를 권한 검사 없이 함께 파괴한다.
   *
   * <p>부모 미존재를 404 가 아니라 400 으로 돌리는 것은 의도적이다 — 404/400 이 갈리면 이 엔드포인트가 "볼 수 없는 공간에 그 id 의 페이지가 있는가"
   * 를 알려주는 존재 오라클이 된다.
   */
  private void requireParentInSpace(long spaceId, long parentId) {
    long parentSpaceId =
        pages
            .findSpaceId(parentId)
            .orElseThrow(() -> new WikiInvalidMoveException("부모 페이지를 찾을 수 없습니다"));
    if (parentSpaceId != spaceId) {
      throw new WikiInvalidMoveException("다른 공간의 페이지를 부모로 지정할 수 없습니다");
    }
  }

  /**
   * 페이지 삭제(자식 CASCADE). EDITOR 이상 — 겹친 이동·강등·내보내기를 기다린 뒤 옮겨진 스페이스의 바뀐 권한으로 판정하고, 삭제도 그 스페이스에
   * 알린다(WP-3416·WP-3489).
   */
  @Transactional
  public void delete(long callerId, long pageId) {
    // 트리 락을 맨 앞에 잡는다 — 공간 행을 쥔 채 노트 행을 기다리면, 그 노트를 옮기고 빈 공간을 지우는 프로젝트 공간 연결과 교착한다.
    // 트리 락을 쥔 동안에는 노트가 더 옮겨지지 않으므로 여기서 받은 스페이스를 그대로 쓴다.
    long spaceId = editorLocks.lockPage(callerId, pageId);
    // WP-285: 자식은 CASCADE 로 함께 사라지므로 삭제 "전에" 서브트리를 모아 둔다 — 열린 편집 연결 재검증 대상.
    // WP-579: 함께 사라질 공유마다 감사(reason PAGE_DELETED) — 공유 행도 CASCADE 로 사라지므로 지우기 전에, 페이지 행을 잠그기
    // 전에(교착 회피 — beforeSpaceDeleted 주석 참조).
    shareLifecycle.beforePagesDeleted(pages.subtreeIdsInclusive(pageId));
    // 진행 중인 첨부·녹음·하위 페이지 추가의 커밋을 기다렸다가 아래 회수 대상에 넣는다.
    List<Long> removedPageIds = pages.lockSubtreeIdsInclusive(pageId);
    // #757: wiki_page_attachment 는 page_id ON DELETE CASCADE 라 pages.delete() 이후에는 매핑을 조회할
    // 수 없다 — 첨부 회수는 반드시 페이지 삭제 "직전"에 서브트리를 조회해야 한다(순서가 load-bearing).
    attachments.reclaimPageTree(pageId);
    recordings.reclaimPages(removedPageIds);
    pages.delete(pageId);
    // #724: 삭제를 스페이스 멤버에게 알려 트리·열린 페이지 캐시가 무효화되도록 한다.
    publisher.publishEvent(new WikiPageDeletedEvent(spaceId, pageId, callerId, Instant.now()));
    // 테넌트는 지금 담는다 — 재검증 리스너는 커밋 후 별도 스레드에서 돈다.
    publisher.publishEvent(
        new WikiPageAccessRevokedEvent(
            TenantContext.require(), spaceId, removedPageIds, Instant.now()));
  }

  /** 페이지 삭제 사전검증(#856) — 확인 카드 dry-run 용. {@link #delete} 와 같은 규칙을 잠금 없이 본다. */
  @Transactional(readOnly = true)
  public void validateDeletable(long callerId, long pageId) {
    long spaceId =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    perms.requireRole(spaceId, callerId, "EDITOR");
  }

  /**
   * 위키 검색(읽기 그라운딩). 빈 질의는 즉시 빈 목록. spaceId 지정 시 VIEWER 권한 확인 후 해당 스페이스 한정, null 이면 호출자 멤버 스페이스 전체.
   * LIKE 와일드카드(%, _, \)는 이스케이프해 리터럴로 매칭.
   */
  /** size 만큼 offset 부터(WP-1353). 정렬은 고정이라 페이지 경계가 안정적이다. */
  @Transactional(readOnly = true)
  public List<WikiSearchResult> search(
      long callerId, String q, Long spaceId, int size, int offset) {
    if (q == null || q.isBlank()) {
      return List.of();
    }
    if (spaceId != null) {
      perms.requireRole(spaceId, callerId, "VIEWER");
    }
    String pattern = "%" + escapeLike(q.trim()) + "%";
    List<WikiSearchResult> hits = pages.search(callerId, spaceId, pattern, size, offset);
    // 같은 제목 노트를 구분할 상위 제목(WP-3385) — 결과 한 쪽을 쿼리 한 번으로 읽는다(결과가 비면 저장소가 읽지 않는다).
    // 권한은 공간 단위로 위 검색이 확인했다. 두 조회 사이에 노트가 옮겨져도 결과 행의 공간에 있는 상위 노트만 실어, 볼 수 없는 공간의 제목이 드러나지 않는다.
    Map<Long, List<String>> chains =
        pages.ancestorTitleChains(
            hits.stream()
                .collect(Collectors.toMap(WikiSearchResult::id, WikiSearchResult::spaceId)));
    return hits.stream()
        .map(h -> h.withAncestorTitles(chains.getOrDefault(h.id(), List.of())))
        .toList();
  }

  /** LIKE 특수문자(\, %, _)를 이스케이프해 사용자 입력을 리터럴로 취급한다. */
  private static String escapeLike(String q) {
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
  }
}
