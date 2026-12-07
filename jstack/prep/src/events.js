// The run as a stream of events, so a face (plain lines, or the show) can draw it. See jstack/prep/SEAMS.md.

export class Events {
  #fns = new Set();
  #t0 = Date.now();

  constructor({ yes = false } = {}) {
    this.yes = yes;
  }

  on(fn) {
    this.#fns.add(fn);
    return () => this.#fns.delete(fn);
  }

  emit(ev) {
    const out = { ...ev, at: Date.now() - this.#t0 };
    for (const fn of this.#fns) fn(out);
    return out;
  }

  /** Ask a question. With --yes the default is taken and nothing waits. */
  ask(q) {
    if (this.yes) {
      this.emit({ type: "answer", id: q.id, n: q.n, value: q.default, auto: true });
      return Promise.resolve(q.default);
    }
    return new Promise((resolve) => {
      let answered = false;
      const reply = (value) => {
        if (answered) return;
        answered = true;
        this.emit({ type: "answer", id: q.id, n: q.n, value, auto: false });
        resolve(value);
      };
      this.emit({ ...q, type: "ask", reply });
    });
  }
}
