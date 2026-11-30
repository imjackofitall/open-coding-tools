// The chef's words for a station shared by a first cook and its replacement. One view for every
// scene, so a state keeps its name from one chart to the next. No title: the page's heading and
// each chart's caption say which part of the story it is.

export const state = (v) => {
  if (v.holder === "none" && v.a === "waiting") return "Station free";
  if (v.holder === "A" && v.a === "working") return "Cook A cooking";
  if (v.holder === "A" && v.a === "quiet") return "Cook A quiet, lease held";
  if (v.holder === "none" && v.a === "quiet") return v.b === "done" ? "Plate done, A still quiet" : "Lease reclaimed, A quiet";
  if (v.holder === "B" && v.a === "quiet") return "Cook B cooking, A quiet";
  if (v.holder === "B" && v.a === "stopped") return "Cook B cooking, A stopped";
  if (v.holder === "none" && v.a === "stopped") return v.b === "done" ? "Plate done, A stopped" : "A stopped, station free";
  if (v.holder === "none" && (v.a === "done" || v.b === "done")) return "Plate done, station free";
  if (v.a === "working" && v.holder !== "A") return v.holder === "B" ? "Cooks A and B both editing" : "Cook A editing a station it lost";
  if (v.holder === "none" && v.b === "waiting") return "Station free";
  return `${v.holder} ${v.a} ${v.b}`;
};

export const group = (v) => (v.a === "quiet" || v.a === "stopped" ? "recovery" : "normal");
// Hues as in docs/colours.json: the cooks' work is tan, recovery orange.
export const colors = { normal: "tan", recovery: "orange" };

const steps = {
  AClaims: "cook A takes the station",
  AGoesQuiet: "cook A goes quiet",
  Reclaim: "the executive chef reclaims the lease",
  BClaims: "cook B takes it with the same brief",
  AWakes: (from, to) =>
    from.holder === "A"
      ? "cook A wakes, lease still held"
      : to.a === "working"
        ? "cook A wakes and edits without checking"
        : "cook A wakes, sees the lease gone, stops",
  AFinishes: "cook A plates it",
  BFinishes: "cook B plates it",
  Finished: null,
  Waits: null,
};
export const step = (action, from, to) => {
  const s = steps[action];
  return typeof s === "function" ? s(from, to) : s ?? action;
};
