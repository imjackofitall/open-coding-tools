type Capture = { startup: { listeningMs: number }; collectionMs: number };
type Destination = { capture?: string; out?: string; timings?: boolean };
export function writeReport(executable: string, input: Capture, destination?: Destination): number;
