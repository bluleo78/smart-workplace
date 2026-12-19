// loadConfig — env 를 읽어 runner 설정을 만든다. 잘못된 값이면 시작하지 않는다. 토큰은 파일에서만.
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const BASE = {
  WORKS_URL: 'https://genia-works.iacloud.kr/',
  RUNNER_TOKEN_FILE: '/var/run/genia/runner-token',
  NAMESPACE: 'agents',
  ALLOWED_IMAGE_PREFIXES: 'docker.io/iacloudops/genia-works-agent-, docker:',
};
const readFile = (path: string) => {
  if (path !== '/var/run/genia/runner-token') throw new Error(`unexpected ${path}`);
  return 'rt_abc\n';
};

describe('loadConfig', () => {
  it('readsOptionalQuotaName', () => {
    expect(loadConfig({ ...BASE, QUOTA_NAME: ' agent-runner ' }, readFile).quotaName).toBe('agent-runner');
    expect(loadConfig({ ...BASE, QUOTA_NAME: '  ' }, readFile).quotaName).toBeUndefined();
    expect(loadConfig(BASE, readFile).quotaName).toBeUndefined();
  });

  it('readsEnvWithDefaults', () => {
    expect(loadConfig(BASE, readFile)).toEqual({
      worksUrl: 'https://genia-works.iacloud.kr',
      runnerToken: 'rt_abc',
      namespace: 'agents',
      allowedImagePrefixes: ['docker.io/iacloudops/genia-works-agent-', 'docker:'],
      nodeSelector: {},
      tolerations: [],
      hostAliases: [],
      workDiskType: 'hostPath',
      workHostPath: '/var/lib/genia-agents',
      storageClass: undefined,
      caConfigMap: undefined,
      quotaName: undefined,
      screenAllowInput: false,
      diskRequest: undefined,
      nodeDiskThresholdPercent: 75,
      nodeDiskIntervalSeconds: 300,
      dindStorageLimit: '20Gi',
      dindStorageLimitKib: 20 * 1024 * 1024,
      dindGcThresholdPercent: 70,
      workSweepGraceDays: 7,
      workSweepImage: 'busybox:1.37',
      dindResources: { requests: { cpu: '250m', memory: '512Mi' }, limits: { cpu: '2', memory: '4Gi' } },
      healthPort: 8080,
      clusterCheckSeconds: 30,
      terminationGraceSeconds: 60,
      imagePullSecrets: [],
      serviceAccounts: {},
      reconnectAfterMinutes: 30,
      connectFailAfterMinutes: 15,
    });
  });

  it('reads connection watch minutes with defaults 30 and 15', () => {
    // WP-3034 — 0 은 감시 끔이라 기본값으로 되돌아가지 않는다
    const cfg = loadConfig({ ...BASE, AGENT_RUNNER_RECONNECT_AFTER_MINUTES: '45', AGENT_RUNNER_CONNECT_FAIL_AFTER_MINUTES: '0' }, readFile);
    expect(cfg.reconnectAfterMinutes).toBe(45);
    expect(cfg.connectFailAfterMinutes).toBe(0);
    for (const bad of ['-1', 'abc', '1441']) {
      expect(() => loadConfig({ ...BASE, AGENT_RUNNER_RECONNECT_AFTER_MINUTES: bad }, readFile)).toThrow(
        'AGENT_RUNNER_RECONNECT_AFTER_MINUTES 는 0~1440 의 정수여야 합니다',
      );
      expect(() => loadConfig({ ...BASE, AGENT_RUNNER_CONNECT_FAIL_AFTER_MINUTES: bad }, readFile)).toThrow(
        'AGENT_RUNNER_CONNECT_FAIL_AFTER_MINUTES 는 0~1440 의 정수여야 합니다',
      );
    }
  });

  it('diskRequestOffByDefault', () => {
    expect(loadConfig(BASE, readFile).diskRequest).toBeUndefined();
  });

  it('diskRequestOnWithWork', () => {
    expect(loadConfig({ ...BASE, AGENT_DISK_REQUEST_ENABLED: 'true', AGENT_DISK_REQUEST_WORK: '10Gi' }, readFile).diskRequest).toEqual({ work: '10Gi' });
  });

  it('diskRequestEmptyWorkTurnsOff', () => {
    expect(loadConfig({ ...BASE, AGENT_DISK_REQUEST_ENABLED: 'true', AGENT_DISK_REQUEST_WORK: '' }, readFile).diskRequest).toBeUndefined();
  });

  it('diskRequestDisabledIgnoresWork', () => {
    expect(loadConfig({ ...BASE, AGENT_DISK_REQUEST_ENABLED: 'false', AGENT_DISK_REQUEST_WORK: '10Gi' }, readFile).diskRequest).toBeUndefined();
  });

  it.each(['lots', '0'])('rejectsInvalidDiskRequestWork %s', (work) => {
    expect(() => loadConfig({ ...BASE, AGENT_DISK_REQUEST_ENABLED: 'true', AGENT_DISK_REQUEST_WORK: work }, readFile)).toThrow(
      'AGENT_DISK_REQUEST_WORK 는 쿠버네티스 수량(예: 10Gi)이어야 합니다',
    );
  });

  it('rejectsInvalidDiskRequestEnabled', () => {
    expect(() => loadConfig({ ...BASE, AGENT_DISK_REQUEST_ENABLED: 'yes' }, readFile)).toThrow('AGENT_DISK_REQUEST_ENABLED 는 true 또는 false 여야 합니다');
  });

  it('parsesAgentServiceAccountsById', () => {
    const cfg = loadConfig({ ...BASE, AGENT_SERVICE_ACCOUNTS: '{"115":" deploy-bot ","7":"other.sa"}' }, readFile);
    expect(cfg.serviceAccounts).toEqual({ 115: 'deploy-bot', 7: 'other.sa' });
  });

  it.each([
    ['nonNumericKey', '{"deploy-ai":"deploy-bot"}', 'AGENT_SERVICE_ACCOUNTS 의 키는 AI 사용자 id(양의 정수)여야 합니다: deploy-ai'],
    ['zeroKey', '{"0":"deploy-bot"}', 'AGENT_SERVICE_ACCOUNTS 의 키는 AI 사용자 id(양의 정수)여야 합니다: 0'],
    ['badName', '{"115":"Deploy_Bot"}', 'AGENT_SERVICE_ACCOUNTS 의 값이 올바른 ServiceAccount 이름이 아닙니다: Deploy_Bot'],
    ['notObject', '["deploy-bot"]', 'AGENT_SERVICE_ACCOUNTS 의 모양이 틀렸습니다'],
    ['brokenJson', '{', 'AGENT_SERVICE_ACCOUNTS 가 올바른 JSON 이 아닙니다'],
  ])('rejectsBadAgentServiceAccounts_%s', (_name, value, message) => {
    expect(() => loadConfig({ ...BASE, AGENT_SERVICE_ACCOUNTS: value }, readFile)).toThrow(message);
  });

  it('ignoresLeftoverGithubSecretName', () => {
    const cfg = loadConfig({ ...BASE, GITHUB_SECRET_NAME: 'github-token' }, readFile);
    expect(cfg).not.toHaveProperty('githubSecretName');
  });

  it('parsesLocationJsonValues', () => {
    const cfg = loadConfig(
      {
        ...BASE,
        AGENT_NODE_SELECTOR: '{"pool":"agents"}',
        AGENT_TOLERATIONS: '[{"key":"agents","operator":"Exists"}]',
        AGENT_HOST_ALIASES: '[{"ip":"10.0.0.5","hostnames":["gitlab.local"]}]',
        AGENT_STORAGE_CLASS: 'fast',
        AGENT_CA_CONFIGMAP: ' agent-ca ',
        SCREEN_ALLOW_INPUT: 'true',
        DIND_STORAGE_LIMIT: '40Gi',
        DIND_GC_THRESHOLD_PERCENT: '80',
        TERMINATION_GRACE_SECONDS: '90',
        AGENT_IMAGE_PULL_SECRETS: 'dockerhub-pull, other ',
        // Helm toJson 은 따옴표 없는 cpu: 4 를 숫자로 내보낸다 — 문자열로 받아들인다
        DIND_RESOURCES: '{"requests":{"cpu":"1","memory":"2Gi"},"limits":{"cpu":4,"memory":"8Gi"}}',
        HEALTH_PORT: '18080',
        CLUSTER_CHECK_SECONDS: '45',
        NODE_DISK_THRESHOLD_PERCENT: '80',
        NODE_DISK_INTERVAL_SECONDS: '600',
      },
      readFile,
    );
    expect(cfg.nodeSelector).toEqual({ pool: 'agents' });
    expect(cfg.caConfigMap).toBe('agent-ca');
    expect(cfg.screenAllowInput).toBe(true);
    expect(() => loadConfig({ ...BASE, SCREEN_ALLOW_INPUT: 'yes' }, readFile)).toThrow('SCREEN_ALLOW_INPUT 은 true 또는 false 여야 합니다');
    expect(cfg.tolerations).toEqual([{ key: 'agents', operator: 'Exists' }]);
    expect(cfg.hostAliases).toEqual([{ ip: '10.0.0.5', hostnames: ['gitlab.local'] }]);
    expect(cfg.storageClass).toBe('fast');
    expect(cfg.dindStorageLimit).toBe('40Gi');
    expect(cfg.dindStorageLimitKib).toBe(40 * 1024 * 1024);
    expect(cfg.dindGcThresholdPercent).toBe(80);
    expect(cfg.terminationGraceSeconds).toBe(90);
    expect(cfg.imagePullSecrets).toEqual(['dockerhub-pull', 'other']);
    expect(cfg.dindResources).toEqual({ requests: { cpu: '1', memory: '2Gi' }, limits: { cpu: '4', memory: '8Gi' } });
    expect(cfg.healthPort).toBe(18080);
    expect(cfg.clusterCheckSeconds).toBe(45);
    expect(cfg.nodeDiskThresholdPercent).toBe(80);
    expect(cfg.nodeDiskIntervalSeconds).toBe(600);
  });

  it.each([
    ['missing WORKS_URL', { WORKS_URL: undefined }],
    ['WORKS_URL not http', { WORKS_URL: 'ftp://x' }],
    ['missing NAMESPACE', { NAMESPACE: '' }],
    ['empty ALLOWED_IMAGE_PREFIXES', { ALLOWED_IMAGE_PREFIXES: ' , ' }],
    ['bad node selector json', { AGENT_NODE_SELECTOR: '{bad' }],
    ['node selector not string map', { AGENT_NODE_SELECTOR: '{"a":1}' }],
    ['tolerations not array', { AGENT_TOLERATIONS: '{}' }],
    ['bad grace seconds', { TERMINATION_GRACE_SECONDS: '-1' }],
    ['missing token file', { RUNNER_TOKEN_FILE: undefined }],
    ['bad dind resources json', { DIND_RESOURCES: '{bad' }],
    ['dind resources unknown field', { DIND_RESOURCES: '{"requests":{"cpu":"1","memory":"1Gi"},"claims":[]}' }],
    ['dind resources without requests', { DIND_RESOURCES: '{"limits":{"cpu":"1"}}' }],
    ['dind resources bad quantity', { DIND_RESOURCES: '{"requests":{"cpu":true,"memory":"1Gi"}}' }],
    ['bad health port', { HEALTH_PORT: '0' }],
    // 클러스터 다시 보기(WP-1501) — 너무 짧으면 API 서버를 두드리고, 주기 조회(300초)보다 길면 뜻이 없다
    ['cluster check too short', { CLUSTER_CHECK_SECONDS: '4' }],
    ['cluster check too long', { CLUSTER_CHECK_SECONDS: '301' }],
    // DinD 정리(WP-1581) — 상한을 KiB 로 바꿔 임계값을 재므로 읽을 수 없는 상한은 시작 실패
    ['unreadable dind storage limit', { DIND_STORAGE_LIMIT: 'lots' }],
    // 너무 작은 상한(바이트로 잘못 적음 등)은 임계값이 0 에 가까워 매번 다 지운다
    ['dind storage limit under 1Gi', { DIND_STORAGE_LIMIT: '500' }],
    // 노드 디스크 경고(WP-2361) — 임계값은 1~99%, 간격은 60~3600초
    ['node disk threshold zero', { NODE_DISK_THRESHOLD_PERCENT: '0' }],
    ['node disk threshold 100', { NODE_DISK_THRESHOLD_PERCENT: '100' }],
    ['node disk interval too short', { NODE_DISK_INTERVAL_SECONDS: '59' }],
    ['node disk interval too long', { NODE_DISK_INTERVAL_SECONDS: '3601' }],
    ['dind gc threshold zero', { DIND_GC_THRESHOLD_PERCENT: '0' }],
    ['dind gc threshold over 100', { DIND_GC_THRESHOLD_PERCENT: '101' }],
  ])('rejects %s', (_name, patch) => {
    expect(() => loadConfig({ ...BASE, ...patch }, readFile)).toThrow();
  });

  it('loadConfig_whenWorksUrlInvalidAndTokenFileMissing_reportsWorksUrlError', () => {
    const missing = (): string => {
      throw new Error('ENOENT');
    };
    expect(() => loadConfig({ ...BASE, WORKS_URL: 'ftp://x' }, missing)).toThrow(/WORKS_URL 은 http\(s\)/);
  });

  it('loadConfig_whenTokenFileMissing_propagatesReadError', () => {
    const missing = (): string => {
      throw new Error('ENOENT');
    };
    expect(() => loadConfig(BASE, missing)).toThrow('ENOENT');
  });

  it('rejectsEmptyTokenFile', () => {
    expect(() => loadConfig(BASE, () => '  \n')).toThrow(/RUNNER_TOKEN_FILE/);
  });

  it('loadConfig_whenWorkDiskTypePvcAndHostPathTrailingSlash_readsBoth', () => {
    const cfg = loadConfig({ ...BASE, AGENT_WORK_DISK_TYPE: 'pvc', AGENT_WORK_HOST_PATH: '/data/agents/' }, readFile);
    expect(cfg.workDiskType).toBe('pvc');
    expect(cfg.workHostPath).toBe('/data/agents');
  });

  it('loadConfig_whenWorkDiskTypeUnknown_fails', () => {
    expect(() => loadConfig({ ...BASE, AGENT_WORK_DISK_TYPE: 'nfs' }, readFile)).toThrow('AGENT_WORK_DISK_TYPE 은 hostPath 또는 pvc 여야 합니다');
  });

  it('loadConfig_whenWorkSweepEnvMissing_usesDefaults', () => {
    const cfg = loadConfig(BASE, readFile);
    expect(cfg.workSweepGraceDays).toBe(7);
    expect(cfg.workSweepImage).toBe('busybox:1.37');
  });

  it('loadConfig_whenWorkSweepGraceDaysZero_turnsSweepOff', () => {
    expect(loadConfig({ ...BASE, WORK_SWEEP_GRACE_DAYS: '0' }, readFile).workSweepGraceDays).toBe(0);
    expect(loadConfig({ ...BASE, WORK_SWEEP_GRACE_DAYS: ' 30 ' }, readFile).workSweepGraceDays).toBe(30);
    expect(loadConfig({ ...BASE, WORK_SWEEP_GRACE_DAYS: '365' }, readFile).workSweepGraceDays).toBe(365);
  });

  it.each(['-1', '366', 'abc', '1.5'])('loadConfig_whenWorkSweepGraceDaysInvalid_fails (%s)', (v) => {
    expect(() => loadConfig({ ...BASE, WORK_SWEEP_GRACE_DAYS: v }, readFile)).toThrow('WORK_SWEEP_GRACE_DAYS 는 0~365 의 정수여야 합니다');
  });

  it('loadConfig_whenWorkSweepImageBlank_usesDefault', () => {
    expect(loadConfig({ ...BASE, WORK_SWEEP_IMAGE: '   ' }, readFile).workSweepImage).toBe('busybox:1.37');
    expect(loadConfig({ ...BASE, WORK_SWEEP_IMAGE: ' registry.test/busybox:1.36 ' }, readFile).workSweepImage).toBe('registry.test/busybox:1.36');
  });

  it('loadConfig_whenWorkHostPathRelative_fails', () => {
    expect(() => loadConfig({ ...BASE, AGENT_WORK_HOST_PATH: 'data/agents' }, readFile)).toThrow('AGENT_WORK_HOST_PATH 는 절대 경로여야 합니다');
  });
});


