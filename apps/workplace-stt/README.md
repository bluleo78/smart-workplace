# workplace-stt

회의 녹음 음성 변환 서버. workplace-api 가 회의 녹음을 보내면 발화 목록(시각·화자·글)으로 돌려준다. 변환 엔진은 사내 Mac 의 whispermlx(Apple Silicon, 기본) 또는 클러스터 CPU Pod 의 faster-whisper(「CPU Pod 로 켜기」)이고, 한 번에 하나씩 처리한다. 서버가 다시 떠도 처리 중이던 작업을 이어서 한다.

## 규격

기본 주소 `127.0.0.1:6100`. 모든 요청에 `Authorization: Bearer {키}` 가 필요하다(`GET /healthz` 는 제외).

- `POST /v1/jobs?language=ko&speakers=3` — 헤더 `Idempotency-Key`, 본문은 소리 파일. 202 `{"id"}`. 같은 키를 다시 보내면 같은 id(그 작업이 실패했거나 결과를 잃었으면 새 작업). 상한 초과는 413, 빈 본문은 400, Whisper 가 모르는 언어 코드는 422 `UNSUPPORTED_LANGUAGE`.
- `GET /v1/jobs/{id}` — `{"status":"queued|running|done|failed","diarized":true,"utterances":[{"startMs","endMs","speaker":1,"text"}],"error":{"code","retryable"}}`. 없으면 404. 실패 코드: `NOT_AUDIO`·`ENGINE_CRASHED`(재시도 불가), `ENGINE_ERROR`(재시도 가능 — 결과 파일을 잃은 경우 포함).
- `DELETE /v1/jobs/{id}` — 204. 처리 중이어도 지우며, 끝난 뒤 되살아나지 않는다.

화자 구분 토큰이 없으면 `diarized:false`(화자 없이 글만). faster-whisper 는 토큰이 있어도 녹음이 `STT_DIARIZE_MAX_MINUTES`(기본 120분)보다 길면 화자 구분을 건너뛰고 `diarized:false` 로 돌려준다. 서버는 뜰 때 변환 모델을 먼저 올리고, faster-whisper 는 토큰이 있으면 화자 구분 모델까지 올린다(받지 못하면 뜨지 않는다). whispermlx 가 없거나 `STT_MODEL` 이 잘못됐으면 뜨지 않고 끝난다(로그 확인, launchd 는 60초 간격으로 다시 띄운다). 기본 정렬 모델이 없는 언어는 정렬 없이 구간 시각으로 돌려준다. 회의 내용(전문·소리)은 로그에 남기지 않고 id 만 남긴다.

## 설치(사내 Mac, Apple Silicon)

선행: `brew install uv ffmpeg`.

```bash
cd apps/workplace-stt
./install.sh
```

하는 일: 의존성 설치 → 모델 내려받기 → `~/.config/genia-stt/env` 만들기(없을 때만, 키는 무작위로 생성, 권한 600) → LaunchAgent(`kr.iacloud.genia-stt`) 등록 → `/healthz` 확인. 다시 실행해도 키는 그대로다. 로그는 `~/Library/Logs/genia-stt.log`.

### 잠자기 끄기

서버가 자는 Mac 에서는 요청을 못 받는다. 전원에 연결된 채로 시스템·디스크는 안 자고 디스플레이만 잠들게 한다.

```bash
sudo pmset -a sleep 0 disksleep 0
```

### 키 보기·바꾸기

- 보기: `grep STT_API_KEY ~/.config/genia-stt/env` (화면·채팅·이슈에 붙여 넣지 않는다)
- 바꾸기: 파일의 `STT_API_KEY=` 값을 새 값(`openssl rand -hex 32`)으로 고치고 `launchctl kickstart -k gui/$(id -u)/kr.iacloud.genia-stt`. 그다음 api 쪽 키도 같은 값으로 바꾼다. 이 파일은 `run.sh` 가 셸로 읽으므로(source) 값은 `STT_API_KEY='...'` 처럼 작은따옴표로 감싸고(`write_env.sh` 가 그렇게 쓴다), 공백이 든 경로도 반드시 따옴표 안에 둔다.

## 연결

서버는 `127.0.0.1` 만 듣는다. 다른 기계(api)가 부르려면 둘 중 하나를 쓴다.

- HTTPS 프록시: Mac 에서 Caddy 로 감싼다. 예(`Caddyfile`): `stt.example.internal { reverse_proxy 127.0.0.1:6100 }`
- VPN: 같은 VPN 안에서 프록시 주소로 부른다.

workplace-api 쪽 설정(환경 변수):

| 변수 | 값 |
| --- | --- |
| `WIKI_STT_TYPE` | `http`(`none` 은 끔, `fake` 는 시험용) |
| `WIKI_STT_BASE_URL` | 프록시 주소. 예 `https://stt.example.internal` |
| `WIKI_STT_API_KEY` | 위 `STT_API_KEY` 와 같은 값 |

## CPU Pod 로 켜기

Mac 없이 클러스터에서 돌린다. 운영 차트(`deploy/helm`)에 들어 있고 기본은 꺼져 있다(`stt.enabled: false`). 엔진은 faster-whisper(int8), 화자 구분은 pyannote 다.

1. **Secret 에 키 넣기** — `smart-workplace-secrets`(`existingSecret`)에 아래를 더한다. 값은 저장소·이슈·채팅에 남기지 않는다.

   | 키 | 필요 | 값 |
   | --- | --- | --- |
   | `WIKI_STT_API_KEY` | 필수 | `openssl rand -hex 32`. api 와 stt 가 같이 읽는다. 없으면 stt Pod 가 뜨지 않아 배포가 실패한다 |
   | `STT_HF_TOKEN` | 화자 구분할 때만 | Hugging Face 읽기 토큰. 먼저 `pyannote/speaker-diarization-community-1` 등 pyannote 모델 약관에 동의한다 |

   ```bash
   NS="--context iacloud-prod-public -n smart-workplace"
   KEY=$(openssl rand -hex 32)
   kubectl $NS patch secret smart-workplace-secrets -p "{\"stringData\":{\"WIKI_STT_API_KEY\":\"$KEY\"}}"
   ```

2. **설정** — `deploy/helm/values.prod.yaml` 에 더한다. 반영 도구(`release.mjs`)는 작업 트리가 아니라 **릴리스 태그의 차트**를 쓰므로, 고친 파일을 커밋·머지하고 새 릴리스 태그로 반영해야 적용된다. `baseUrl` 은 비워 둔다(차트가 `http://stt:7100` 을 넣는다. 적어 두면 그 주소가 이긴다).

   ```yaml
   stt:
     enabled: true
   api:
     wikiStt:
       type: http
   ```

   `api:` 키는 파일에 이미 있으니 그 아래에 `wikiStt` 만 더한다.

3. **배포** — `values.prod.yaml` 을 커밋·머지하고 새 릴리스 태그를 만들어 평소 릴리스 반영(`docs/ops/release.md`)을 따른다. 첫 기동은 변환 모델 약 1.6GB 를 받아 오래 걸린다(startupProbe 는 30분까지 기다린다). `STT_HF_TOKEN` 을 넣었으면 화자 구분 모델도 기동 때 받아 올린다 — 토큰이 틀렸거나 약관에 동의하지 않았으면 Pod 가 뜨지 못해 배포 때 드러난다(`kubectl $NS logs deploy/stt`). 반영 도구의 `helm upgrade --wait` 제한은 15분이라, 내려받기가 느리면 Pod 는 계속 뜨는 중인데 반영만 실패로 끝날 수 있다 — 아래 확인으로 Pod 상태를 본다.

4. **확인**

   ```bash
   kubectl $NS rollout status deploy/stt --timeout=30m
   kubectl $NS logs deploy/stt
   kubectl $NS port-forward deploy/stt 7100:7100
   curl localhost:7100/healthz   # 다른 터미널에서. {"ok":true,"engine":"faster-whisper"}
   ```

   그 뒤 노트에서 짧은 녹음을 올려 전문이 만들어지는지, 토큰을 넣었다면 화자가 나뉘는지 본다.

5. **자원·스레드·노드 고르기** (`values.yaml` 의 `stt`)
   - 기본 자원은 requests CPU 4·메모리 8Gi, limits CPU 8·메모리 8Gi. 여유 있는 노드가 없으면 Pod 가 `Pending` 이다.
   - 스레드 수는 CPU 제한의 정수 부분(최소 1)을 따른다. `stt.cpuThreads` 로 줄일 수 있고, 제한보다 크게 주거나 CPU 제한을 지우면 렌더가 실패한다.
   - `stt.nodeSelector`·`tolerations`·`affinity` 로 노드를 고른다.
   - 화자 구분은 `stt.diarizeMaxMinutes`(기본 120분) 이하의 녹음에만 한다. pyannote 군집화 메모리가 녹음 길이의 제곱으로 늘어(4시간이면 군집화에만 수 GB — 실제 모델로 재지 않은 추정) 8Gi 를 넘으면 Pod 가 죽고 전문까지 잃기 때문이다. 한도 안에서도 화자 구분이 오류로 실패하면 글만 남긴다. 한도를 늘리려면 메모리(`stt.resources` 의 requests·limits)도 함께 늘린다.
   - 볼륨 `stt-data`(기본 30Gi, `stt.storage.size`·`storageClass`)에 작업 파일(업로드 임시 파일 포함)과 모델이 쌓인다. 작업 DB 가 SQLite 라 로컬·블록 볼륨을 권한다. 운영의 유일한 StorageClass 는 NFS 다 — 연결 하나만 쓰므로 돌 수는 있지만, Pod 나 노드가 갑자기 죽으면 NFS 잠금이 늦게 풀려 다음 Pod 가 한동안 다시 뜨기를 되풀이할 수 있다. 처음 켤 때 Pod 를 한 번 다시 띄워 작업이 이어지는지 확인한다.

6. **끄기** — ① `values.prod.yaml` 에서 `api.wikiStt.type: none`(새 녹음 올리기를 막는다. 진행 중이던 녹음은 24시간 기다린 뒤 실패한다 — 먼저 끝나기를 기다리는 편이 낫다) ② `stt.enabled: false` ③ 커밋·머지하고 새 릴리스 태그로 반영한다. `type` 은 반드시 함께(또는 먼저) 되돌린다 — `http` 이고 `baseUrl` 이 빈 채 stt 만 끄면 까닭을 적은 오류로 차트 렌더가 실패해 반영되지 않는다(api 는 빈 주소로 뜨지 못한다). 볼륨 `stt-data` 는 남는다(`helm.sh/resource-policy: keep`). 다시 켜면 모델을 새로 받지 않는다. 영영 지우려면 `kubectl $NS delete pvc stt-data`.

### 끊긴 작업

배포·재시작으로 Pod 가 다시 뜨면 처리 중이던 작업은 **처음부터** 다시 한다. 같은 작업이 3번 시작하고도 끝나지 못하면 `ENGINE_CRASHED` 로 실패한다(재시도 불가). 긴 녹음이 도는 중에는 반영을 피한다. 복제본은 1개라(`Recreate`) 반영하는 동안 잠깐 요청을 받지 못한다.

## 서버 환경 변수

`STT_API_KEY`(필수) · `STT_ENGINE`(`whispermlx`|`faster-whisper`|`fake`, 기본 whispermlx. 이미지 기본은 faster-whisper) · `STT_MODEL`(기본 `large-v3-turbo`) · `STT_CPU_THREADS`(faster-whisper 만, 1 이상 정수. 기본 = 쓸 수 있는 코어 수, 최대 8) · `STT_DIARIZE_MAX_MINUTES`(faster-whisper 만, 1 이상 정수, 기본 120. 더 긴 녹음은 화자 구분을 건너뛴다 — 군집화 메모리가 길이의 제곱으로 늘기 때문이며, 늘리려면 메모리도 함께 늘린다) · `STT_DATA_DIR`(기본 `./data`) · `HF_HOME`(모델 캐시 위치) · `STT_HF_TOKEN`(화자 구분) · `STT_JOB_TTL_HOURS`(기본 24) · `STT_MAX_BYTES`(기본 1 GiB).

## 화자 구분 토큰

화자 구분은 pyannote 모델을 쓴다. Hugging Face 계정에서 pyannote 모델(`pyannote/speaker-diarization-community-1` 등 whispermlx 가 안내하는 모델) 약관에 동의하고 읽기 토큰을 만든 뒤, `~/.config/genia-stt/env` 의 `STT_HF_TOKEN=` 에 적고 서버를 다시 띄운다. 토큰이 없으면 `diarized:false` 로 글만 돌려준다.

## 비교 시험

```bash
cd apps/workplace-stt
uv run python scripts/compare.py 회의.m4a --speakers 3
```

`~/stt-compare/회의.m4a.whispermlx.txt`(줄마다 `[HH:MM:SS] 화자 N: 글`)와 `.json`(걸린 시간·최대 메모리·발화 수)이 생긴다. 옵션: `--out` `--model` `--language` `--speakers` `--engine whispermlx|faster-whisper|fake`. 결과 파일 이름의 엔진 자리는 `--engine faster-whisper` 면 `faster-whisper`, 나머지는 `whispermlx` 다. faster-whisper 로 돌릴 때는 `uv run --extra cpu python scripts/compare.py 회의.m4a --engine faster-whisper`(Linux x86_64, 스레드는 `STT_CPU_THREADS`, 화자 구분 길이 한도는 `STT_DIARIZE_MAX_MINUTES`). 전문은 화면에 출력하지 않는다.

같은 녹음을 CLOVA 에도 돌려 두 전문을 나란히 놓고 고유명사·숫자·화자 나눔을 본다. **녹음과 전문은 저장소·이슈에 올리지 않는다**(결과 폴더가 저장소 밖인 이유).

### 1시간 녹음 시간과 임베딩 응답 시간

1. 1시간짜리 녹음으로 `compare.py` 를 돌려 `seconds` 를 본다.
2. 변환이 도는 동안 같은 Mac 의 Ollama 임베딩 응답 시간을 잰다. 예: 다른 터미널에서 `time curl -s localhost:11434/api/embed -d '{"model":"<임베딩 모델>","input":"시험"}'` 를 몇 번 반복한다. 변환 전·중 시간을 비교해 같은 기계를 함께 쓸 수 있는지 판단한다.

## 개발·테스트

Linux 등에서는 가짜 변환기로 돈다.

```bash
cd apps/workplace-stt
uv run pytest -q
STT_API_KEY=dev STT_ENGINE=fake uv run uvicorn app.main:app --port 6100
```

실제 CPU 엔진을 돌리려면 `cpu` extra 를 붙인다(Linux x86_64, 첫 실행에 모델을 받는다). `uv run --extra cpu` 없이는 faster-whisper 가 설치돼 있지 않다.

```bash
STT_API_KEY=dev STT_ENGINE=faster-whisper uv run --extra cpu uvicorn app.main:app --port 6100
```

## Mac 에서 확인하지 못한 것

이 서버는 Linux 에서 개발해 아래는 실제 Mac 에서 확인하지 못했다. 설치 때 먼저 점검한다.

- `install.sh`·`run.sh`·LaunchAgent 등록과 재시작 동작
- whispermlx 의 실제 호출(모델 적재, 정렬, 화자 구분 API 이름·인자)과 변환 품질·속도
- 최대 메모리 측정값(`maxRssMb`)의 단위 환산
