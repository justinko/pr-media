// Installed in each document. Keep handles to the actual nodes so a Turbo
// replacement can't silently transfer an arrow to an unrelated element.
export function installAnnotations() {
  const marks = [];
  let frame;

  function bounds(node, wholePage) {
    const box = node.getBoundingClientRect();
    const root = document.documentElement;
    const rect = {
      left: Math.max(box.left, wholePage ? -scrollX : 0),
      right: Math.min(box.right, wholePage ? root.scrollWidth - scrollX : innerWidth),
      top: Math.max(box.top, wholePage ? -scrollY : 0),
      bottom: Math.min(box.bottom, wholePage ? root.scrollHeight - scrollY : innerHeight),
    };
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const clip = parent.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        rect.left = Math.max(rect.left, clip.left);
        rect.right = Math.min(rect.right, clip.right);
      }
      if (style.overflowY !== "visible") {
        rect.top = Math.max(rect.top, clip.top);
        rect.bottom = Math.min(rect.bottom, clip.bottom);
      }
    }
    if (rect.right > rect.left && rect.bottom > rect.top &&
        node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return rect;
  }

  function position(mark, wholePage) {
    const { target, arrow } = mark;
    const box = bounds(target, wholePage);
    arrow.style.display = box ? "block" : "none";
    if (!box) return false;

    const x = (box.left + box.right) / 2 + scrollX;
    const y = (box.top + box.bottom) / 2 + scrollY;
    const maxX = wholePage ? document.documentElement.scrollWidth : innerWidth;
    const maxY = wholePage ? document.documentElement.scrollHeight : innerHeight;
    // Prefer the side with the most room. Keep the arrow outside the target.
    const choices = [
      [box.left + scrollX, y, 0, box.left + (wholePage ? scrollX : 0)],
      [box.right + scrollX, y, 180, maxX - box.right - (wholePage ? scrollX : 0)],
      [x, box.top + scrollY, 90, box.top + (wholePage ? scrollY : 0)],
      [x, box.bottom + scrollY, -90, maxY - box.bottom - (wholePage ? scrollY : 0)],
    ];
    // Prefer empty space over a neighboring control or a line of text.
    function candidate([x, y, angle, room]) {
      const radians = angle * Math.PI / 180;
      const occupied = [24, 40, 56, 72].find(distance => {
        const node = document.elementFromPoint(x - scrollX - distance * Math.cos(radians),
          y - scrollY - distance * Math.sin(radians));
        return node && !node.contains(target) && (node.closest("a, button, input, select, img, iframe") ||
          [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.data.trim()));
      });
      const space = Math.min(room, occupied ? occupied - 6 : 76);
      const score = space + (room >= 38 ? 20 : 0) + (angle % 180 === 0 ? 2 : 0);
      return { x, y, angle, score, scale: Math.min(room, Math.max(space, 36)) / 76 };
    }
    const { x: tipX, y: tipY, angle, scale } = choices.map(candidate).sort((a, b) => b.score - a.score)[0];
    const horizontal = angle % 180 === 0;
    const clamp = (v, start, size) => Math.max(start + 15, Math.min(start + size - 15, v));
    arrow.style.left = (horizontal ? tipX : clamp(tipX, wholePage ? 0 : scrollX, maxX)) - 76 + "px";
    arrow.style.top = (horizontal ? clamp(tipY, wholePage ? 0 : scrollY, maxY) : tipY) - 15 + "px";
    arrow.style.transform = `rotate(${angle}deg) scale(${scale})`;
    mark.text.setAttribute("transform", `rotate(${-angle} 15 15)`);
    return true;
  }

  function follow() {
    for (const mark of marks) position(mark, false);
    frame = requestAnimationFrame(follow);
  }

  window.__prMedia = {
    add(target, { label, number }) {
      // A manual popover also renders over a native modal dialog.
      const arrow = document.createElement("div");
      arrow.popover = "manual";
      arrow.setAttribute("aria-hidden", "true");
      arrow.style.cssText = "inset:auto;margin:0;border:0;padding:0;background:none;position:absolute;transform-origin:right center;width:76px;height:30px;" +
        "pointer-events:none;z-index:2147483647;overflow:visible;color:#d62029";
      arrow.innerHTML = '<svg width="76" height="30" viewBox="0 0 76 30" style="display:block"><path fill="currentColor" stroke="white" stroke-width="2" stroke-linejoin="round" d="M14 11 H49 V3 L73 15 L49 27 V19 H14 Z"/>' +
        '<circle cx="15" cy="15" r="13" fill="currentColor" stroke="white" stroke-width="2"/>' +
        '<text x="15" y="20" fill="white" text-anchor="middle" style="font:bold 14px sans-serif"></text></svg>';
      const text = arrow.querySelector("text");
      text.textContent = number ?? "";
      arrow.querySelector("circle").style.display = number ? "block" : "none";
      document.documentElement.append(arrow);
      arrow.showPopover();
      marks.push({ target, arrow, text, label });
      if (marks.length === 1) follow();
    },
    clear() {
      cancelAnimationFrame(frame);
      for (const mark of marks.splice(0)) mark.arrow.remove();
    },
    finish(element, fullPage) {
      cancelAnimationFrame(frame);
      const visible = marks.filter(mark => position(mark, fullPage || !!element));
      if (element && visible.some(mark => !element.contains(mark.target))) return { outside: true };
      const legend = [];
      for (const { text, arrow, label } of visible) {
        if (!label) continue;
        const number = visible.length > 1 ? legend.length + 1 : null;
        text.textContent = number ?? "";
        arrow.querySelector("circle").style.display = number ? "block" : "none";
        legend.push(number ? `${number}. ${label}` : `Arrow: ${label}`);
      }
      if (!element) return { legend };
      const boxes = [element, ...visible.map(mark => mark.arrow)].map(node => node.getBoundingClientRect());
      const x = Math.max(0, scrollX + Math.min(...boxes.map(box => box.left)));
      const y = Math.max(0, scrollY + Math.min(...boxes.map(box => box.top)));
      return { legend, clip: {
        x, y,
        width: scrollX + Math.max(...boxes.map(box => box.right)) - x,
        height: scrollY + Math.max(...boxes.map(box => box.bottom)) - y,
      } };
    },
  };
}
