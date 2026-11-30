export const VIRUS_MARKER: string;
export function startFakeClamd(port?: number, host?: string): Promise<{ port: number; close: () => void }>;
