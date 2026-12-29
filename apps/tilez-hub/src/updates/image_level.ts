// The image's level (docs/specs/hub-updates.md HU-4): what a hub release needs of the image, its Node
// and its launcher. Built in from apps/tilez-hub/image-level.json (rolldown.config.mjs); a release
// written by scripts/hub-manifest.mjs carries the same file's number.

declare const __CASA_IMAGE_LEVEL__: number | undefined;

/** The level this build was made with; the launcher's is the image's, and it tells the server (CASA_IMAGE_LEVEL). */
export const BUILT_IMAGE_LEVEL: number = typeof __CASA_IMAGE_LEVEL__ === 'number' ? __CASA_IMAGE_LEVEL__ : 1;
