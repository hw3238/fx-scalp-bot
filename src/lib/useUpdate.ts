import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CURRENT,
  fetchLatestVersion,
  isNewer,
  type RemoteVersion,
  type UpdateCheckState,
} from './update';
import { canInstallApk, downloadAndInstallApk, isNative, nativeAppInfo, openInstallPermissionSettings } from './native';

export type ApkPhase = 'idle' | 'permission' | 'downloading' | 'installed' | 'error';

export interface ApkUpdateState {
  phase: ApkPhase;
  /** 0~100 */
  pct: number;
  note: string;
}

const IDLE: ApkUpdateState = { phase: 'idle', pct: 0, note: '' };

/**
 * 앱 안에서 바로 업데이트 (v1.0.8).
 * - 앱(APK)에서는 APK 를 내려받아 진행률을 보여 주고 Android 설치 화면을 연다.
 * - 웹 브라우저에서는 새 탭으로 APK 를 내려받는다.
 */
export function useApkUpdate() {
  const [state, setState] = useState<ApkUpdateState>(IDLE);
  const reset = useCallback(() => setState(IDLE), []);

  const start = useCallback(async (url: string | null | undefined) => {
    if (!url) {
      setState({ phase: 'error', pct: 0, note: '내려받을 APK 주소를 찾지 못했습니다.' });
      return;
    }
    if (!isNative()) {
      window.open(url, '_blank', 'noopener');
      setState({ phase: 'installed', pct: 100, note: '새 탭에서 APK를 내려받습니다. 내려받은 파일을 눌러 설치하세요.' });
      return;
    }
    const allowed = await canInstallApk();
    if (!allowed) {
      await openInstallPermissionSettings();
      setState({
        phase: 'permission',
        pct: 0,
        note: '설정에서 스캘프 FX의 "앱 설치 허용"을 켠 뒤 다시 눌러 주세요.',
      });
      return;
    }
    setState({ phase: 'downloading', pct: 0, note: 'APK를 내려받는 중…' });
    try {
      const res = await downloadAndInstallApk(url, (pct) =>
        setState({ phase: 'downloading', pct, note: `APK 내려받는 중 ${pct}%` }),
      );
      if (res?.needsPermission) {
        setState({
          phase: 'permission',
          pct: 0,
          note: '설정에서 스캘프 FX의 "앱 설치 허용"을 켠 뒤 다시 눌러 주세요.',
        });
        return;
      }
      if (res?.started) {
        setState({ phase: 'installed', pct: 100, note: '설치 화면을 열었습니다. "설치"를 눌러 마무리하세요. 계좌·토큰 설정은 그대로 유지됩니다.' });
        return;
      }
      setState({ phase: 'error', pct: 0, note: '다운로드를 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.' });
    } catch (e) {
      setState({ phase: 'error', pct: 0, note: e instanceof Error ? e.message : '업데이트에 실패했습니다.' });
    }
  }, []);

  return { state, start, reset };
}

/**
 * 배포된 version.json 과 지금 설치본을 비교한다.
 * 앱에서는 설치된 APK 의 versionCode 를, 웹에서는 번들 버전을 기준으로 본다.
 */
export function useUpdateCheck(auto = true) {
  const [state, setState] = useState<UpdateCheckState>({ status: 'idle' });
  const [installed, setInstalled] = useState<{ version: string; versionCode: number }>(CURRENT);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ status: 'checking' });
    try {
      const info = await nativeAppInfo();
      const current = info
        ? { version: info.versionName || CURRENT.version, versionCode: info.versionCode }
        : CURRENT;
      setInstalled(current);
      const remote = await fetchLatestVersion();
      if (!remote) {
        setState({ status: 'error', note: '업데이트 정보를 확인하지 못했습니다(네트워크·배포 상태).' });
        return;
      }
      setCheckedAt(Date.now());
      if (isNewer(remote, current)) setState({ status: 'available', remote });
      else setState({ status: 'latest', current: current.version });
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    if (!auto) return;
    // 첫 화면이 뜬 뒤에 조용히 한 번 확인한다(테스트는 ?noupdate=1 로 끈다).
    try {
      if (new URLSearchParams(window.location.search).get('noupdate') === '1') return;
    } catch {
      /* 주소를 읽을 수 없는 환경 */
    }
    const id = window.setTimeout(() => void check(), 1500);
    return () => window.clearTimeout(id);
  }, [auto, check]);

  return { state, installed, checkedAt, check };
}

export type { RemoteVersion };
