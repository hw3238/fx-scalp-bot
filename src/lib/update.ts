import { APP_VERSION, APP_VERSION_CODE } from './types';

/**
 * 인앱 APK 업데이트 (v1.0.8).
 *
 * 배포된 gh-pages 루트의 `version.json` 을 읽어 지금 설치된 앱(versionCode)보다 높으면
 * 앱 안에서 APK 를 내려받아 Android 설치 화면을 띄운다. 공개 APK 에는 토큰이 없고,
 * 기존 설치본의 localStorage·SharedPreferences(토큰·계좌·기법)는 업데이트해도 그대로 남는다.
 */

export const VERSION_URL = 'https://hw3238.github.io/fx-scalp-bot/version.json';
export const PUBLIC_APK_URL = 'https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v1.0.8.apk';

export interface RemoteVersion {
  version: string;
  versionCode: number;
  apkUrl: string;
  notes?: string;
  publishedAt?: string;
  sizeBytes?: number;
  sha256?: string;
}

/** 지금 실행 중인 앱 버전 (웹도 같은 값으로 비교한다) */
export const CURRENT: { version: string; versionCode: number } = {
  version: APP_VERSION,
  versionCode: APP_VERSION_CODE,
};

/** "1.0.8" → 1000008 처럼 비교 가능한 정수로 만든다 (versionCode 가 없을 때만 쓴다) */
export function versionCodeOf(version: string): number {
  const parts = String(version ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((p) => Number.parseInt(p, 10));
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  const [a = 0, b = 0, c = 0] = parts;
  return a * 1_000_000 + b * 1_000 + c;
}

/** 원격 버전이 지금 설치본보다 새 버전인가 */
export function isNewer(remote: Partial<RemoteVersion> | null | undefined, current = CURRENT): boolean {
  if (!remote) return false;
  const code = Number(remote.versionCode);
  if (Number.isFinite(code) && code > 0) return code > current.versionCode;
  const vcode = versionCodeOf(String(remote.version ?? ''));
  return vcode > versionCodeOf(current.version);
}

export function normalizeRemote(raw: unknown): RemoteVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const version = typeof row.version === 'string' ? row.version.trim() : '';
  const apkUrl = typeof row.apkUrl === 'string' ? row.apkUrl.trim() : '';
  if (!version || !apkUrl) return null;
  const code = Number(row.versionCode);
  return {
    version,
    versionCode: Number.isFinite(code) && code > 0 ? code : versionCodeOf(version),
    apkUrl,
    notes: typeof row.notes === 'string' ? row.notes : undefined,
    publishedAt: typeof row.publishedAt === 'string' ? row.publishedAt : undefined,
    sizeBytes: Number.isFinite(Number(row.sizeBytes)) ? Number(row.sizeBytes) : undefined,
    sha256: typeof row.sha256 === 'string' ? row.sha256 : undefined,
  };
}

/**
 * 배포된 version.json 을 읽는다. 실패(오프라인·404·형식 오류)하면 null.
 * CDN 캐시를 피하려고 쿼리 문자열을 붙인다.
 */
export async function fetchLatestVersion(timeoutMs = 7000): Promise<RemoteVersion | null> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(`${VERSION_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      signal: ctrl?.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    return normalizeRemote(await res.json());
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type UpdateCheckState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'latest'; current: string }
  | { status: 'available'; remote: RemoteVersion }
  | { status: 'error'; note: string };
