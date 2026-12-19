package com.workplace.agentruntime.dto;

/**
 * runner 가 일회성 Pod 로 돌릴 모델 목록 받기 한 건(WP-3014) — desired 의 {@code modelProbes} 항목. 원문(로그인 정보)은 싣지 않고
 * runner 가 {@code /model-probes/{id}/secret} 으로 따로 받는다.
 *
 * @param id 받기 행 id — 원문 받기·결과 보고 경로에 쓴다
 * @param provider 계정 종류({@code gemini})
 * @param image 그 일을 돌릴 작업 공간 이미지(antigravity 템플릿의 이미지)
 */
public record RunnerModelProbe(long id, String provider, String image) {}
