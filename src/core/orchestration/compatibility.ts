/**
 * File-compatibility selection (spec 0006, plan §4 step 2). Loader **+** Minecraft version is the
 * primary compatibility key (DOMAIN-KNOWLEDGE §1), so a file is usable only if it lists both.
 */
import { type Loader, type ModFile, preferRelease } from '../domain/index.ts';

/** Does this file support the brief's loader family and Minecraft version, and can it be pinned? */
export function isFileCompatible(file: ModFile, loader: Loader, minecraftRaw: string): boolean {
  return (
    file.loaders.includes(loader.family) &&
    file.gameVersions.includes(minecraftRaw) &&
    (file.hashes.sha512 !== undefined || file.hashes.sha1 !== undefined)
  );
}

/**
 * Pick the file to pin from a project's versions (spec 0006 FR-11): the newest compatible
 * **release**; only when no compatible release exists, the newest beta; then the newest alpha. The
 * provider yields newest-first, so among files of the same channel the first one wins. Returns
 * `undefined` when nothing matches.
 */
export function pickCompatibleFile(
  files: readonly ModFile[],
  loader: Loader,
  minecraftRaw: string,
): ModFile | undefined {
  return preferRelease(files.filter((file) => isFileCompatible(file, loader, minecraftRaw)));
}
