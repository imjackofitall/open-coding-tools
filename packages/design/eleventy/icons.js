// Hand-drawn kitchen icons for diagrams. A node asks for one by name:
//
//   C@{ icon: "oct:hat", form: "rounded", label: "The chef", h: 64 }
//
// Each is the inside of a 24×24 SVG that Pele wraps with stroke="currentColor", round caps and
// joins, so the scheme colours it. Lines are a little uneven on purpose: the Sketchbook pen.
export const ICONS = {
  // People and who directs
  hat: '<path d="M7 14.6c-2.7-.2-4.1-2.5-3.4-4.7.7-2 3-2.9 4.8-2.1.5-2.3 2.4-3.8 4.6-3.7 2.2.1 3.9 1.7 4.3 3.7 1.9-.8 4.1.3 4.6 2.4.4 2.2-1.1 4.2-3.8 4.4"/><path d="M7.2 14.4l.7 5.6h8.4l.6-5.6"/><path d="M7.9 17.3c2.7.3 5.4.3 8.2-.1"/>',
  clipboard: '<rect x="5" y="4.6" width="14" height="16.4" rx="1.6"/><rect x="9" y="3" width="6" height="3.2" rx="1"/><path d="M8.4 11.2l1.6 1.5 2.6-2.7M8.4 16.2l1.6 1.5 2.6-2.7M14.6 11.4h2.1M14.6 16.4h2.1"/>',
  bell: '<path d="M5.4 17.2c-.1-4.1 2.9-7.4 6.6-7.4s6.7 3.3 6.6 7.4"/><path d="M3.6 17.6h16.8M3.4 20.4h17.2M12 9.8V7.7M10.3 7.3h3.4"/><path d="M8.2 13.6c.6-1.1 1.4-1.8 2.4-2.1"/>',
  signpost: '<path d="M12 21.2V2.8"/><path d="M5 5.4h11.2l2.6 2.6-2.6 2.6H5z"/><path d="M19 12.6H7.8l-2.6 2.6 2.6 2.6H19z"/>',
  ticket: '<path d="M6 3.4h12v15.4l-2 1.6-2-1.6-2 1.6-2-1.6-2 1.6-2-1.6z"/><path d="M9 8h6.2M9 11.1h5.6M9 14.2h3.4"/>',
  // Cooking and the kitchen
  pan: '<ellipse cx="9.4" cy="14.4" rx="6.6" ry="4.1"/><path d="M15.9 13.4l5.4-1.7"/><path d="M7.4 8.8c-.9-1 .9-2.1-.1-3.3M10.9 8.4c-.9-1 .9-2.1-.1-3.3"/>',
  stove: '<rect x="4" y="7.6" width="16" height="13" rx="1.6"/><path d="M4 11.4h16M6.4 5.4h4.2M13.4 5.4h4.2"/><rect x="7.4" y="13.8" width="9.2" height="4.4" rx=".9"/><path d="M8 9.5h.01M16 9.5h.01"/>',
  whisk: '<path d="M12 21.2v-6"/><path d="M12 15.2c-3.1-2-4.1-6.1-3-10 .6-2.1 5.4-2.1 6 0 1.1 3.9.1 8-3 10z"/><path d="M12 15.2c-1.3-2.6-1.5-6.6-.6-10.1M12 15.2c1.3-2.6 1.5-6.6.6-10.1"/>',
  cloche: '<path d="M5 17.2a7 7 0 0 1 14 .1"/><path d="M3.4 17.5h17.2M5.6 20.2h12.8M12 10.2V8.6"/><circle cx="12" cy="7.6" r="1"/><path d="M8.3 14.6c.4-1.2 1.2-2.2 2.3-2.7"/>',
  map: '<path d="M3.4 6.1l5.1-2 7 2 5.1-2v14l-5.1 2-7-2-5.1 2z"/><path d="M8.5 4.1v14M15.5 6.1v14"/>',
  // Knives and what makes them
  knife: '<path d="M3.6 18.6L15.2 7c1.4-1.4 3.7-1.6 5-.4.3.3-.1 1-.7 1.5L8.3 18.9z"/><path d="M8.3 18.9l1.9 1.9M3.6 18.6l-1.1 1.2 2.4 2.3 1.4-1.1"/>',
  // A knife block: jstack, the kitchen's shared set.
  knives: '<path d="M4.6 20.6l2.6-9.8h9.6l2.6 9.8z"/><path d="M8.6 10.8L7.2 5.6M12 10.8V4.6M15.4 10.8l1.4-5.2"/><path d="M6.4 5.9l1.6-.6M11.2 4.4h1.6M16 5.3l1.6.6"/><path d="M9.2 15.8c1.8.6 3.8.6 5.6 0"/>',
  book: '<path d="M5 4.4h11.6a2 2 0 0 1 2 2v13.2H7a2 2 0 0 1-2-2z"/><path d="M5 17.6a2 2 0 0 1 2-2h11.6"/><path d="M9 8.5h6M9 11.5h4"/>',
  bulb: '<path d="M9 17.6h6M10 20.6h4"/><path d="M9 17.6c0-2.1-3-3.5-3-7.1a6 6 0 0 1 12 0c0 3.6-3 5-3 7.1"/><path d="M10.2 8.4c.4-.9 1.1-1.5 2-1.7"/>',
  gate: '<path d="M4.2 20.4V8.2l2-2.2 2 2.2v12.2M15.8 20.4V8.2l2-2.2 2 2.2v12.2M8.2 10.4h7.6M8.2 16.2h7.6"/>',
  page: '<path d="M7 3.4h7.1l4 4.1v13.1H7z"/><path d="M14.1 3.4v4.1h4M9.5 12h6.1M9.5 15h6.1M9.5 18h3.6"/>',
  pencil: '<path d="M4 20.2l1-4.6L15.6 5a2.1 2.1 0 0 1 3 3L8 18.6z"/><path d="M13.6 7l3.1 3"/>',
  // Tasting
  spoon: '<ellipse cx="7.8" cy="8" rx="3.6" ry="4.7" transform="rotate(-42 7.8 8)"/><path d="M10.4 10.8l9.2 9.6"/><path d="M14.4 4.6l1.7 1.7 3.4-3.5"/>',
  screen: '<rect x="3.4" y="4.4" width="17.2" height="12.2" rx="1.6"/><path d="M9 20.6h6M12 16.6v4"/><path d="M6.5 13.2l3-3.6 2.6 2.1 3.4-4 2.1 2.1"/>',
  eye: '<path d="M2.4 12.1S5.9 6 12 6s9.6 6.1 9.6 6.1S18.1 18 12 18s-9.6-5.9-9.6-5.9z"/><circle cx="12" cy="12" r="2.7"/>',
  // Where and when
  laptop: '<rect x="5" y="5.4" width="14" height="9.6" rx="1.2"/><path d="M3 18.6h18L19.4 15H4.6z"/>',
  servers: '<rect x="4.4" y="3.8" width="15.2" height="5" rx="1.2"/><rect x="4.4" y="9.8" width="15.2" height="5" rx="1.2"/><rect x="4.4" y="15.8" width="15.2" height="4.8" rx="1.2"/><path d="M7.5 6.3h.01M7.5 12.3h.01M7.5 18.2h.01"/>',
  cloud: '<path d="M7 18.6a4 4 0 0 1-.6-8 5.6 5.6 0 0 1 10.6-1.2 4.2 4.2 0 0 1 .4 9.2z"/>',
  stopwatch: '<circle cx="12" cy="13.6" r="7"/><path d="M12 13.6V10M10 3.4h4M12 3.4v3.2M18.1 7.1l1.5-1.5"/>',
  hourglass: '<path d="M7 3.4h10M7 20.6h10M8 3.4c0 5 8 5 8 8.6s-8 3.6-8 8.6M16 3.4c0 5-8 5-8 8.6s8 3.6 8 8.6"/>',
  moon: '<path d="M19.6 14.6A8 8 0 0 1 9.4 4.4a8 8 0 1 0 10.2 10.2z"/><path d="M17 3.8l.5 1.6 1.6.5-1.6.5L17 8l-.5-1.6-1.6-.5 1.6-.5z"/>',
  loop: '<path d="M19.6 12a7.6 7.6 0 0 1-13.1 5.2M4.4 12a7.6 7.6 0 0 1 13.1-5.2"/><path d="M17.6 3v4.2h-4.2M6.4 21v-4.2h4.2"/>',
  merge: '<circle cx="6.4" cy="5.4" r="2"/><circle cx="6.4" cy="18.6" r="2"/><circle cx="17.6" cy="12" r="2"/><path d="M6.4 7.4v9.2M6.4 9.6c0 2.6 3 2.4 9.2 2.4"/>',
  tag: '<path d="M3.4 12.6V4.4h8.2l9 9-8.2 8.2z"/><circle cx="8" cy="9" r="1.4"/>',
};

/** Pele's icon resolver: only names from this set, never markup built from a diagram. */
export const icon = (name) => (name.startsWith("oct:") ? ICONS[name.slice(4)] ?? null : null);
