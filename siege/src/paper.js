// The published numbers the closing card quotes, each with where it stands.
//
// Source: P. Severo, S. E. Quincozes, A. Dias, "Jev-IDS: A System One Model
// for Network Intrusion Detection in Label-Scarce and Zero-Day Scenarios",
// arXiv:2610.01079v1.
//
// Only Tables 2 to 4 are quoted. The paper's highlights, abstract and
// conclusion do not agree with its own tables, so nothing is taken from them.
// Every number below was read off the table row named in `where`:
//
//   Table 2 (caption: "the 2,000-Flow NSL-KDD evaluation set"), k = 1
//     Jev               F1 0.856 ± 0.025   precision 0.953   recall 0.778
//     Gemini 3.6 Flash  F1 0.880 ± 0.020   precision 0.942   recall 0.826
//   Table 4, k = 1
//     cost    US$74 against US$1,651 per one million Flow decisions
//     latency 315 ms against 2.42 s
//
// This is the paper's test, on network flows. The siege plays our own
// hand-written web requests; the page shows the two side by side and never
// mixes their numbers.
//
//   PAPER = { source, dataset: {name, flows, text, where}, detectors: {jev, gemini},
//             k, rows: Row[], notes: string[] }
//   Row   = { id, label, unit, where, better: "higher"|"lower", ahead: "jev"|"gemini",
//             jev: {value, text}, gemini: {value, text} }
//     value  the number, latency in seconds and cost in US dollars
//     text   the number as the table prints it
//     ahead  which of the two the table favours on this row, worked out here
//            from the two values and `better`

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

const row = (id, label, unit, where, better, jev, gemini) => {
  const jevAhead = better === "higher" ? jev.value > gemini.value : jev.value < gemini.value;
  return { id, label, unit, where, better, ahead: jevAhead ? "jev" : "gemini", jev, gemini };
};

export const PAPER = deepFreeze({
  source: "Jev-IDS, arXiv:2610.01079v1, Tables 2-4",
  dataset: { name: "NSL-KDD", flows: 2000, text: "NSL-KDD, 2,000 flows", where: "Table 2, caption" },
  detectors: { jev: "Jev", gemini: "Gemini 3.6 Flash" },
  // k = 1: each detector was given one labelled example per category.
  k: 1,
  rows: [
    row("f1", "F1", "", "Table 2, k = 1", "higher", { value: 0.856, text: "0.856" }, { value: 0.88, text: "0.880" }),
    row(
      "precision",
      "Precision",
      "",
      "Table 2, k = 1",
      "higher",
      { value: 0.953, text: "0.953" },
      { value: 0.942, text: "0.942" },
    ),
    row("recall", "Recall", "", "Table 2, k = 1", "higher", { value: 0.778, text: "0.778" }, { value: 0.826, text: "0.826" }),
    row(
      "latency",
      "Latency per request",
      "s",
      "Table 4, k = 1",
      "lower",
      { value: 0.315, text: "315 ms" },
      { value: 2.42, text: "2.42 s" },
    ),
    row(
      "cost",
      "Cost per million decisions",
      "USD",
      "Table 4, k = 1",
      "lower",
      { value: 74, text: "$74" },
      { value: 1651, text: "$1,651" },
    ),
  ],
  notes: [
    "In the paper Jev is not the more accurate of the two: Gemini 3.6 Flash has the higher F1 (0.880 against 0.856). The difference is speed and price.",
    "k = 1 means each detector was given one labelled example per category. Latency is the mean time of a successful request; cost is an estimated list price.",
    "The paper tested network flows from NSL-KDD. The siege plays our own hand-written web requests. These are two different tests.",
  ],
});
