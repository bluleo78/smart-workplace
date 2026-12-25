package com.workplace.wiki.service;

import com.workplace.wiki.dto.HtmlLockHeartbeatRequest;
import com.workplace.wiki.dto.WikiHtmlDraftInfo;
import com.workplace.wiki.dto.WikiHtmlLockAcquired;
import com.workplace.wiki.dto.WikiHtmlLockStatus;
import com.workplace.wiki.dto.WikiPageKind;
import com.workplace.wiki.exception.WikiHtmlLockedException;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.exception.WikiPageKindMismatchException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiHtmlLockChangedEvent;
import com.workplace.wiki.repository.WikiHtmlLockRepository;
import com.workplace.wiki.repository.WikiHtmlLockRepository.LockRow;
import com.workplace.wiki.repository.WikiHtmlLockRepository.PageBasis;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 「HTML 문서」 편집 잠금(WP-1308) — 「편집」을 누른 한 편집 세션(창 하나)만 원본을 고치고, 다른 사람·창·MCP·AI 는 저장될 때까지 보기만 한다.
 *
 * <ul>
 *   <li>잠금은 편집 세션 표지(token)로 가른다 — 「편집」({@link #acquire})이 새 표지를 만들어 돌려주고, 편집 중 신호·취소·저장이 그 표지를
 *       돌려준다. 같은 사람이 다른 창에서 다시 「편집」하면 새 표지로 넘어가고, 먼저 연 창의 신호는 mine=false 를 받아 편집을 끝낸다(내용은 임시 저장본으로
 *       남는다).
 *   <li>표지 없이 원본을 바꾸는 쓰기(MCP·AI·되돌리기·편집을 거치지 않은 다시 올리기)는 살아 있는 잠금이 하나라도 있으면 409 다 — 편집하는 사람 이름으로 도는
 *       AI 저장도 그 사람의 편집을 끝내거나 임시 저장본을 지우지 않는다. 판정은 원본을 쓰는 한 곳({@link WikiHtmlPageService})의 UPDATE
 *       가 한다.
 *   <li>저장·취소는 그 편집의 임시 저장본을 지운다. 잠금을 이미 잃었으면 그 세션이 남긴 저장본만 지운다(WP-3501).
 *   <li>잠금은 저장·취소로 풀린다. 입력이 {@link #IDLE_TIMEOUT} 동안 없으면(창 닫힘·연결 끊김 포함) 저절로 풀린 것으로 본다 — 지우는 작업 없이
 *       마지막 입력 시각으로 읽을 때 판정한다({@link WikiHtmlLockClock}). 잠금을 다시 쥐는 것은 「편집」뿐이다(늦은·남은 신호는 거절만 된다).
 *   <li>편집 중 신호({@link #heartbeat})가 고치던 소스를 그 사람의 임시 저장본으로 남긴다. 저장·취소 없이 끝난 편집(10분·강제 풀기·다른 창)의
 *       내용은 임시 저장본으로 남아, 다음 「편집」 때 이어 고칠지 묻는다.
 *   <li>스페이스 소유자는 남의 잠금을 강제로 풀 수 있다(임시 저장본은 남긴다). 확인 창에 보인 사람(holderId)을 함께 보내면 그 사람의 잠금만 풀고, 그사이
 *       다른 사람이 편집을 시작했으면 409 다(WP-3506).
 * </ul>
 *
 * <p>권한은 스페이스 멤버 역할로만 판정한다 — 공유 링크 화면은 보기만 한다(WP-1307 결정)는 원본 저장 경로와 같다. 「편집」과 편집 중 신호는 노트 행을 쥔 뒤
 * 판정해, 겹친 스페이스 이동이 끝난 뒤의 역할을 따른다(WP-3458). 강제 풀기도 소유자를 주는 멤버 행과 노트 행을 쥔 뒤 소유자를 확인해, 겹친 이동(WP-3468)과
 * 소유자 강등·내보내기(WP-3525)가 끝난 뒤의 역할을 따른다.
 */
@Service
@RequiredArgsConstructor
public class WikiHtmlLockService {
  /** 입력이 이만큼 없으면 잠금이 저절로 풀린다. */
  public static final Duration IDLE_TIMEOUT = Duration.ofMinutes(10);

  private final WikiHtmlLockRepository locks;
  private final WikiPermissions perms;
  // WP-3458·WP-3525: 편집 시작·편집 중 신호·강제 풀기는 권한과 노트 행을 잠그고 지금 스페이스의 권한으로 판정한다.
  private final WikiShareAccess shareAccess;
  private final WikiHtmlLockClock clock;
  private final ApplicationEventPublisher publisher;

  /**
   * 살아 있는 HTML 편집 세션을 쥔 사람이 요청자가 아니면 그 줄을 돌려준다(WP-3210) — 수정 잠금을 켜기 전에 남의 편집 세션을 막는 판정. 내 세션이거나 세션이
   * 없거나 입력 없이 10분이 지났으면 empty.
   */
  @Transactional(readOnly = true)
  public Optional<LockRow> liveHolderOtherThan(long pageId, long callerId) {
    return live(locks.find(pageId), now()).filter(l -> l.userId() != callerId);
  }

  /** 잠금 상태(mine = 요청자가 쥠 — 사람으로 가른다). 스페이스 VIEWER 이상(비멤버·없는 페이지 404). */
  @Transactional(readOnly = true)
  public WikiHtmlLockStatus status(long callerId, long pageId) {
    Access access = requireHtml(callerId, pageId, "VIEWER");
    OffsetDateTime now = now();
    return live(locks.find(pageId), now)
        .map(l -> statusOf(l, l.userId() == callerId, access.role()))
        .orElse(WikiHtmlLockStatus.unlocked());
  }

  /**
   * 「편집」 — 새 편집 세션으로 잠금을 얻는다. EDITOR 이상, HTML 문서만. 남이 살아 있는 잠금을 쥐고 있으면 409({@link
   * WikiHtmlLockedException}). 내 잠금이면(다른 창에서 다시 눌렀다) 새 세션으로 넘겨받는다. 남아 있던 내 임시 저장본을 함께 돌려준다.
   */
  @Transactional
  public WikiHtmlLockAcquired acquire(long callerId, long pageId) {
    // WP-3458: 겹친 이동·삭제의 커밋을 기다려 새 스페이스의 권한으로 판정한다. 아래 판정은 잠근 뒤의 최신 상태를 읽는다(공유 화면은 보기만 — 토큰 없음).
    shareAccess.lockForEdit(pageId, callerId, null);
    Access access = requireHtml(callerId, pageId, "EDITOR");
    PageBasis page = access.page();
    // WP-3210: 수정 잠금이 켜진 HTML 문서는 편집 세션을 시작할 수 없다(저장이 어차피 거절된다).
    if (page.editLocked()) {
      throw new WikiPageEditLockedException(pageId);
    }
    UUID token = UUID.randomUUID();
    LockRow held = take(pageId, callerId, token);
    WikiHtmlLockStatus status = statusOf(held, true, access.role());
    publishChanged(pageId, callerId, status);
    WikiHtmlDraftInfo draft =
        locks
            .findDraft(pageId, callerId)
            .map(
                d ->
                    new WikiHtmlDraftInfo(
                        d.html(),
                        d.baseVersion(),
                        d.updatedAt(),
                        d.baseVersion() != page.version()))
            .orElse(null);
    return new WikiHtmlLockAcquired(token, status, draft);
  }

  /**
   * 편집 중 신호 — 그 세션(token)의 살아 있는 잠금이면 마지막 입력 시각을 새로 하고, 소스가 오면 임시 저장본으로 남긴다. EDITOR 이상, 5MB 초과 413.
   *
   * <p>세션이 맞지 않으면(남·다른 창이 가져감, 저장·취소·강제 풀기로 풀림, 10분 지나 만료) 아무것도 바꾸지 않고 지금 상태(mine=false)를 돌려준다 —
   * 잠금을 다시 쥐지 않고(「편집」만 쥔다) 임시 저장본도 건드리지 않는다(저장·취소 직전에 떠난 늦은 신호가 지운 저장본을 되살리거나, 다른 창의 저장본을 덮지 않게).
   * 화면은 이 응답을 보고 편집이 끝났음을 알린다.
   *
   * <p>응답에는 늘 요청자의 임시 저장본을 마지막으로 남긴 시각(draftSavedAt, 없으면 null)을 싣는다(WP-3501) — 잠금을 잃은 화면이 남겨 둔 내용이
   * 지워지거나 바뀌었는지 알아본다.
   *
   * <p>같은 세션의 늦게 닿은 옛 소스(seq 가 더 크지 않음)는 임시 저장본에 쓰지 않는다(WP-3482). 그래도 세션은 살아 있으니 잠금은 잇고 mine=true
   * 다.
   *
   * <p>소스가 없어도 앞 편집이 남긴 임시 저장본은 이 세션의 것이 된다(WP-3501) — 이어 고칠지 답한 편집이 첫 임시 저장 전에 잠금을 잃고 저장·취소해도 다시
   * 묻지 않게. 내용·시각은 그대로다.
   */
  @Transactional
  public WikiHtmlLockStatus heartbeat(long callerId, long pageId, HtmlLockHeartbeatRequest req) {
    // WP-3458: 「편집」과 같게 겹친 이동·삭제의 커밋을 기다린다 — 옮겨진 뒤 권한이 없으면 잠금을 늘리지도 임시 저장본을 남기지도 않는다.
    shareAccess.lockForEdit(pageId, callerId, null);
    Access access = requireHtml(callerId, pageId, "EDITOR");
    if (req.html() != null) {
      WikiHtmlPageService.requireWithinLimit(req.html());
    }
    OffsetDateTime now = now();
    boolean mine =
        req.token() != null && locks.touch(pageId, req.token(), now, now.minus(IDLE_TIMEOUT));
    if (mine && req.html() != null) {
      int base = req.baseVersion() != null ? req.baseVersion() : access.page().version();
      locks.upsertDraft(pageId, callerId, req.html(), base, req.token(), req.seq(), now);
    } else if (mine) {
      locks.claimDraft(pageId, callerId, req.token());
    }
    WikiHtmlLockStatus status =
        live(locks.find(pageId), now)
            .map(l -> statusOf(l, mine && l.token().equals(req.token()), access.role()))
            .orElse(WikiHtmlLockStatus.unlocked());
    // WP-3501: 이번 신호가 저장본을 쓴 뒤의 시각을 싣는다.
    return status.withDraftSavedAt(locks.findDraftSavedAt(pageId, callerId).orElse(null));
  }

  /**
   * 그 세션(token)의 잠금을 푼다. discardDraft=true 면 「취소」 — 고치던 임시 저장본도 지운다. false 면 내용을 남긴 채 편집만 끝낸다(입력 없이
   * 오래 둔 화면·화면 떠남). 세션이 맞지 않으면(이미 다른 창·남이 가져감) 잠금은 그대로이고, 「취소」는 그 세션이 남긴 임시 저장본만 지운다(WP-3501).
   * VIEWER 이상(역할을 잃은 사람도 자기 잠금은 풀 수 있게).
   */
  @Transactional
  public void release(long callerId, long pageId, UUID token, boolean discardDraft) {
    requireHtml(callerId, pageId, "VIEWER");
    endSession(pageId, callerId, token, discardDraft);
  }

  /**
   * 「잠금 풀기」 — 스페이스 소유자가 남의 잠금을 강제로 푼다(편집하던 사람의 임시 저장본은 남긴다 — 다음 「편집」 때 이어 고칠 수 있게). 소유자가 아니면 403.
   * 겹친 이동의 커밋을 기다려 옮겨진 스페이스의 소유자만 풀 수 있고(WP-3468), 겹친 소유자 강등·내보내기의 커밋도 기다려 바뀐 권한으로 판정한다(WP-3525).
   * 옮겨 간 스페이스의 권한이 마침 바뀌는 중이면 409(다시 시도).
   *
   * <p>holderId(확인 창에 보인 사람)가 있으면 그 사람의 잠금만 푼다(WP-3506) — 확인한 것은 「그 사람의 편집」이라, 그사이 다시 시작한 편집도 푼다.
   * 다른 사람이 살아 있는 잠금을 쥐고 있으면 409({@link WikiHtmlLockedException}), 아무도 없으면(저장·취소·만료) 그대로 끝낸다. null
   * 이면 누구의 잠금이든 푼다 — 배포 중 열려 있던 옛 화면의 호출.
   */
  @Transactional
  public void forceRelease(long callerId, long pageId, Long holderId) {
    // 겹친 소유자 강등·내보내기·이동·삭제의 커밋을 기다려 그 뒤의 권한으로 판정한다(WP-3468·WP-3525). 소유자가 아닌 사람은 기다리지 않고 바로
    // 거절된다. 공유 화면에서는 풀 수 없다 — 토큰 없음.
    shareAccess.lockForRole(pageId, callerId, null, "OWNER");
    requireHtml(callerId, pageId, "OWNER");
    boolean released =
        holderId == null ? locks.releaseAny(pageId) : locks.releaseHeldBy(pageId, holderId);
    if (released) {
      publishChanged(pageId, callerId, WikiHtmlLockStatus.unlocked());
    } else if (holderId != null) {
      // WP-3506: 확인한 사람의 잠금이 없었다 — 그사이 다른 사람이 편집을 시작했으면 그 편집은 남기고 알린다.
      live(locks.find(pageId), now())
          .ifPresent(
              l -> {
                // 내 다른 창이면 다시 누르라고 하지 않는다 — 내 잠금에는 「잠금 풀기」가 없다.
                String message =
                    l.userId() == callerId
                        ? "내가 다른 창에서 편집 중이라 잠금을 풀지 않았습니다"
                        : "그사이 "
                            + l.userName()
                            + " 님이 편집을 시작해 잠금을 풀지 않았습니다 — 이 편집을 끝내려면 「잠금 풀기」를 다시 눌러 주세요";
                throw new WikiHtmlLockedException(l.userId(), l.userName(), message);
              });
    }
  }

  /** 원본 UPDATE 가 볼 만료 기준(지금 − 10분) — 이보다 오래전에 마지막으로 입력한 잠금은 쓰기를 막지 않는다. */
  OffsetDateTime liveCutoff() {
    return now().minus(IDLE_TIMEOUT);
  }

  /**
   * 원본 쓰기가 0 행이었을 때(트랜잭션 안) — 그 세션(token)과 다른 살아 있는 잠금 때문이면 409({@link WikiHtmlLockedException})를
   * 던진다. 아니면 돌아온다(호출자가 version 충돌로 알린다).
   */
  void throwIfLockedByOther(long pageId, UUID token) {
    live(locks.find(pageId), now())
        .filter(l -> !l.token().equals(token))
        .ifPresent(
            l -> {
              throw new WikiHtmlLockedException(l.userId(), l.userName());
            });
  }

  /**
   * 원본을 쓴 뒤(트랜잭션 안) — 편집 「저장」(token 있음)이면 그 세션을 끝낸다: 잠금을 풀고 저장한 사람의 임시 저장본을 지운다(저장이 편집을 끝낸다). 잠금을
   * 이미 잃었으면 그 세션이 남긴 저장본만 지운다(WP-3501). token 이 없는 쓰기(MCP·AI·되돌리기·다시 올리기)는 잠금·임시 저장본을 건드리지 않는다.
   */
  void afterWrite(long pageId, long callerId, UUID token) {
    endSession(pageId, callerId, token, true);
  }

  /**
   * 편집 세션을 끝낸다(저장·취소·편집 끝내기 공통) — 그 세션(token)의 잠금 줄을 지우고, 지웠을 때만 화면에 알린다. dropDraft 면 임시 저장본도 지운다:
   * 잠금을 쥐고 있었으면 그 사람의 저장본(편집을 시작할 때 이어 고칠지 이미 답한 것), 쥐고 있지 않았으면(만료 뒤 넘어감·강제 풀기·다른 창) 이 세션이 남긴 저장본만
   * — 다른 창이 남긴 같은 사람의 저장본을 지우지 않게(WP-3501).
   */
  private void endSession(long pageId, long callerId, UUID token, boolean dropDraft) {
    if (token == null) {
      return;
    }
    boolean released = locks.release(pageId, token);
    if (dropDraft) {
      if (released) {
        locks.deleteDraft(pageId, callerId);
      } else {
        locks.deleteDraftOf(pageId, callerId, token);
      }
    }
    if (released) {
      publishChanged(pageId, callerId, WikiHtmlLockStatus.unlocked());
    }
  }

  /**
   * 새 세션으로 잠금을 쥐고 쥔 줄(이름 포함)을 돌려준다. 남의 살아 있는 잠금이면 409. 얻지 못했는데 다시 읽으니 쥔 사람이 없으면(그 사이 저장·취소로 풀림) 한 번
   * 더 해 본다.
   */
  private LockRow take(long pageId, long callerId, UUID token) {
    for (int attempt = 0; attempt < 2; attempt++) {
      OffsetDateTime now = now();
      boolean took = locks.tryAcquire(pageId, callerId, token, now, now.minus(IDLE_TIMEOUT));
      Optional<LockRow> row = live(locks.find(pageId), now);
      if (took) {
        return row.orElseThrow(() -> new IllegalStateException("얻은 잠금이 없다: page=" + pageId));
      }
      if (row.isPresent()) {
        throw new WikiHtmlLockedException(row.get().userId(), row.get().userName());
      }
    }
    throw new IllegalStateException("잠금을 얻지 못했는데 쥔 사람이 없다: page=" + pageId);
  }

  /** 살아 있는(마지막 입력이 10분 안) 잠금만 남긴다. */
  private static Optional<LockRow> live(Optional<LockRow> row, OffsetDateTime now) {
    OffsetDateTime cutoff = now.minus(IDLE_TIMEOUT);
    return row.filter(l -> !l.lastActiveAt().isBefore(cutoff));
  }

  /** 살아 있는 잠금 줄의 상태. 강제로 풀 수 있는지는 남의 잠금을 보는 스페이스 소유자만. */
  private static WikiHtmlLockStatus statusOf(LockRow l, boolean mine, String role) {
    return new WikiHtmlLockStatus(
        true,
        mine,
        l.userId(),
        l.userName(),
        l.acquiredAt(),
        l.lastActiveAt().plus(IDLE_TIMEOUT),
        !mine && WikiPermissions.atLeast(role, "OWNER"),
        null);
  }

  /** 판정 결과 — 페이지 정보와 요청자의 스페이스 역할. */
  private record Access(PageBasis page, String role) {}

  /** 역할을 먼저 보고(없는 페이지·비멤버 404, 역할 미달 403) 그다음 종류를 본다(노트면 409) — 볼 수 없는 페이지의 종류에 따라 응답이 갈리지 않게. */
  private Access requireHtml(long callerId, long pageId, String minRole) {
    PageBasis page =
        locks.findPageBasis(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    String role = perms.requireRole(page.spaceId(), callerId, minRole);
    if (page.kind() != WikiPageKind.HTML) {
      throw new WikiPageKindMismatchException("HTML 문서가 아닌 노트에는 편집 잠금이 없습니다");
    }
    return new Access(page, role);
  }

  /**
   * 잠금이 바뀌었음을 알린다 — 바뀐 뒤의 상태(쥔 사람·시각)를 실어 화면이 다시 받지 않게.
   *
   * <p>스페이스는 받지 않고 여기서 다시 읽는다(WP-3413) — 호출자가 쓰기 전에 읽은 스페이스는 행 잠금을 기다리는 사이 커밋된 스페이스 이동으로 옛 것일 수 있다.
   * 편집 시작(WP-3458)·강제 풀기(WP-3468)는 페이지 행을 쥐지만, 취소·편집 끝내기는 쥐지 않아 아직 커밋되지 않은 이동까지는 보지 못한다.
   */
  private void publishChanged(long pageId, long actorId, WikiHtmlLockStatus s) {
    PageBasis page =
        locks.findPageBasis(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    publisher.publishEvent(
        new WikiHtmlLockChangedEvent(
            page.spaceId(),
            pageId,
            actorId,
            s.holderId(),
            s.holderName(),
            s.acquiredAt(),
            s.expiresAt(),
            clock.now()));
  }

  /** 지금(UTC) — DB(TIMESTAMPTZ)가 마이크로초까지 담으므로 맞춰 자른다(찍은 값과 다시 읽은 값이 같게). */
  private OffsetDateTime now() {
    return clock.now().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC);
  }
}
