import * as path from 'path';

export interface WorkspaceRoot {
  name: string;
  fsPath: string;
  /** A folder outside the workspace the bears may read but never change (teddyOffice.readFolders). */
  readOnly?: boolean;
}

export type ResolvedPath =
  | { ok: true; absPath: string; root: WorkspaceRoot; relPath: string }
  | { ok: false; error: string };

/** True when target is root itself or somewhere beneath it. Case-insensitive on Windows paths. */
export function isInside(root: string, target: string, p: path.PlatformPath = path): boolean {
  const rel = p.relative(p.resolve(root), p.resolve(target));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + p.sep) && !p.isAbsolute(rel));
}

/**
 * Resolves a path a bear asked for. Relative paths are taken from the first workspace folder,
 * or from a named folder ("folderName/sub/file") in a multi-root workspace. Anything that lands
 * outside every workspace folder is refused. Symlinks are checked separately with realpath.
 */
export function resolveInWorkspace(
  roots: readonly WorkspaceRoot[],
  requested: unknown,
  p: path.PlatformPath = path,
): ResolvedPath {
  if (roots.length === 0) {
    return { ok: false, error: 'No workspace folder is open.' };
  }
  const raw = typeof requested === 'string' ? requested.trim().replace(/^["']|["']$/g, '') : '';
  if (!raw) {
    return { ok: false, error: 'A path is required.' };
  }
  if (raw.includes('\0')) {
    return { ok: false, error: 'That path is not valid.' };
  }
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(raw)) {
    return { ok: false, error: 'Use a workspace-relative path such as "src/app.ts", not a URI.' };
  }
  const outside = `"${raw}" is outside the workspace. Bears can only read files inside the workspace.`;

  if (p.isAbsolute(raw)) {
    const abs = p.resolve(raw);
    const root = roots.find((r) => isInside(r.fsPath, abs, p));
    return root ? { ok: true, absPath: abs, root, relPath: relativeOf(root, abs, p) } : { ok: false, error: outside };
  }

  const normalised = raw.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  const firstSegment = normalised.split('/')[0];
  const named = roots.length > 1 ? roots.find((r) => r.name === firstSegment) : undefined;
  const root = named ?? roots[0];
  const rest = named ? normalised.slice(firstSegment.length + 1) : normalised;
  const abs = p.resolve(root.fsPath, rest || '.');
  if (!isInside(root.fsPath, abs, p)) {
    return { ok: false, error: outside };
  }
  return { ok: true, absPath: abs, root, relPath: relativeOf(root, abs, p) };
}

function relativeOf(root: WorkspaceRoot, abs: string, p: path.PlatformPath): string {
  return (p.relative(root.fsPath, abs) || '.').split(p.sep).join('/');
}
