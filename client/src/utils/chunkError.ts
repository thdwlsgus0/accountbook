// 배포 직후, 배포 전에 열어 둔 탭이 아직 안 받은 페이지 파일(lazy로 나눈 chunk)을 요청하면
// 새 배포에는 그 이름의 파일이 없어서 받기에 실패한다. 이 에러는 코드 버그가 아니라 "새 버전이 나왔다"는 뜻이라
// 새로고침하면 해결된다. 브라우저마다 메시지가 달라서 여러 표현을 함께 본다.
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'ChunkLoadError' || CHUNK_ERROR.test(error.message);
}

// 새 버전 때문에 실패했으면 한 번만 자동으로 새로고침한다. 새로고침해도 또 실패하면(진짜 네트워크 문제 등)
// 무한 새로고침에 빠지지 않도록, 30초 안에 이미 한 번 했으면 하지 않고 화면에 안내만 한다.
const RELOAD_KEY = 'chunkReloadAt';
const RELOAD_GUARD_MS = 30_000;

export function reloadOnceForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false; // 저장소가 막혀 있으면 반복 여부를 알 수 없으니 자동 새로고침은 하지 않는다
  }
  window.location.reload();
  return true;
}
