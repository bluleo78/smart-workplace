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

  /** 공간 EDITOR 이상이고 노트 페이지. HTML 문서에는 녹음을 둘 수 없다. 페이지의 공간 id 를 돌려준다. */
  public long requireEditor(long callerId, long pageId) {
    long spaceId = require(callerId, pageId, "EDITOR");
    WikiPageKind kind =
        pages.findKind(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
    if (kind == WikiPageKind.HTML) {
      throw new WikiPageKindMismatchException("HTML 문서에는 녹음을 둘 수 없습니다");
    }
    return spaceId;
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
