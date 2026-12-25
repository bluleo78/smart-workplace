// 매뉴얼 도움말 묶음 만들기(WP-1504): 사용자 매뉴얼을 절 단위 묶음(manual-index.json·manual/<chapter>.json·manual-vars.json)과
// 도움말 그림 PNG 로 출력 폴더에 쓴다. 웹 빌드는 Vite 플러그인이 같은 lib(buildHelpBundle)를 직접 부르고, 이 명령은
// 사람이 산출물을 눈으로 보거나 서버 이미지 빌드(MCP)가 같은 배치를 만들 때 쓴다.
// 사용: node docs/manual/scripts/help-bundle.mjs [--out <dir>]  (기본 dist/manual/help, 저장소 루트 기준)
// 시작 전에 출력 폴더를 비운다. 내용 문제(problems)는 `[종류] 파일:줄 메시지` 로 찍고 하나라도 있으면 exit 1
// (그래도 산출물은 쓴다 — 생성은 관대·판정은 엄격). 사용법 오류(모르는 인자, 저장소 루트·그 위나 저장소 안 dist/ 밖을 가리키는 --out — 다른 저장소·워크트리 안도 같다,
// 비어 있지 않은데 이전 묶음이 아닌 --out)는 exit 2.
// --out 판정은 글자 경로뿐 아니라 심볼릭 링크를 푼 실제 자리로도 한다(아직 없는 폴더는 있는 부모까지 풀어 본다).
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { BOOKS, ROOT } from './lib/books.mjs';
import { buildBookHelpBundle, HELP_BUNDLE_FILES, writeHelpBundle } from './lib/help-bundle.mjs';

// 심볼릭 링크를 모두 푼 실제 경로. 아직 없는 부분은 있는 부모까지만 풀고 이름을 그대로 잇는다.
// 대상이 없는(끊긴) 링크는 「아직 없는 폴더」가 아니라 어디를 가리키는지 확인할 수 없는 경로라 오류를 그대로 던진다.
// native 를 쓰는 까닭: 대소문자를 가리지 않는 파일 시스템(Mac)에서 다르게 적은 글자까지 실제 이름으로 맞춘다.
function realPathOf(p) {
  try {
    return realpathSync.native(p);
  } catch (err) {
    if (err.code !== 'ENOENT' || lstatSync(p, { throwIfNoEntry: false })) throw err;
    return path.join(realPathOf(path.dirname(p)), path.basename(p));
  }
}

// target 이 들어 있는 가장 가까운 저장소의 루트. 이 저장소(root)는 .git 없이 푼 것이어도 저장소로 본다. 어느 저장소 안도 아니면 null.
// .git 은 있는지만 본다 — 원래 저장소에서는 폴더, 워크트리에서는 파일이다.
function checkoutOf(target, root) {
  for (let dir = target; ; dir = path.dirname(dir)) {
    if (dir === root || existsSync(path.join(dir, '.git'))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}

// 지워도 되는 자리인지 판정한다. 금지 자리면 오류 문구의 앞부분, 아니면 null.
function refusal(target, root) {
  // 출력 폴더는 시작 전에 통째로 지운다 — 저장소 루트나 그 위 폴더를 적으면 저장소가 날아가므로 사용법 오류로 막는다.
  const rel = path.relative(target, root);
  if (rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel))) {
    return '--out 은 저장소 루트이거나 그 위 폴더일 수 없습니다(시작 전에 지우므로)';
  }
  // 저장소 안이면 dist/ 아래(dist 자체 포함)만 받는다 — `--out docs/manual` 처럼 원본 폴더를 적으면 시작 전 지우기에 원고가 날아가므로.
  // 다른 저장소·워크트리도 같다 — 워크트리에서 원래 저장소의 폴더를 적으면 커밋하지 않은 원고까지 날아가므로.
  // 어느 저장소 안도 아닌 경로(임시 폴더·서버 이미지 빌드 자리)는 사용자가 고른 자리라 그대로 받는다.
  const checkout = checkoutOf(target, root);
  if (checkout === null || path.relative(checkout, target).split(path.sep)[0] === 'dist') return null;
  // 링크를 거친 글자 경로는 이 저장소가 다른 이름으로 보이므로 실제 자리로 견줘 문구를 고른다.
  return realPathOf(checkout) === realPathOf(root)
    ? '--out 은 저장소 안이면 dist/ 아래여야 합니다(시작 전에 지우므로)'
    : `--out 은 다른 저장소 안이면 dist/ 아래여야 합니다(시작 전에 지우므로, 그 저장소 ${checkout})`;
}

// 지우면 이전 묶음이 아닌 것을 잃는 자리인지. 자리 판정(refusal)은 위쪽만 보므로, 저장소·워크트리를 품은 상위 폴더나
// dist/ 안에 받아 둔 저장소는 여기서 막는다. 표지(목차 파일)가 있고 묶음이 만드는 이름만 있어야 이전 묶음으로 본다.
function holdsOtherContent(target) {
  const stat = lstatSync(target, { throwIfNoEntry: false });
  // 링크면 지우기가 링크만 없애고 대상 내용은 남는다.
  if (!stat || stat.isSymbolicLink()) return false;
  if (!stat.isDirectory()) return true;
  const names = readdirSync(target);
  if (names.length === 0) return false;
  const bundleNames = Object.values(HELP_BUNDLE_FILES);
  return !names.includes(HELP_BUNDLE_FILES.index) || names.some((name) => !bundleNames.includes(name));
}

// 명령줄에서 --out 값을 읽는다. 모르는 인자는 사용법 오류로 멈춘다(오타로 엉뚱한 곳에 쓰지 않게).
function parseArgs(argv) {
  let out = 'dist/manual/help';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) out = argv[++i];
    else {
      console.error(`알 수 없는 인자: ${argv[i]} (사용: node docs/manual/scripts/help-bundle.mjs [--out <dir>])`);
      process.exit(2);
    }
  }
  const resolved = path.resolve(ROOT, out);
  // 세 경로를 모두 본다: 준 경로(글자 판정), 지우기가 닿는 자리(부모의 링크만 푼다 — rm 은 마지막 링크를 따라가지 않고
  // 링크 자체를 지우므로), 링크가 가리키는 곳. 판정만 실제 경로로 하고 지우고 쓰는 것은 준 경로 그대로다.
  let checks;
  let otherContent;
  try {
    const realRoot = realPathOf(ROOT);
    checks = [
      [resolved, ROOT],
      [path.join(realPathOf(path.dirname(resolved)), path.basename(resolved)), realRoot],
      [realPathOf(resolved), realRoot],
    ];
    otherContent = holdsOtherContent(resolved);
  } catch (err) {
    // 순환 링크·읽을 수 없는 폴더처럼 무엇을 지우게 될지 알 수 없으면 지우지 않는다.
    console.error(`--out 의 실제 위치를 확인할 수 없습니다(시작 전에 지우므로 멈춥니다): ${resolved} — ${err.message}`);
    process.exit(2);
  }
  for (const [target, root] of checks) {
    const message = refusal(target, root);
    if (!message) continue;
    console.error(`${message}: ${resolved}${target === resolved ? '' : ` → ${target}`}`);
    process.exit(2);
  }
  if (otherContent) {
    console.error(
      `--out 에 이전 도움말 묶음이 아닌 내용이 있습니다(시작 전에 지우므로 멈춥니다 — 비어 있거나 이전 묶음만 든 폴더만 받습니다): ${resolved}`,
    );
    process.exit(2);
  }
  return { out: resolved };
}

const { out } = parseArgs(process.argv.slice(2));
// 묶음은 사용자 책만(운영자 앱 도움말은 범위 밖 — 설계 2절). 그림 PNG 는 미리 만들어 커밋한 폴더에서 복사한다.
// 그림 폴더·그림 있음 판정·문제 줄 서식은 웹 vite 플러그인과 같은 buildBookHelpBundle 이 정한다.
const { bundle, figuresDir, problemLines } = await buildBookHelpBundle(BOOKS.user);

await rm(out, { recursive: true, force: true });
await writeHelpBundle(bundle, out, { figuresDir });

// 형식 검증 오류(생성기 버그 안전망 — 내용 문제가 아니라 코드 문제지만 그래도 exit 1)와 내용 문제를 그 순서로 찍는다.
for (const line of problemLines) console.log(line);

const sections = bundle.index.reduce((n, c) => n + c.sections.length, 0);
console.log(
  `도움말 묶음: 장 ${bundle.index.length} · 절 ${sections} · 그림 ${bundle.figures.length} · 문제 ${bundle.problems.length} → ${path.relative(ROOT, out) || '.'}`,
);
process.exit(problemLines.length ? 1 : 0);
