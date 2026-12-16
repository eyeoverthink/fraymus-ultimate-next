// What Fraymus Ultimate did for single apps in code, as manifest fields. DockerService ran
// hard-coded "pre-install actions" for some apps and injected env for others
// (admin/app/services/docker_service.ts @0cd5dbf). The seeder rows don't carry these, so the
// import adds them here, and the round-trip check still compares only what the rows hold.

import type { AppManifest } from '../../contracts/src/types.ts';

const KIWIX_ZIM = 'wikipedia_en_100_mini_2026-01.zim';
/** sha256 of install/wikipedia_en_100_mini_2026-01.zim in fraymus-ultimate @0cd5dbf. */
const KIWIX_ZIM_SHA256 = '2811724b72fd34a0728c28b7456d3d6866579019fbbe7ffe28528f3450c252db';

export const ADDITIONS: Record<string, Partial<AppManifest>> = {
  // _runPreinstallActions__KiwixServe: download the mini Wikipedia (now checked against its
  // sha256) and build the library file kiwix-serve --library needs. Runs as root because the
  // storage folder is made by Docker as root; kiwix-serve itself runs as its image's own user.
  nomad_kiwix_server: {
    prepare: {
      command: [
        'sh',
        '-c',
        [
          'set -eu; cd /data',
          `Z=${KIWIX_ZIM}`,
          'U=https://github.com/eyeoverthink/fraymus-ultimate/raw/refs/heads/main/install/$Z',
          `S=${KIWIX_ZIM_SHA256}`,
          'if [ -s kiwix-library.xml ]; then exit 0; fi',
          'if [ ! -f "$Z" ]; then wget -q -O "$Z.part" "$U"; echo "$S  $Z.part" | sha256sum -c -; mv "$Z.part" "$Z"; fi',
          'kiwix-manage kiwix-library.xml add "$Z"',
          'chmod 644 kiwix-library.xml "$Z"',
        ].join('; '),
      ],
      user: 'root',
    },
  },
  // _runPreinstallActions__Jellyfin: the four media folders.
  nomad_jellyfin: {
    prepare: { command: ['sh', '-c', "mkdir -p '/media/Movies' '/media/TV Shows' '/media/Music' '/media/Photos'"], user: null },
  },
  // The GPU branch of DockerService's install (step 13): NVIDIA's reservation, or ROCm's own Ollama
  // build with /dev/kfd and /dev/dri on AMD, or the CPU; plus the Ollama env it set (OLLAMA_NO_CLOUD,
  // flash attention, KV cache, context floor, and HSA_OVERRIDE_GFX_VERSION / OLLAMA_IGPU_ENABLE on
  // AMD). The installer fills these in from the machine profile; the original read them from its
  // KV store, install-time marker files and constants.
  nomad_ollama: {
    gpu: 'any',
    gpuImages: { amd: 'ollama/ollama:0.33.3-rocm' },
    tuning: 'ollama',
  },
  // _resolveHomeboxPepper: a random pepper made once and kept (Homebox crash-loops without one).
  nomad_homebox: {
    secrets: [{ name: 'HBOX_AUTH_API_KEY_PEPPER', generate: true, optional: false, description: 'Homebox API key pepper, made once and kept.' }],
    env: [{ name: 'HBOX_AUTH_API_KEY_PEPPER', value: '${secret:HBOX_AUTH_API_KEY_PEPPER}' }],
  },
};

/** Pre-install actions not carried over yet, and why. */
export const NOT_YET = {
  nomad_calibreweb: 'Seeding an empty Calibre library needs the metadata.db file the admin image bundles; it will come with content sources.',
  nomad_vaultwarden: 'Its self-signed HTTPS certificate is made with openssl, which the Vaultwarden image does not have.',
  nomad_meshcore_web: 'Same as Vaultwarden: a self-signed certificate and an nginx file made outside the image.',
};

/** The manifest with its additions: new fields go in before dockerExtra; env is appended to. */
export function withAdditions(m: AppManifest): AppManifest {
  const add = ADDITIONS[m.id];
  if (!add) return m;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) {
    if (k === 'dockerExtra') for (const [ak, av] of Object.entries(add)) if (ak !== 'env') out[ak] = av;
    out[k] = k === 'env' && add.env ? [...m.env, ...add.env] : v;
  }
  return out as unknown as AppManifest;
}
