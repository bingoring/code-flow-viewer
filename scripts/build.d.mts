export function makeBuildId(date: Date): string;
export function buildServer(opts: { outfile: string; buildId: string }): Promise<void>;
