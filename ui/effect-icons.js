/* Original Classpage pictograms. Artwork uses a 32-unit drawing grid; paired
   entrances/exits share a motif and have different directional corner marks. */
const MotionArt = (() => {
  const ns = "http://www.w3.org/2000/svg";
  const shape = (d, fill = "none", stroke = "currentColor") => {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", fill);
    path.setAttribute("stroke", stroke);
    return path;
  };

  // Each drawing has a solid silhouette and a line describing its motion.
  const marks = {
    Appear: ["M10 9h12v13H10z", "M7 5 5 3m12 3V2m7 6 3-3"],
    Fly: ["m9 14 17-8-6 17-3-7z", "m4 19 5-2m-3 6 6-3"],
    Crawl: ["M19 9h8v11h-8z", "M3 14h2m3 0h3m3 0h4m-4-3 3 3-3 3"],
    EaseIn: ["M21 7h6v14h-6z", "M3 20c7 0 7-8 14-8m-3-3 3 3-3 3"],
    Blinds: ["M6 7h20l-2 4H6zm0 6h20l-2 4H6zm0 6h20l-2 4H6z", ""],
    Fade: ["M5 7h8v15H5zm10 0h4v15h-4zm7 0h2v15h-2z", "M27 9v11"],
    Peek: ["M10 10h14v10H10z", "M5 6v17h23M7 15h7m-3-3 3 3-3 3"],
    Wipe: ["M5 7h11v15H5zm14 0h2v15h-2z", "M21 14h7m-3-3 3 3-3 3"],
    Zoom: ["M15 10h9v9h-9z", "M5 21h6v-6H5zm7-8 10-9m-6 0h6v5"],
    RiseUp: ["M8 16h15v6H8z", "M16 16V4l-5 5m5-5 5 5"],
    ChangeFontColor: ["M4 22h24v3H4z", "M9 19 16 4l7 15m-11-5h8"],
    GrowShrink: ["M6 15h8v8H6z", "M15 13 26 3m-9 0h9v8M4 11V6h7"],
    Spin: ["m13 10 7 2-2 7-7-2z", "M5 14C5 1 27 1 27 15m-4-3 4 4 2-5"],
    Transparency: ["M5 5h13v5h-7v8H5z", "M12 11h14v13H12z M13 17l5-5m-5 11 11-11m-4 11 5-5"],
    BoldReveal: [
      "M8 5h8c8 0 8 6 4 8 5 2 3 9-4 9H8z M12 8v4h4q4-2 0-4z M12 15v4h4q5-2 0-4z",
      "M4 6v16",
    ],
    Teeter: ["m4 12 23-4 1 3-23 4z M16 16l5 7H11z", ""],
    MediaPlay: ["m9 5 16 10-16 10z", ""],
    MediaPause: ["M8 6h5v17H8zm10 0h5v17h-5z", ""],
    MediaStop: ["M7 6h17v17H7z", ""],
    MediaPlayFromBookmark: ["m5 6 12 8-12 8z M19 5h7v16l-4-3-3 3z", ""],
    Action: ["", "m11 6-7 9 7 8m10-17 7 9-7 8m-3-20-5 23"],
    Custom: ["", "M4 21C11 2 17 27 23 8m-2 0 5-3-1 6"],
  };

  // Fit the actual catalog trajectory. Sampling also handles relative Bézier commands.
  function trajectory(d) {
    const original = shape(d.replace(/\s+E\s*$/i, ""));
    const length = original.getTotalLength();
    const pts = Array.from({ length: 65 }, (_, i) =>
      original.getPointAtLength((length * i) / 64),
    );
    const xs = pts.map((p) => p.x),
      ys = pts.map((p) => p.y);
    const x = Math.min(...xs),
      y = Math.min(...ys);
    const w = Math.max(...xs) - x,
      h = Math.max(...ys) - y;
    const scale = 23 / Math.max(w, h, 0.001);
    const mapped = pts.map((p) => [
      16 + (p.x - x - w / 2) * scale,
      15 + (p.y - y - h / 2) * scale,
    ]);
    const line = mapped
      .map(([a, b], i) => (i ? "L" : "M") + a.toFixed(2) + " " + b.toFixed(2))
      .join(" ");
    const start = mapped[0],
      end = mapped.at(-1);
    const svgPath = shape(line);
    const dot = (pos, solid) => {
      const el = document.createElementNS(ns, "circle");
      el.setAttribute("cx", pos[0]);
      el.setAttribute("cy", pos[1]);
      el.setAttribute("r", solid ? "1.5" : "2");
      el.setAttribute("fill", solid ? "currentColor" : "white");
      return el;
    };
    return [svgPath, dot(end, false), dot(start, true)];
  }
  function arrow(angle) {
    const mark = shape("M18 26h9m-3-3 3 3-3 3");
    mark.setAttribute("transform", "rotate(" + angle + " 23 26)");
    return mark;
  }
  const angles = {1:-90, 2:0, 3:90, 4:180, 6:-135, 7:-45, 8:45, 9:135};
  const cache = new Map();
  function icon(key, direction) {
    const angle = angles[direction];
    const cacheKey = key + (angle == null ? "" : ":" + angle);
    if (!cache.has(cacheKey)) {
      const meta = StudioMotion.describe(key);
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 32 32");
      svg.setAttribute("class", "motion-mark");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("data-family", meta.group);
      if (meta.path) svg.append(...trajectory(meta.path));
      else {
        // Imported decorative effects retain their names, timing and family marker.
        const [solid, line] = marks[meta.name] || ["M7 7h15v12H7z","M11 22h14V11"];
        if (solid) {
          const plate = shape(solid, "currentColor", "none");
          plate.setAttribute("fill-rule", "evenodd");
          svg.append(plate);
        }
        if (line) svg.append(shape(line));
        if (meta.group === "in") svg.append(shape("m4 26 3 3 5-5"));
        if (meta.group === "out") svg.append(shape("m5 29 6-6m-5 0h5v5"));
        if (angle != null && ["Fly", "Crawl", "Peek", "Wipe"].includes(meta.name)) {
          const reversed = meta.name === "Wipe" ? meta.group === "out" : meta.group === "in";
          svg.append(arrow(angle + (reversed ? 180 : 0)));
        }
      }
      cache.set(cacheKey, svg);
    }
    return cache.get(cacheKey).cloneNode(true);
  }

  // Original page silhouettes. Orientation and variant marks are drawn separately.
  const pageMarks = [
    [/^None$/, "basic", "M6 6h20v14H6z M11 10h10v6H11z", "M6 23 26 3"],
    [/^MorphByObject/, "basic", "M3 6h8v8H3z M20 12h9v9h-9z", "M12 10q5 0 6 6m-4-2 4 3 1-4"],
    [/^MorphByWord/, "basic", "M3 7h10v3H3z M16 7h5v3h-5z M12 18h10v3H12z M24 18h5v3h-5z", "m5 13 4 4m-3 0h3v-3"],
    [/^MorphByChar/, "basic", "M3 7h3v6H3z M9 7h3v6H9z M15 7h3v6h-3z M18 17h3v6h-3z M25 17h3v6h-3z", "m5 16 5 4m-4 0h4v-4"],
    [/^Dissolve/, "mask", "M3 6h9v14H3z M14 6h4v4h-4z M14 12h3v3h-3z M14 18h4v3h-4z M21 10h3v3h-3z M24 17h2v2h-2z", ""],
    [/^Fade/, "basic", "M4 7h9v13H4z M15 7h4v13h-4z M21 7h2v13h-2z", "M26 8v2m0 3v2m0 3v1"],
    [/^CutThroughBlack/, "basic", "M11 5h10v16H11z", "M8 8H3v12h5m16-12h5v12h-5"],
    [/^Cut/, "basic", "M3 7h10v13H3z", "M18 7h11v13H18z M15 4v19"],
    [/^Appear/, "basic", "M7 8h16v12H7z", "M10 5 8 3m8 1V1m7 5 3-2"],
    [/^Random$/, "basic", "", "M3 8h5c6 0 8 12 15 12h5m-4-4 4 4-4 3 M3 20h5l3-2m8-9 4-2h5m-4-3 4 3-4 4"],
    [/^(Zoom|FlyThrough|Warp)/, "basic", "M5 13h9v8H5z", "M10 5h17v14h-9m-3-6 8-6m-5 0h5v5"],
    [/^Window/, "mask", "M3 6h8v15H3z M21 6h8v15h-8z", "M13 5h6m-6 17h6 M7 11v4m18-4v4"],
    [/^(Doors|Split|Curtains|Drape)/, "mask", "M4 5l8 3v11l-8 3z M28 5l-8 3v11l8 3z", "M16 5v3m0 4v3m0 4v3"],
    [/^(Blinds|RandomBars|Comb)/, "mask", "M4 5h24l-3 4H4z M4 12h24l-3 4H4z M4 19h24l-3 4H4z", ""],
    [/^(Checkerboard|Glitter|Honeycomb)/, "mask", "M5 5h6v6H5z M17 5h6v6h-6z M11 11h6v6h-6z M23 11h5v6h-5z M5 17h6v6H5z M17 17h6v6h-6z", ""],
    [/^Ripple/, "mask", "", "M5 17c4 5 18 5 22 0 M8 13c3 4 13 4 16 0 M12 10q4 4 8 0 M15 6h2"],
    [/^(Circle|Wheel|Wedge)/, "mask", "M16 4v10l8-6a10 10 0 0 0-8-4z", "M26 14a10 10 0 1 1-13-9"],
    [/^Diamond/, "mask", "m16 5 10 9-10 9-10-9z m0 5-5 4 5 4 5-4z", ""],
    [/^Plus/, "mask", "M13 4h6v6h7v6h-7v7h-6v-7H6v-6h7z", ""],
    [/^Box(In|Out)$/, "mask", "M4 5h24v17H4z M9 9v9h14V9z", ""],
    [/^(Wipe|Reveal|Strips|Shred)/, "mask", "M4 6h15l-9 15H4z M19 13l4-7h3l-9 15h-3z", "M4 23h23"],
    [/^(Flash|Newsflash)/, "mask", "m17 3-10 12h7l-2 9 13-15h-9z", ""],
    [/^(Cube|Box|Flip|Rotate|Swivel|FallOver)/, "space", "m16 4 11 5-11 5-11-5z", "m5 9 1 10 10 5 10-5 1-10m-11 5v10"],
    [/^(Airplane|Origami)/, "space", "m3 14 25-9-9 18-4-7z", "m15 15 9-7"],
    [/^(PeelOff|PageCurl)/, "space", "M5 5h22v7h-8v9H5z", "m19 21 8-9"],
    [/^(Fracture|Crush)/, "space", "M4 6h10l-4 6 2 8H4z M17 6h10v7l-8-2z M15 15l10 2-2 6-8-3z", ""],
    [/^(Orbit|Ferris|Vortex|Spiral)/, "space", "", "M16 13c-1-5 8-5 8 1 0 9-17 10-18 0C5 5 20 2 27 8m0-4v5l-5-1"],
    [/^(Gallery|Conveyor|Switch|Prestige)/, "space", "M11 6h12v12H11z", "M3 11l5-1v10l-5 1z M26 9l4 2v9l-4-1z"],
    [/^Push/, "move", "M16 6h12v14H16z", "M3 6h10v14H3z M7 23h14"],
    [/^(Cover|Uncover|Peek)/, "move", "M12 5h16v13H12z", "M9 10H4v12h17v-2"],
    [/^(Fly|Crawl)/, "move", "M16 6h12v14H16z", "M3 10h9 M7 14h5 M4 18h8"],
    [/^Pan/, "move", "", "M4 6h24v15H4z M6 18l6-7 5 6 3-3 6 5"],
    [/^Stretch/, "move", "M12 8h8v11h-8z", "M4 6v15m24-15v15 M6 13h4m12 0h4"],
    [/^Wind/, "move", "", "M3 8h15q6 0 5-4 M5 13h21q3 0 2 3 M3 18h12q5 0 4 4"],
  ];
  const aliases = {none:"None", fade:"Fade", push:"Push", zoom:"Zoom"};
  function pageName(key) { return aliases[key] || key.replace(/^page-/, ""); }
  function pageMark(name) {
    return pageMarks.find(([pattern]) => pattern.test(name)) || [null, "basic", "", "M4 6h22v15H4z"];
  }
  const pageCache = new Map();
  function pageIcon(key) {
    if (!pageCache.has(key)) {
      const name = pageName(key);
      const [, , solid, line] = pageMark(name);
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 32 32");
      svg.setAttribute("class", "motion-mark");
      svg.setAttribute("data-family", "transition");
      svg.setAttribute("aria-hidden", "true");
      const body = document.createElementNS(ns, "g");
      if (solid) {
        const plate = shape(solid, "currentColor", "none");
        plate.setAttribute("fill-rule", "evenodd");
        body.append(plate);
      }
      if (line) body.append(shape(line));
      if (/Vertical/.test(name)) body.setAttribute("transform", "rotate(90 16 14)");
      svg.append(body);
      const x = /Left/.test(name) ? -1 : /Right|Across/.test(name) ? 1 : 0;
      const y = /Up|Top/.test(name) ? -1 : /Down|Bottom/.test(name) ? 1 : 0;
      if (x || y) svg.append(arrow(Math.atan2(y, x) * 180 / Math.PI + (name.includes("From") ? 180 : 0)));
      else if (/In|Out/.test(name)) {
        svg.append(shape(/In/.test(name) ? "m12 24 4 3-4 3m11-6-4 3 4 3" : "m15 24-4 3 4 3m5-6 4 3-4 3"));
      }
      pageCache.set(key, svg);
    }
    return pageCache.get(key).cloneNode(true);
  }
  return { icon, pageIcon, pageFamily: (key) => pageMark(pageName(key))[1] };
})();
