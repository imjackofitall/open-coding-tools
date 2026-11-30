// The chef's words for each state and step of a plate's life. No title: the caption says it.

export const state = (v) => {
  if (v.phase === "ordered") return "Ordered";
  if (v.phase === "cooking") return v.cook === "stuck" ? "Cook gone quiet" : "Cook at the station";
  if (v.phase === "tasting") return v.passed ? "Every lane passed" : "Lanes tasting the plate";
  if (v.phase === "integrated") return "Integrated, waiting on the chef";
  return "Served";
};

export const group = (v) =>
  v.phase === "cooking" && v.cook === "stuck" ? "recovery"
    : v.phase === "ordered" || v.phase === "cooking" ? "kitchen" : v.phase === "tasting" ? "tasting" : "chef";

// Hues as in docs/colours.json.
export const colors = { kitchen: "tan", recovery: "orange", tasting: "teal", chef: "blue" };

const steps = {
  Brief: "the executive chef briefs a cook",
  Stall: "the cook goes quiet",
  Replace: "a fresh cook takes the same brief",
  Serve: "the cook plates it",
  LanesPass: "every lane passes",
  LaneFinds: "a lane finds an issue",
  Integrate: "the executive chef integrates",
  ChefGo: "the chef says go",
  Served: null,
};
export const step = (action) => steps[action] ?? action;
