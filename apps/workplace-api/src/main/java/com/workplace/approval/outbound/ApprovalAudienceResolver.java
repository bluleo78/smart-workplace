package com.workplace.approval.outbound;

import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.global.realtime.AudienceResolver;
import java.util.Collection;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/** APPROVAL_DOCUMENT scope 수신자 = 그 문서의 기안자와 결재선 사람(WP-3633). */
@Component
@RequiredArgsConstructor
public class ApprovalAudienceResolver implements AudienceResolver {

  public static final String SCOPE = "APPROVAL_DOCUMENT";

  private final ApprovalDocumentRepository repository;

  @Override
  public String scopeType() {
    return SCOPE;
  }

  @Override
  public Collection<Long> resolve(long documentId) {
    return repository.participantIds(documentId);
  }
}
