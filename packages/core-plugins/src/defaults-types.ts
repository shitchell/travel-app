/** One `defaults/<dir>/*.json` file, as `scripts/gen-manifest.mjs` embeds it. */
export interface DefaultFile {
  /** The directory under `defaults/`: a collection name, or `settings` for fragments. */
  dir: string;
  /** The file name without `.json`. */
  name: string;
  doc: Record<string, unknown>;
}
