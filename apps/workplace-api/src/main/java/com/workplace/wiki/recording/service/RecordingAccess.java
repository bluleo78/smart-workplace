package com.workplace.wiki.recording.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.dto.WikiPageKind;
import com.workplace.wiki.exception.WikiPageKindMismatchException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.recording.engine.SpeechEngineConfig;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.service.WikiShareAccess;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 녹음 API 의 공통 관문 — 페이지·공간 역할·페이지 종류·기능 사용 여부. 공유 링크 토큰은 받지 않는다(언제나 null 로 판정). 모든 메서드는 트랜잭션 안에서 불러야
 * 한다(RLS).
 */
@Component
public class RecordingAccess {

  private final WikiPageRepository pages;
  private final WikiShareAccess shareAccess;
  private final RecordingPolicyRepository policies;

  /** 음성 변환 엔진이 설정돼 있는지 — 종류가 none 이거나 비었으면 없다. */
  private final boolean engineAvailable;

  public RecordingAccess(
      WikiPageRepository pages,
      WikiShareAccess shareAccess,
      RecordingPolicyRepository policies,
      @Value("${workplace.wiki.recording.engine.type:none}") String engineType) {
    this.pages = pages;
    this.shareAccess = shareAccess;
    this.policies = policies;
    this.engineAvailable =
        !SpeechEngineConfig.NONE.equals(SpeechEngineConfig.normalizeType(engineType));
  }

  /** 공간 VIEWER 이상. 비멤버·없는 페이지는 404. 페이지의 공간 id 를 돌려준다. */
  public long requireViewer(long callerId, long pageId) {
    return require(callerId, pageId, "VIEWER");
  }

  /**
   * 공간 EDITOR 이상이고 노트 페이지. HTML 문서에는 녹음을 둘 수 없다. 페이지의 공간 id 를 돌려준다.
   *
   * <p>잠그지 않는 확인이라 겹친 이동을 기다리지 않는다 — 녹음·회의록을 바꾸는 곳은 {@link #lockForEdit} 을 쓴다. 조각 올리기·상태 조회·회의록
   * 실행기의 권한 확인은 이것으로 충분하다(WP-3458): 올린 조각은 임시 파일에만 쌓이고 녹음이 되려면 완료가 다시 확인하며(임시 파일을 잃었을 때 지우는 것도 올린
   * 사람 자신의 못 쓰게 된 올리기뿐이다), 실행기의 결과는 본문 병합이 다시 확인한다.
   */
  public long requireEditor(long callerId, long pageId) {
    long spaceId = require(callerId, pageId, "EDITOR");
    requireNote(pageId);
    return spaceId;
  }

  /**
   * {@link #requireEditor} 와 같은 판정을 하되 노트 행을 트랜잭션 끝까지 잠근다(WP-3458) — 겹친 이동·삭제의 커밋을 기다렸다가 옮겨진 뒤의
   * 권한으로 다시 확인한다({@link WikiShareAccess#lockForEdit}). 트랜잭션 안에서 부른다.
   *
   * <p>잠금 순서는 용량 → 조직도 → 호출자 소속 행 → 공간·멤버 행 → 노트 행 → 녹음·회의록 작업 행이다. 노트 삭제가 노트 → 녹음 순으로 잠그므로 녹음·작업
   * 행을 잠그기 전에 부른다.
   *
   * @return 잠근 뒤 노트가 있는 스페이스 id
   */
  public long lockForEdit(long callerId, long pageId) {
    long spaceId = shareAccess.lockForEdit(pageId, callerId, null);
    requireNote(pageId);
    return spaceId;
  }

  /** 노트 페이지여야 한다 — HTML 문서에는 녹음을 둘 수 없다. */
  private void requireNote(long pageId) {
    WikiPageKind kind =
        pages.findKind(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    if (kind == WikiPageKind.HTML) {
      throw new WikiPageKindMismatchException("HTML 문서에는 녹음을 둘 수 없습니다");
    }
  }

  /** 워크스페이스에서 켜져 있고 엔진이 있어야 한다. 아니면 409 RECORDING_DISABLED. */
  public void requireUsable() {
    if (!isUsable()) {
      throw RecordingException.disabled();
    }
  }

  /** 새 녹음을 올릴 수 있는 상태인지 — 켜져 있고 엔진이 있다. {@link #requireUsable} 의 예외 없는 판. */
  public boolean isUsable() {
    return engineAvailable && policies.find(TenantContext.get()).enabled();
  }

  private long require(long callerId, long pageId, String minRole) {
    long spaceId =
        pages.findSpaceId(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    shareAccess.effectiveRole(spaceId, pageId, callerId, null, minRole);
    return spaceId;
  }
}
