var SuperDocMobile = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // homepage-mobile-controls.ts
  var homepage_mobile_controls_exports = {};
  __export(homepage_mobile_controls_exports, {
    installMobileTextSelection: () => installMobileTextSelection,
    installMobileTypingAssistance: () => installMobileTypingAssistance
  });

  // homepage/lib/nearest-selection-text.ts
  function nearestSelectionTextPoint(root, point, radius = 32) {
    const distance = (r) => Math.hypot(Math.max(r.left - point.x, 0, point.x - r.right), Math.max(r.top - point.y, 0, point.y - r.bottom));
    const hit = root.ownerDocument?.elementFromPoint?.(point.x, point.y)?.closest(".superdoc-page");
    let page = hit && root.contains(hit) ? hit : null, pageDistance = radius;
    for (const candidate of page ? [] : root.querySelectorAll(".superdoc-page")) {
      const rect = candidate.getBoundingClientRect(), d = distance(rect);
      if (rect.width && rect.height && d <= pageDistance) {
        page = candidate;
        pageDistance = d;
      }
    }
    let best = null, bestDistance = radius;
    for (const run of page?.querySelectorAll(".superdoc-text-run") ?? []) {
      const rect = run.getBoundingClientRect(), d = distance(rect);
      if (rect.width > 1 && rect.height > 1 && d <= bestDistance) {
        bestDistance = d;
        best = { x: Math.max(rect.left + 0.5, Math.min(rect.right - 0.5, point.x)), y: (rect.top + rect.bottom) / 2 };
      }
    }
    return best;
  }

  // homepage/lib/editor-pointer-replay.ts
  var replays = /* @__PURE__ */ new WeakSet();
  var isEditorPointerReplay = (event) => replays.has(event);

  // homepage/lib/mobile-text-selection.ts
  var inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  var storyKey = (story) => !story || story.storyType === "body" ? "body" : JSON.stringify(story);
  var pointStory = (point, story) => (point.kind === "text" ? point.story : point.node.story) ?? story;
  var samePoint = (a, b, aStory, bStory) => storyKey(pointStory(a, aStory)) === storyKey(pointStory(b, bStory)) && (a.kind === "text" && b.kind === "text" ? a.blockId === b.blockId && a.offset === b.offset : a.kind === "nodeEdge" && b.kind === "nodeEdge" && a.edge === b.edge && a.node.nodeId === b.node.nodeId && a.node.nodeType === b.node.nodeType);
  var sameRange = (a, b) => storyKey(a.story) === storyKey(b.story) && (a.captureState === void 0 || b.captureState === void 0 || a.captureState === b.captureState) && (a.coordinateSpace ?? "visible") === (b.coordinateSpace ?? "visible") && (samePoint(a.start, b.start, a.story, b.story) && samePoint(a.end, b.end, a.story, b.story) || samePoint(a.start, b.end, a.story, b.story) && samePoint(a.end, b.start, a.story, b.story));
  function installMobileTextSelection(root, editor, topBoundary = () => 0) {
    const doc = root.ownerDocument, win = doc.defaultView;
    const overlay = doc.createElement("div");
    overlay.dataset.mobileSelection = "true";
    Object.assign(overlay.style, { position: "fixed", inset: "0", pointerEvents: "none", zIndex: "200" });
    const handles = ["start", "end"].map((edge) => {
      const button = doc.createElement("button");
      button.type = "button";
      button.tabIndex = -1;
      button.setAttribute("aria-label", `Drag selection ${edge}`);
      button.dataset.selectionEdge = edge;
      Object.assign(button.style, {
        position: "absolute",
        width: "44px",
        height: "44px",
        padding: "0",
        border: "0",
        background: "transparent",
        pointerEvents: "auto",
        touchAction: "none",
        userSelect: "none",
        display: "none"
      });
      const dot = doc.createElement("span");
      Object.assign(dot.style, {
        display: "block",
        position: "absolute",
        left: "17px",
        top: edge === "start" ? "32px" : "2px",
        width: "10px",
        height: "10px",
        borderRadius: "50%",
        background: "#2563eb",
        boxShadow: "0 0 0 1px white"
      });
      button.appendChild(dot);
      overlay.appendChild(button);
      return button;
    });
    doc.body.appendChild(overlay);
    let disposed = false, tapReplaying = false, touch = false, frame = 0, holdTimer = 0, releaseTimer = 0;
    let painted = null;
    let drag = null, released = null;
    let working = null;
    const hitTesting = (enabled) => {
      for (const h of handles) h.style.pointerEvents = enabled ? "auto" : "none";
    };
    const hide = () => {
      painted = null;
      for (const h of handles) h.style.display = "none";
    };
    const rectAt = (range, edge) => editor.ui.viewport.getRect({ target: { ...range, start: range[edge], end: range[edge] } }).rects[0];
    const gestureRect = (range, edge) => rectAt(range, edge) ?? (painted && samePoint(painted.range[edge], range[edge]) ? painted[edge] : void 0);
    const paint = () => {
      const s = editor.ui.selection.getSnapshot();
      if (!touch || !root.isConnected) {
        hide();
        return;
      }
      if (s.status !== "ready" || s.empty || !s.selectionTarget) {
        if (!drag) hide();
        return;
      }
      const bounds = root.getBoundingClientRect(), origin = overlay.getBoundingClientRect(), height = win.visualViewport?.height ?? win.innerHeight;
      const next = { range: s.selectionTarget };
      for (const [i, edge] of ["start", "end"].entries()) {
        const r = rectAt(s.selectionTarget, edge), h = handles[i], y = r && (edge === "start" ? r.top - 7 : r.bottom + 7);
        if (!r?.height || r.left < bounds.left || r.left > bounds.right || y < Math.max(bounds.top, topBoundary(), 0) || y > Math.min(bounds.bottom, height)) {
          if (!drag) h.style.display = "none";
          continue;
        }
        next[edge] = r;
        h.style.left = `${r.left - origin.left - 22}px`;
        h.style.top = `${(edge === "start" ? r.top - 44 : r.bottom) - origin.top}px`;
        h.style.display = "block";
      }
      painted = next;
    };
    const stop = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const finish = (d) => {
      if (drag !== d) return;
      win.clearTimeout(holdTimer);
      win.clearTimeout(d.timer);
      d.controller?.abort();
      d.cancelWait?.();
      if (working === d && !d.applying) working = null;
      hitTesting(true);
      drag = null;
      d.restoreInput?.();
      delete root.dataset.mobileSelecting;
      schedule();
    };
    const current = (d) => !disposed && root.isConnected && drag === d;
    const matches = (target) => {
      const s = editor.ui.selection.getSnapshot();
      return s.status === "ready" && !!s.selectionTarget && sameRange(s.selectionTarget, target);
    };
    const guardReading = (d) => {
      root.dataset.mobileSelecting = "true";
      const input = root.querySelector("textarea[data-v2-ime-host]");
      if (input && doc.activeElement !== input) {
        const readOnly = input.readOnly;
        input.readOnly = true;
        const keepReading = () => {
          input.readOnly = true;
          input.blur();
        };
        input.addEventListener("focus", keepReading, { capture: true });
        d.restoreInput = () => {
          input.blur();
          input.removeEventListener("focus", keepReading, { capture: true });
          input.readOnly = readOnly;
        };
      }
    };
    const update = async (d) => {
      if (!current(d) || working || !d.dirty) return;
      working = d;
      d.dirty = false;
      d.controller = new AbortController();
      d.timer = win.setTimeout(() => finish(d), 1500);
      try {
        const snapped = nearestSelectionTextPoint(root, d.latest) ?? d.latest;
        const result = await editor.ui.viewport.positionAt({ ...snapped, signal: d.controller.signal });
        if (!current(d)) return;
        if (d.dirty) return;
        if (result.status !== "resolved" || !matches(d.acknowledged)) {
          finish(d);
          return;
        }
        const target = result.target, fixed = d.range[d.edge === "start" ? "end" : "start"];
        if (target.start.kind !== "text" || target.end.kind !== "text" || !samePoint(target.start, target.end, target.story, target.story) || storyKey(pointStory(target.start, target.story)) !== storyKey(pointStory(fixed, d.range.story)) || (target.coordinateSpace ?? "visible") !== (d.range.coordinateSpace ?? "visible") || target.captureState !== void 0 && d.acknowledged.captureState !== void 0 && target.captureState !== d.acknowledged.captureState) {
          finish(d);
          return;
        }
        const captureState = target.captureState ?? d.acknowledged.captureState;
        const expected = {
          kind: "selection",
          start: d.edge === "start" ? target.start : fixed,
          end: d.edge === "end" ? target.end : fixed,
          ...d.range.story ? { story: d.range.story } : {},
          ...d.range.coordinateSpace ? { coordinateSpace: d.range.coordinateSpace } : {},
          ...captureState !== void 0 ? { captureState } : {}
        };
        d.expected = expected;
        d.applying = true;
        let resultApply;
        try {
          resultApply = await editor.ui.selection.applyAndWait(expected);
        } finally {
          d.applying = false;
        }
        if (!current(d)) return;
        if (!resultApply.ok) {
          finish(d);
          return;
        }
        const acknowledged = await new Promise((resolve) => {
          d.cancelWait = () => resolve(false);
          d.check = () => {
            if (current(d) && matches(expected)) resolve(true);
          };
          d.check();
        });
        if (!current(d) || !acknowledged) return;
        d.acknowledged = structuredClone(editor.ui.selection.getSnapshot().selectionTarget);
        d.expected = void 0;
      } catch {
        if (current(d)) finish(d);
      } finally {
        win.clearTimeout(d.timer);
        d.check = void 0;
        d.cancelWait = void 0;
        if (working === d) working = null;
        if (drag === d && !current(d)) finish(d);
        if (current(d) && d.released && !d.dirty) finish(d);
        else if (drag?.dirty) schedule();
      }
    };
    const flush = () => {
      frame = 0;
      if (disposed) return;
      if (drag?.dirty && !working) void update(drag);
      paint();
    };
    const schedule = () => {
      if (!frame && !disposed) frame = win.requestAnimationFrame(flush);
    };
    const cancel = () => {
      if (drag) finish(drag);
    };
    const clearRelease = () => {
      released = null;
      win.clearTimeout(releaseTimer);
    };
    const down = (e) => {
      if (tapReplaying || isEditorPointerReplay(e)) return;
      clearRelease();
      cancel();
      if (e.pointerType !== "touch") {
        touch = false;
        hide();
        return;
      }
      if (!e.isPrimary) return;
      const node = e.target instanceof win.Element ? e.target : null, grip = node?.closest("[data-selection-edge]");
      if ((!node || !root.contains(node)) && (!grip || !overlay.contains(grip))) {
        touch = false;
        hide();
        return;
      }
      touch = true;
      schedule();
      if (!grip && (!node?.closest(".superdoc-page") || node.closest('a[href],button,input,textarea,select,[contenteditable="true"],[role="menu"]'))) return;
      const s = editor.ui.selection.getSnapshot();
      if (s.status !== "ready" || s.empty || !s.selectionTarget) return;
      const range = s.selectionTarget;
      let edge, approximate;
      if (grip && overlay.contains(grip)) edge = grip.dataset.selectionEdge;
      else {
        const rects = editor.ui.selection.getRects();
        if (!rects.some((r2) => inside(r2, e.clientX, e.clientY))) return;
        const a = gestureRect(range, "start") ?? editor.ui.selection.getAnchorRect?.({ placement: "start" }) ?? rects[0];
        const b = gestureRect(range, "end") ?? editor.ui.selection.getAnchorRect?.({ placement: "end" }) ?? rects.at(-1);
        if (!a || !b) return;
        const first = rects[0], last = rects.at(-1);
        const sameLine = (x, y) => x.pageIndex === y.pageIndex && Math.abs((x.top + x.bottom - y.top - y.bottom) / 2) < Math.min(x.bottom - x.top, y.bottom - y.top) / 2;
        if (!sameLine(first, last)) {
          const hit = rects.findIndex((r2) => inside(r2, e.clientX, e.clientY));
          edge = sameLine(rects[hit], last) ? "end" : sameLine(rects[hit], first) ? "start" : hit >= rects.length / 2 ? "end" : "start";
        } else edge = Math.hypot(e.clientX - a.left, e.clientY - a.top) < Math.hypot(e.clientX - b.right, e.clientY - b.bottom) ? "start" : "end";
        approximate = edge === "start" ? a : b;
      }
      const r = gestureRect(range, edge) ?? approximate;
      if (!r) return;
      drag = {
        id: e.pointerId,
        edge,
        range: structuredClone(range),
        acknowledged: structuredClone(range),
        target: node,
        grip: !!grip,
        x: e.clientX,
        y: e.clientY,
        dx: grip ? r.left - e.clientX : 0,
        dy: grip ? (r.top + r.bottom) / 2 - e.clientY : 0,
        latest: { x: e.clientX, y: e.clientY },
        moved: false,
        held: false,
        dirty: false,
        released: false
      };
      hitTesting(false);
      const held = drag;
      editor.ui.contextMenu.close();
      stop(e);
      if (!grip) holdTimer = win.setTimeout(() => {
        if (drag === held && !held.moved) {
          held.held = true;
          editor.ui.contextMenu.open();
        }
      }, 600);
    };
    const move = (e) => {
      if (isEditorPointerReplay(e) || !drag || drag.released || e.pointerId !== drag.id) return;
      stop(e);
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      const next = { x: e.clientX + drag.dx, y: e.clientY + drag.dy };
      if (!drag.moved) guardReading(drag);
      drag.moved = true;
      win.clearTimeout(holdTimer);
      if (drag.latest.x !== next.x || drag.latest.y !== next.y) {
        drag.latest = next;
        drag.dirty = true;
      }
      schedule();
    };
    const up = (e) => {
      if (isEditorPointerReplay(e) || !drag || e.pointerId !== drag.id) return;
      if (e.type === "pointercancel") {
        cancel();
        return;
      }
      move(e);
      stop(e);
      const d = drag;
      if (!d) return;
      if (d.moved) {
        d.released = true;
        if (!working && !d.dirty) finish(d);
      } else {
        drag = null;
        win.clearTimeout(holdTimer);
        if (!d.held && !d.grip && d.target.isConnected) {
          tapReplaying = true;
          try {
            for (const type of ["pointerdown", "pointerup"]) d.target.dispatchEvent(new win.PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              composed: true,
              pointerId: e.pointerId,
              pointerType: "touch",
              isPrimary: true,
              button: 0,
              buttons: type === "pointerdown" ? 1 : 0,
              clientX: e.clientX,
              clientY: e.clientY
            }));
          } finally {
            tapReplaying = false;
          }
        }
        hitTesting(true);
      }
      released = { x: e.clientX, y: e.clientY };
      releaseTimer = win.setTimeout(clearRelease, 500);
    };
    const contextMenu = (e) => {
      if (!drag || !root.contains(e.target)) return;
      win.clearTimeout(holdTimer);
      if (drag.held) {
        stop(e);
        return;
      }
      drag.held = true;
    };
    const touchEvent = (e) => {
      if (e.touches.length > 1) {
        cancel();
        return;
      }
      if (drag) e.preventDefault();
    };
    const click = (e) => {
      if (released && e.detail !== 0 && Math.hypot(e.clientX - released.x, e.clientY - released.y) < 24) {
        stop(e);
        clearRelease();
      }
    };
    const changed = () => {
      if (drag) {
        const d = drag, s = editor.ui.selection.getSnapshot();
        const t = s.selectionTarget;
        if (s.status === "ready" && t && !sameRange(t, d.acknowledged) && !(d.expected && sameRange(t, d.expected))) finish(d);
        else d.check?.();
      }
      if (!editor.ui.selection.getSnapshot().empty || handles.some((h) => h.style.display !== "none")) schedule();
    };
    const unsubscribe = editor.ui.selection.subscribe(changed), unobserve = editor.ui.viewport.observe(() => {
      if (!editor.ui.selection.getSnapshot().empty) schedule();
    });
    const scroll = () => {
      if (!editor.ui.selection.getSnapshot().empty) schedule();
    };
    root.addEventListener("beforeinput", cancel, { capture: true });
    root.addEventListener("keydown", cancel, { capture: true });
    win.addEventListener("pointerdown", down, { capture: true });
    win.addEventListener("pointermove", move, { capture: true, passive: false });
    win.addEventListener("pointerup", up, { capture: true });
    win.addEventListener("pointercancel", up, { capture: true });
    win.addEventListener("touchstart", touchEvent, { capture: true, passive: false });
    win.addEventListener("touchmove", touchEvent, { capture: true, passive: false });
    win.addEventListener("contextmenu", contextMenu, { capture: true });
    win.addEventListener("click", click, { capture: true });
    win.addEventListener("scroll", scroll, { capture: true, passive: true });
    win.addEventListener("resize", scroll);
    win.visualViewport?.addEventListener("resize", scroll);
    win.visualViewport?.addEventListener("scroll", scroll);
    return () => {
      disposed = true;
      if (drag) finish(drag);
      clearRelease();
      win.clearTimeout(holdTimer);
      win.cancelAnimationFrame(frame);
      root.removeEventListener("beforeinput", cancel, { capture: true });
      root.removeEventListener("keydown", cancel, { capture: true });
      unsubscribe();
      unobserve();
      overlay.remove();
      win.removeEventListener("pointerdown", down, { capture: true });
      win.removeEventListener("pointermove", move, { capture: true });
      win.removeEventListener("pointerup", up, { capture: true });
      win.removeEventListener("pointercancel", up, { capture: true });
      win.removeEventListener("touchstart", touchEvent, { capture: true });
      win.removeEventListener("touchmove", touchEvent, { capture: true });
      win.removeEventListener("contextmenu", contextMenu, { capture: true });
      win.removeEventListener("click", click, { capture: true });
      win.removeEventListener("scroll", scroll, { capture: true });
      win.removeEventListener("resize", scroll);
      win.visualViewport?.removeEventListener("resize", scroll);
      win.visualViewport?.removeEventListener("scroll", scroll);
    };
  }

  // homepage/lib/mobile-typing-assistance.ts
  function installMobileTypingAssistance(root) {
    const win = root.ownerDocument.defaultView;
    if (!win || win.navigator.maxTouchPoints < 1 && !win.matchMedia("(pointer: coarse)").matches) return () => {
    };
    let observer = null;
    const apply = () => {
      const input = root.querySelector('textarea[data-v2-ime-host="true"]');
      if (!input) return false;
      input.setAttribute("autocorrect", "on");
      input.setAttribute("autocapitalize", "sentences");
      input.spellcheck = true;
      observer?.disconnect();
      return true;
    };
    if (!apply()) {
      observer = new win.MutationObserver(apply);
      observer.observe(root, { childList: true, subtree: true });
    }
    return () => observer?.disconnect();
  }
  return __toCommonJS(homepage_mobile_controls_exports);
})();
