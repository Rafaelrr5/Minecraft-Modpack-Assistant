/**
 * An in-memory mod catalog for crash-fix tests (spec 0030): projects with several builds, real
 * sha512/sha1 hashes over small fake jar bytes, and a transport that serves those bytes — so the
 * whole fix path (resolve → pin → download → verify) runs offline. Lives under `__fixtures__/`, so it
 * is excluded from the build.
 */
import type { Dependency, LoaderFamily, Mod, ModFile, PackStateMod, ReleaseChannel, Side } from '../../domain/index.ts';
import type { JarTransport, ModSourceProvider, SearchQuery, VersionFilter } from '../../ports/index.ts';
import { hashBytes } from '../../install/verify.ts';

export interface FakeBuild {
  readonly versionId: string;
  readonly versionNumber: string;
  readonly gameVersions: readonly string[];
  readonly loaders?: readonly LoaderFamily[];
  readonly dependencies?: readonly Dependency[];
  readonly side?: Side;
  readonly channel?: ReleaseChannel;
  /** ISO date; newest first. */
  readonly published: string;
}

export interface FakeProject {
  readonly slug: string;
  readonly projectId: string;
  readonly name: string;
  readonly categories?: readonly string[];
  readonly builds: readonly FakeBuild[];
}

/** The bytes the transport serves for a build — its hash is what the catalog pins. */
export function jarBytes(versionId: string): Uint8Array {
  return new TextEncoder().encode(`fake jar ${versionId}`);
}

export function jarUrl(versionId: string): string {
  return `https://cdn.test/${versionId}.jar`;
}

export class FakeCatalog implements ModSourceProvider {
  readonly id = 'fake';
  /** Set to make every call throw, like an unreachable catalog (AC-8). */
  failing = false;
  readonly #projects: readonly FakeProject[];

  constructor(projects: readonly FakeProject[]) {
    this.#projects = projects;
  }

  #find(ref: string): FakeProject {
    if (this.failing) throw new Error('network unreachable');
    const project = this.#projects.find((p) => p.slug === ref || p.projectId === ref);
    if (!project) throw new Error(`404 unknown project: ${ref}`);
    return project;
  }

  file(ref: string, versionId: string): ModFile {
    const project = this.#find(ref);
    const build = project.builds.find((b) => b.versionId === versionId);
    if (!build) throw new Error(`no build ${versionId}`);
    return toFile(project, build);
  }

  /** The pinned pack entry for one build, as orchestration would pin it. */
  pinned(ref: string, versionId: string): PackStateMod {
    const project = this.#find(ref);
    const file = this.file(ref, versionId);
    return {
      name: project.name,
      slug: project.slug,
      fileName: file.fileName,
      side: file.side,
      provider: 'fake',
      projectId: project.projectId,
      versionId,
      download: { url: file.downloadUrl, hashFormat: 'sha512', hash: file.hashes.sha512! },
    };
  }

  async getMod(ref: string): Promise<Mod> {
    const p = this.#find(ref);
    return { provider: 'fake', projectId: p.projectId, slug: p.slug, name: p.name, categories: [...(p.categories ?? [])] };
  }

  async listVersions(ref: string, filter?: VersionFilter): Promise<ModFile[]> {
    const project = this.#find(ref);
    return [...project.builds]
      .sort((a, b) => b.published.localeCompare(a.published))
      .map((b) => toFile(project, b))
      .filter((f) => !filter?.loaders?.length || f.loaders.some((l) => filter.loaders!.includes(l)))
      .filter((f) => !filter?.gameVersions?.length || f.gameVersions.some((v) => filter.gameVersions!.includes(v)));
  }

  async search(query: SearchQuery): Promise<Mod[]> {
    void query;
    return [];
  }

  async getVersionByHash(): Promise<ModFile | null> {
    return null;
  }
}

function toFile(project: FakeProject, build: FakeBuild): ModFile {
  const bytes = jarBytes(build.versionId);
  return {
    provider: 'fake',
    projectId: project.projectId,
    versionId: build.versionId,
    versionNumber: build.versionNumber,
    displayName: `${project.name} ${build.versionNumber}`,
    fileName: `${project.slug}-${build.versionNumber}.jar`,
    size: bytes.length,
    hashes: { sha512: hashBytes(bytes, 'sha512'), sha1: hashBytes(bytes, 'sha1') },
    loaders: [...(build.loaders ?? ['fabric'])],
    gameVersions: [...build.gameVersions],
    dependencies: [...(build.dependencies ?? [])],
    side: build.side ?? 'both',
    downloadUrl: jarUrl(build.versionId),
    datePublished: build.published,
    ...(build.channel ? { releaseChannel: build.channel } : {}),
  };
}

/** Serves `jarBytes(versionId)` for every `jarUrl`; `tamper` returns other bytes for the listed URLs. */
export function fakeTransport(tamper: readonly string[] = []): JarTransport & { readonly fetched: string[] } {
  const fetched: string[] = [];
  return {
    fetched,
    fetchBytes: async (url: string) => {
      fetched.push(url);
      const id = /^https:\/\/cdn\.test\/(.+)\.jar$/.exec(url)?.[1];
      if (!id) return { ok: false, status: 404, bytes: new Uint8Array() };
      return { ok: true, status: 200, bytes: tamper.includes(url) ? new TextEncoder().encode('tampered') : jarBytes(id) };
    },
  };
}

/** The catalog most tests share: Fabric API (old + new + newer beta), Create + Flywheel, Sodium, a client mod. */
export function standardCatalog(): FakeCatalog {
  return new FakeCatalog([
    {
      slug: 'fabric-api',
      projectId: 'P7dR8mSH',
      name: 'Fabric API',
      categories: ['library'],
      builds: [
        { versionId: 'fapi-old', versionNumber: '0.92.13+1.20.1', gameVersions: ['1.20.1'], published: '2025-01-01' },
        { versionId: 'fapi-new', versionNumber: '0.116.7+1.21.1', gameVersions: ['1.21.1'], published: '2026-01-01' },
        { versionId: 'fapi-beta', versionNumber: '0.117.0-beta+1.21.1', gameVersions: ['1.21.1'], channel: 'beta', published: '2026-02-01' },
      ],
    },
    {
      slug: 'createaddition',
      projectId: 'pCA',
      name: 'Create Crafts & Additions',
      categories: ['technology'],
      builds: [{ versionId: 'ca-1', versionNumber: '1.2.0', gameVersions: ['1.21.1'], published: '2026-01-01' }],
    },
    {
      slug: 'create',
      projectId: 'pCreate',
      name: 'Create',
      categories: ['technology'],
      builds: [
        {
          versionId: 'create-6',
          versionNumber: '6.0.0',
          gameVersions: ['1.21.1'],
          published: '2026-01-01',
          dependencies: [{ projectId: 'pFly', kind: 'required' }],
        },
      ],
    },
    {
      slug: 'flywheel',
      projectId: 'pFly',
      name: 'Flywheel',
      categories: ['library'],
      builds: [{ versionId: 'fly-1', versionNumber: '1.0.0', gameVersions: ['1.21.1'], published: '2026-01-01' }],
    },
    {
      slug: 'sodium',
      projectId: 'pSod',
      name: 'Sodium',
      categories: ['optimization'],
      builds: [
        { versionId: 'sod-1', versionNumber: '0.6.0', gameVersions: ['1.21.1'], side: 'client', published: '2025-06-01' },
        { versionId: 'sod-2', versionNumber: '0.6.13', gameVersions: ['1.21.1'], side: 'client', published: '2026-03-01' },
      ],
    },
    {
      slug: 'clientmod',
      projectId: 'pClient',
      name: 'Client Mod',
      categories: ['decoration'],
      builds: [{ versionId: 'cm-1', versionNumber: '1.0.0', gameVersions: ['1.21.1'], published: '2026-01-01' }],
    },
    {
      slug: 'heavymod',
      projectId: 'pHeavy',
      name: 'Heavy Mod',
      categories: ['technology', 'worldgen'],
      builds: [{ versionId: 'hm-1', versionNumber: '1.0.0', gameVersions: ['1.21.1'], published: '2026-01-01' }],
    },
  ]);
}
