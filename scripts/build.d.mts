export function makeBuildId(date: Date): string;
export function buildServer(opts: { outfile: string; buildId: string }): Promise<void>;
export function buildWeb(o: { outDir: string }): Promise<void>;
