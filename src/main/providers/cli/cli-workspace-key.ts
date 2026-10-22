/**
 * Workspace identity and WSL path mapping for CliProvider.
 *
 * Split out of cli-provider.ts; pure functions with no provider state.
 */

import type { CliWorkspaceContext } from '../../../shared/provider-types';
import { asAbsolutePath, type AbsolutePath } from '../../../shared/absolute-path';
import { serializePermissionsForKey } from './cli-channel-permissions';

/**
 * 세션 격리 키 — 값이 바뀌면 캐시된 CLI 대화를 버린다.
 *
 * 프로젝트 workspace 와 consensus-only workspace 는 cwd 가 같아도 서로
 * 다른 키를 갖는다 (scope 접두사). 권한 플래그 계산 근거가 다르므로
 * 같은 세션을 이어 쓰면 안 된다.
 */
export function cliWorkspaceKey(workspace: CliWorkspaceContext): string {
  if (workspace.scope === 'consensus-only') {
    return ['consensus-only', workspace.cwd, workspace.consensusPath].join(
      '|',
    );
  }
  return [
    'project',
    workspace.projectId,
    workspace.cwd,
    workspace.consensusPath,
    workspace.projectKind,
    workspace.permissionMode,
    workspace.dangerousAutonomyOptIn === true ? 'dangerous' : 'normal',
    // R12-W T12 — 채널 권한이 바뀌면 argv 도 바뀐다. 키에 넣지 않으면
    // 이미 떠 있는 persistent 프로세스가 옛 권한으로 계속 돌아
    // (R12-W D4) 권한 변경이 CLI 까지 닿지 못한다.
    serializePermissionsForKey(workspace.permissions),
  ].join('|');
}

/**
 * Windows 네이티브 경로를 WSL 안에서 보이는 `/mnt/<drive>/...` 형태로 옮긴다.
 *
 * 반환값도 절대경로다 — 입력이 이미 `AbsolutePath` 이고, 변환 결과는 항상
 * `/mnt/` 로 시작하거나 (WSL 이 아니면) 입력 그대로다. 드라이브 문자를
 * 뽑지 못하면 변환하지 않고 throw 한다.
 */
export function toCliVisiblePath(nativePath: AbsolutePath, wslDistro: string | undefined): AbsolutePath {
  if (!wslDistro || process.platform !== 'win32') {
    return nativePath;
  }
  if (nativePath.startsWith('/')) return nativePath;

  const normalized = nativePath.replace(/\//g, '\\');
  const drive = /^([A-Za-z]):\\?(.*)$/.exec(normalized);
  if (!drive) {
    throw new Error(
      `WSL CLI workspace path must be a drive path or WSL path: ${nativePath}`,
    );
  }
  const driveLetter = drive[1];
  if (!driveLetter) {
    throw new Error(
      `WSL CLI workspace path is missing a drive letter: ${nativePath}`,
    );
  }
  const tail = drive[2]?.replace(/\\/g, '/') ?? '';
  return asAbsolutePath(
    `/mnt/${driveLetter.toLowerCase()}${tail ? `/${tail}` : ''}`,
    'CliProvider.toCliVisiblePath',
  );
}
