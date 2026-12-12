/* Gallery lives only in the editor. Choosing a tile returns an effect ID;
   Escape and the close button never modify the deck. */
const MotionGallery = (() => {
  const families = {
    in: "进入",
    accent: "强调",
    out: "退出",
    path: "运动路径",
    media: "媒体",
    component: "互动演示",
  };
  const recent = [];
  const teaching = Object.assign({}, ...Object.values(StudioCatalog.authoring), {"in-Crawl": "缓慢进入", "out-Crawl": "缓慢移出"});
  const keys = Object.keys(teaching);
  const importedLabels = {"out-Crawl": "缓慢移出", "out-EaseIn": "缓慢移出（缓动）"};
  const label = key => teaching[key] || importedLabels[key] || effects[key] || key;
  const family = key => StudioMotion.describe(key).group;
  function allowed(key, targets) {
    return (
      targets.length > 0 &&
      targets.every(
        (o) =>
          (family(key) !== "media" || ["audio", "video"].includes(o.type)) &&
          (key !== "component" ||
            (o.type === "component" && o.actions?.length && !["auto","interactive"].includes(o.playbackMode))),
      )
    );
  }
  function remember(key) {
    if (!keys.includes(key)) return;
    const at = recent.indexOf(key);
    if (at >= 0) recent.splice(at, 1);
    recent.unshift(key);
    recent.length = Math.min(6, recent.length);
  }
  function pick(targets, current) {
    const options = keys.filter((k) => allowed(k, targets));
    if (!options.length) return Promise.resolve(null);
    return choose(options, current, {
      title: "选择动画效果", search: "搜索动画效果", families, family, label,
      icon: (key) => MotionArt.icon(key), aliases: effects, recent,
    });
  }
  function pickTransition(current) {
    const common = ["none", "fade", "push", "zoom", "page-MorphByObject", "page-WindowHorizontal", "page-WindowVertical"];
    const options = [...new Set([...common, ...Object.keys(transitions)])];
    return choose(options, current, {
      title: "选择切换效果", search: "搜索切换效果", families: {
        common: "常用", basic: "基础", move: "移动", mask: "遮罩", space: "立体与形变",
      },
      family: (key) => common.includes(key) ? "common" : MotionArt.pageFamily(key),
      label: (key) => transitions[key], icon: MotionArt.pageIcon,
    });
  }
  function choose(options, current, view) {
    const { families, family, label } = view;
    return new Promise((resolve) => {
      const dialog = nodes("dialog", "", "motion-gallery");
      dialog.setAttribute("aria-label", view.title);
      const head = nodes("div", "", "motion-gallery-head");
      const close = button("×", () => dialog.close());
      close.setAttribute("aria-label", "关闭效果库");
      head.append(nodes("h2", view.title), close);
      const search = nodes("input");
      search.type = "search";
      search.placeholder = "搜索效果名称";
      search.setAttribute("aria-label", view.search);
      const nav = nodes("div", "", "motion-filters");
      nav.setAttribute("aria-label", "效果分类");
      const list = nodes("div", "", "motion-choices");
      let active = "all",
        result = null;
      function selectGroup(group) {
        active = group;
        search.value = "";
        render();
        list.scrollTop = 0;
      }
      for (const [group, name] of Object.entries({
        all: "全部",
        ...families,
      })) {
        if (group !== "all" && !options.some((k) => family(k) === group))
          continue;
        const filter = button(name, () => selectGroup(group));
        filter.dataset.group = group;
        nav.append(filter);
      }
      function section(title, entries) {
        if (!entries.length) return;
        const block = nodes("section"),
          header = nodes("div", "", "motion-section-head");
        header.append(nodes("h3", title));
        block.append(header);
        const grid = nodes("div", "", "motion-grid");
        for (const key of entries) {
          const tile = button(
            "",
            () => {
              result = key;
              dialog.close();
              resolve(key);
            },
            "motion-tile",
          );
          tile.dataset.effect = key;
          tile.setAttribute(
            "aria-label",
            families[family(key)] + " · " + label(key),
          );
          tile.setAttribute("aria-pressed", String(key === current));
          tile.title = families[family(key)] + " · " + label(key);
          tile.append(view.icon(key), nodes("span", label(key)));
          grid.append(tile);
        }
        block.append(grid);
        list.append(block);
      }
      function render() {
        const query = search.value.trim().toLowerCase();
        for (const filter of nav.children)
          filter.setAttribute(
            "aria-pressed",
            String(!query && filter.dataset.group === active),
          );
        list.replaceChildren();
        if (view.recent && !query && active === "all")
          section(
            "最近使用",
            view.recent.filter((k) => options.includes(k)),
          );
        for (const [group, title] of Object.entries(families)) {
          const all = options.filter((k) => family(k) === group);
          if (query) {
            section(
              title,
              all.filter((k) =>
                [label(k), view.aliases?.[k], k, title]
                  .join(" ")
                  .toLowerCase()
                  .includes(query),
              ),
            );
          } else if (active === group || active === "all") section(title, all);
        }
        if (!list.childElementCount)
          list.append(nodes("p", "没有匹配的效果", "minor"));
      }
      search.oninput = () => {
        render();
        list.scrollTop = 0;
      };
      search.onkeydown = (e) => {
        if (e.key === "ArrowDown" && !e.isComposing) {
          e.preventDefault();
          list.querySelector(".motion-tile")?.focus();
        }
      };
      list.onkeydown = (e) => {
        const tile = e.target.closest(".motion-tile");
        if (
          !tile ||
          ![
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "Home",
            "End",
          ].includes(e.key)
        )
          return;
        const tiles = [...list.querySelectorAll(".motion-tile")];
        const columns = getComputedStyle(
          tile.parentElement,
        ).gridTemplateColumns.split(" ").length;
        const offset = {
          ArrowUp: -columns,
          ArrowDown: columns,
          ArrowLeft: -1,
          ArrowRight: 1,
        };
        const index =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? tiles.length - 1
              : tiles.indexOf(tile) + offset[e.key];
        e.preventDefault();
        tiles[Math.max(0, Math.min(tiles.length - 1, index))].focus();
      };
      dialog.append(head, search, nav, list);
      document.body.append(dialog);
      dialog.addEventListener(
        "close",
        () => {
          dialog.remove();
          resolve(result);
        },
        { once: true },
      );
      render();
      dialog.showModal();
      search.focus();
    });
  }
  return { pick, pickTransition, label, family, families, remember, allowed };
})();
