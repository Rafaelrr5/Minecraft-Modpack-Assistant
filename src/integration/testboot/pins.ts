/**
 * Pinned downloads for the test-boot runner (spec 0029 FR-11, ADR 0011): the HeadlessMC native
 * runner per platform and the mc-runtime-test helper mod per Minecraft version. Each pin records
 * where the file comes from, the SHA-256 we require before it is ever run, and when it was measured.
 *
 * Enabling a new platform or Minecraft version is a data change here — after a live boot proves it.
 */

export const HEADLESSMC_VERSION = '3.0.0-RC9';
const HMC_RELEASE = `https://github.com/headlesshq/headlessmc/releases/download/${HEADLESSMC_VERSION}`;
const HMC_SOURCE = `https://api.github.com/repos/headlesshq/headlessmc/releases/tags/${HEADLESSMC_VERSION} (asset "digest")`;

export interface RunnerPin {
  /** `process.platform` / `process.arch` this build runs on. */
  readonly platform: string;
  readonly arch: string;
  readonly asset: string;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
  /** Only proven platforms are offered (FR-12); the rest stay as data until a live boot proves them. */
  readonly proven: boolean;
  /** Where the checksum was read and when (P5). */
  readonly source: string;
  readonly measuredAt: string;
}

function runner(platform: string, arch: string, asset: string, sha256: string, size: number, proven: boolean): RunnerPin {
  return { platform, arch, asset, url: `${HMC_RELEASE}/${asset}`, sha256, size, proven, source: HMC_SOURCE, measuredAt: '2026-12-04' };
}

export const RUNNER_PINS: readonly RunnerPin[] = [
  // Proven: spike 2026-12-04 and spec 0029 live runs (Windows 11, JDK 21, Fabric 1.21.1).
  runner('win32', 'x64', 'headlessmc-launcher-windows-x64.exe', '2fd8cbc407c70fc32c4737affbda7578806d83a82e27b1e35da5792aabc3dbb7', 100589568, true),
  runner('linux', 'x64', 'headlessmc-launcher-linux-x64', '1f262b3e2f35569e437635bb958ab766da70e4619530b46f23cbc69dea85c318', 98699592, false),
  runner('linux', 'arm64', 'headlessmc-launcher-linux-arm64', '7e83c6555a072820592f312476a45a35369391df0e63092fc6b5a41f8d06fecf', 100075712, false),
  runner('darwin', 'arm64', 'headlessmc-launcher-macos-arm64', '419cc239a4313b7f8751206f1046e266f61e6b1bfb8bd195e972e710dd5ff377', 100797400, false),
  runner('darwin', 'x64', 'headlessmc-launcher-macos-x64', '43303c41536997d0d718c81028b2c2220bc39a15e2d3de27e12d6d9c3eb3b323', 98656616, false),
];

export interface HelperPin {
  readonly minecraftVersion: string;
  readonly loaderFamily: 'fabric';
  /** The moving release tag the file was fetched from — which is why it is pinned by checksum. */
  readonly tag: string;
  readonly asset: string;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
  readonly source: string;
  readonly measuredAt: string;
}

function helper(mc: string, sha256: string, size: number): HelperPin {
  const tag = `${mc}-latest`;
  const asset = `mc-runtime-test-${mc}-fabric-latest.jar`;
  return {
    minecraftVersion: mc,
    loaderFamily: 'fabric',
    tag,
    asset,
    url: `https://github.com/headlesshq/mc-runtime-test-mod/releases/download/${tag}/${asset}`,
    sha256,
    size,
    // Downloaded and hashed locally on 2026-12-04; matches the GitHub release asset "digest"
    // (release published 2026-10-12). Only 1.21.1 is proven by a live boot.
    source: `https://api.github.com/repos/headlesshq/mc-runtime-test-mod/releases/tags/${tag} + local sha256`,
    measuredAt: '2026-12-04',
  };
}

export const HELPER_PINS: readonly HelperPin[] = [
  helper('1.20.1', '392c15b6d19c1c0c76121faedad7affd4914cc650a2e7a27d259d07f8e5e34c4', 327757),
  helper('1.20.4', '531f43fab11af82043917930258d8988e4ed34ea095a2671d48a4bf4c716510e', 327757),
  helper('1.20.6', '0c77137ec33b0b7a7f28d67863d1a1e9259bf6ac337e3c2ec25fcee053fe8614', 328167),
  helper('1.21', '4e22ff6f72bafaed0bc5ed9caa02f27d50a5693e719b4d1b95b145111e06c9d8', 329086),
  helper('1.21.1', '9d3aad06d3f5ab16282337ab00840aa9f5cc04a586dc3924d8bda7ce26a62ac1', 329089),
  helper('1.21.4', '20b43eedae4b481f7b506ef83958f0707084ad4b2bce033a98a68f973f3a5640', 329089),
];

/** The runner build for this platform, proven or not; `undefined` when none is published. */
export function runnerPinFor(platform: string, arch: string, pins: readonly RunnerPin[] = RUNNER_PINS): RunnerPin | undefined {
  return pins.find((p) => p.platform === platform && p.arch === arch);
}

export function helperPinFor(
  minecraftVersion: string,
  loaderFamily: string,
  pins: readonly HelperPin[] = HELPER_PINS,
): HelperPin | undefined {
  return pins.find((p) => p.minecraftVersion === minecraftVersion && p.loaderFamily === loaderFamily);
}
