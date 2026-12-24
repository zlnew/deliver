export interface Described {
  sha256: string;
  size: number;
}
export interface Row extends Described {
  path: string;
  cache: string;
  br: Described;
  gzip: Described;
}
export function readBuild(name: string): {
  names: string[];
  manifest: { csp: string; files: Row[] };
  text(path: string): string;
  describe(path: string): Described | null;
  same(path: string): boolean;
};
