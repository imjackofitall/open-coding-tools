// The operator's words for one PR under pstack's autopilot-full playbook. One view for every
// scene, so a state keeps its name from one chart to the next. No title: the page's heading and
// each chart's caption say which part of the story it is.

export const state = (v) => {
  if (v.stage === "building") return "Owner building";
  // Code ready and the swarm at work read the same to the operator: the head is being verified.
  if (v.stage === "codeReady" || v.stage === "verifying") {
    if (v.verdict === "fail" || v.ci === "red") return "Swarm or CI found a problem";
    if (v.verdict === "pass" && v.ci === "green") return "Verified and green";
    if (v.verdict === "pass") return "Swarm passed, CI running";
    return "Being verified";
  }
  if (v.stage === "mergeReady") return v.operatorGate ? "Merge-ready, the operator's PR" : "Merge-ready";
  return "Merged";
};

export const group = (v) =>
  v.stage === "building" ? "owner" : v.stage === "merged" || v.stage === "mergeReady" ? "land"
    : v.verdict === "fail" || v.ci === "red" ? "recovery" : "verify";
// Hues as in docs/colours.json.
export const colors = { owner: "tan", verify: "teal", recovery: "orange", land: "blue" };

const steps = {
  CodeReady: "the owner reports the code-ready head",
  SwarmStarts: "the swarm starts",
  // Hidden: the swarm passing after CI is already green. It ends where "the swarm passes", then
  // "CI goes green" ends, and its arrow made the chart too wide to read.
  SwarmPasses: (from) => (from.ci === "green" ? null : "the swarm passes"),
  SwarmFails: "the swarm finds a bug",
  CiGreen: "CI goes green",
  CiRed: "CI goes red",
  FixRound: "a fix round, new head",
  MergeReady: "verified and green: merge-ready",
  Rebase: "trunk moved: rebase, CI again",
  Merge: "the owner merges",
  Stays: null,
  AwaitsLanding: null,
};
export const step = (action, from, to) => {
  const s = steps[action];
  return typeof s === "function" ? s(from, to) : action in steps ? s : action;
};
