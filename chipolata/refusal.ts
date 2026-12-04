export type Excerpt = {
  path: string;
  tag: number;
  total: number;
  lines: { line: number; anchor: string; text: string }[];
};

export class OperationFailure extends Error {
  readonly code: string;
  readonly next: string;

  constructor(code: string, reason: string, next: string) {
    super(reason);
    this.code = code;
    this.next = next;
  }
}

export class Refusal extends Error {
  readonly code: string;
  readonly next: string;
  readonly evidence?: Excerpt;

  constructor(code: string, reason: string, next: string, evidence?: Excerpt) {
    super(reason);
    this.code = code;
    this.next = next;
    this.evidence = evidence;
    this.name = "Refusal";
  }

  toJSON() {
    return { kind: "refusal" as const, code: this.code, reason: this.message, next: this.next, evidence: this.evidence };
  }

  static from(error: unknown, code: string, next: string): Refusal {
    return error instanceof Refusal ? error : new Refusal(code, error instanceof Error ? error.message : String(error), next);
  }
}
