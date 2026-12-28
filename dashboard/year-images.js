"use strict";

// The preview embeds this function verbatim. Read only the same safe, formatted
// values as the HTML cards so the downloaded files never include the raw ledger.
function installImages(imageZip) {
  const button = document.getElementById("export-images");
  const status = document.getElementById("export-status");
  const en = document.documentElement.lang === "en";
  const ink = "#161821", paper = "#faf8f2", orange = "#f68b4c", ivory = "#f6f3e9";
  const value = (node, selector) => (selector ? node.querySelector(selector) : node)
    ?.textContent.trim().replace(/\s+/g, " ") ?? "";
  const children = (node, selector) => [...node.querySelectorAll(selector)];

  // Keep the main figures and charts inside the central 1080-pixel square.
  function draw(canvas, page, index) {
    const ctx = canvas.getContext("2d", { alpha: false });
    function box(x, y, w, h, color, radius = 0) {
      if (w <= 0 || h <= 0) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, Math.min(radius, w / 2, h / 2));
      ctx.fill();
    }
    function text(s, x, y, width, size, weight = 600, color = ink, align = "left") {
      const font = n => `${weight} ${n}px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.font = font(size);
      const length = ctx.measureText(s).width;
      if (length > width) ctx.font = font(Math.max(20, Math.floor(size * width / length)));
      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      ctx.fillStyle = color;
      ctx.fillText(s, x, y, width);
    }
    function columns(plot, x, y, w, h, color) {
      const bars = children(plot, ".column");
      const unit = w / bars.length;
      const notes = plot.querySelector("small") ? 27 : 0;
      const labels = plot.querySelector(".column > span") ? 34 : 0;
      const bottom = y + h - labels;
      const gap = Math.min(16, unit * .22);
      bars.forEach((bar, i) => {
        const mark = bar.querySelector("i");
        const height = (h - notes - labels) * parseFloat(mark.style.height) / 100;
        const fill = parseFloat(mark.style.getPropertyValue("--fill")) / 100;
        const paint = mark.style.getPropertyValue("--paint").trim();
        const shade = paint === "var(--ivory)" ? ivory : paint === "var(--orange)" ? orange : paint;
        const center = x + (i + .5) * unit;
        const left = center - (unit - gap) / 2;
        if (height > 0) {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(left, bottom - height, unit - gap, height, 7);
          ctx.clip();
          box(left, bottom - height, unit - gap, height, ivory);
          box(left, bottom - height * fill, unit - gap, height * fill, shade);
          ctx.restore();
        }
        text(value(mark, "small"), center, bottom - height - 17, unit - 3, 21, 630, color, "center");
        text(value(bar, ":scope > span"), center, bottom + 21, unit - 2, 21, 600, color, "center");
      });
    }
    function detail(tile, y) {
      const plot = tile.querySelector(".columns");
      if (plot) columns(plot, 474, y + 24, 506, 116, ink);
      const heat = tile.querySelector(".heat");
      if (heat) {
        children(heat, "i").forEach((cell, i) => {
          box(589 + Math.floor(i / 7) * 24, y + 14 + i % 7 * 20, 20, 16, cell.style.backgroundColor, 4);
        });
      }
      const rows = children(tile, ".ranking > div");
      rows.forEach((row, i) => {
        const cy = y + 82 + (i - (rows.length - 1) / 2) * 34;
        const width = parseFloat(row.querySelector("i").style.width) * 1.87;
        const color = tile.classList.contains("lime") ? (i ? ink : "#5835df") : "#df6d29";
        text(value(row.firstElementChild), 465, cy, 166, 22);
        box(642, cy - 8, width, 16, color, 6);
        text(value(row.lastElementChild), 978, cy, 135, 22, 700, ink, "right");
      });
    }
    const bill = index === 4;
    const article = page.querySelector("article");
    box(0, 0, 1080, 1440, bill ? "#eeeae0" : "#dac9ff");
    if (bill) box(44, 46, 1012, 1368, ink, 35);
    box(32, 32, 1016, 1376, paper, 36);
    const heading = page.getAttribute("aria-label");
    text(heading, 72, 103, 545, 58, 850);
    text("Abacat  /  2026", 840, 105, 255, 29, 720, ink, "right");
    box(874, 74, 134, 61, ink, 31);
    text("0" + (index + 1) + " / 05", 941, 105, 108, 25, 740, paper, "center");
    text(value(page, "footer"), 540, 1363, 944, 23, 550, "#504858", "center");
    if (bill) {
      const byAgent = article.querySelector("#by-agent").checked;
      const group = article.querySelector(byAgent ? "#agent" : "#model");
      const colors = ["#3f6af1", "#f1a0c7", "#89cf67"];
      const label = article.querySelector(byAgent ? '[for="by-agent"]' : '[for="by-model"]');
      box(72, 209, 540, 22, "#ffe461");
      text(value(article, "h2"), 72, 204, 933, 52, 850);
      text(value(article, ".amount"), 68, 319, 940, 119, 850);
      text(value(article, ":scope > p"), 73, 417, 930, 26, 600, "#47433e");
      children(group, ".swatches div").forEach((row, i) => {
        const x = 74 + i * 314;
        box(x, 469, 22, 22, colors[i], 5);
        text(row.firstChild.textContent, x + 34, 481, 260, 25);
        text(value(row, "b"), x, 523, 293, 30, 760);
      });
      for (let i = 0; i <= 4; i++) box(72, 569 + i * 52, 936, 2, "#e2ded7");
      children(group, ".bars label").forEach((bar, i) => {
        const x = 72 + 78 * i;
        let base = 777;
        children(bar, "i").forEach((part, j) => {
          const height = parseFloat(part.style.height) * 2.08;
          box(x + 15, base - height, 48, height, colors[j]);
          base -= height;
        });
        if (bar.previousElementSibling.checked) box(x + 4, 789, 70, 37, "#ffe461", 6);
        text(value(bar, "b"), x + 39, 808, 70, 23, 700, ink, "center");
      });
      const selected = group.querySelector("input:checked + label + .month-line");
      box(72, 844, 936, 63, ink, 14);
      text(value(selected, "b"), 93, 876, 360, 25, 730, paper);
      text(value(selected, "span"), 986, 876, 508, 24, 600, paper, "right");
      children(group, ".metrics div").forEach((row, i) => {
        const x = 72 + i * 316;
        box(x, 924, 304, 101, "#edeae1", 15);
        text(row.firstChild.textContent, x + 18, 953, 267, 22);
        text(value(row, "b"), x + 17, 996, 268, 35, 800);
      });
      text(value(label), 72, 1068, 195, 28, 750);
      text(value(group, ".notice"), 1008, 1068, 705, 21, 550, "#595145", "right");
      children(group, ".leaders > div").forEach((row, i) => {
        const y = 1119 + i * 44;
        text(value(row, "b"), 74, y, 47, 22, 740);
        text(value(row, "span"), 137, y, 330, 25);
        box(493, y - 8, 268, 16, "#e4e0d8", 6);
        box(493, y - 8, parseFloat(row.querySelector("i").style.getPropertyValue("--pct")) * 2.68, 16, ink, 6);
        text(value(row, "strong"), 1008, y, 231, 25, 760, ink, "right");
      });
      return;
    }
    const hero = article.querySelector(".hero");
    box(72, 166, 936, 418, ink, 31);
    text(value(hero, ":scope > span"), 104, 213, 870, 28, 600, ivory);
    text(value(hero, "strong"), 101, 286, 875, 86, 810, orange);
    text(value(hero, "p"), 105, 355, 870, 25, 560, ivory);
    children(hero, ".legend span").forEach((item, i) => {
      const x = 105 + i * 309;
      box(x, 392, 19, 19, i ? ivory : orange, 5);
      text(value(item), x + 28, 402, i ? 530 : 265, 22, 600, ivory);
    });
    columns(hero.querySelector(".columns"), 104, 426, 872, 137, ivory);
    children(article, ".tile").forEach((tile, i) => {
      const wide = tile.classList.contains("wide");
      const x = i % 3 === 1 ? 548 : 72;
      const y = 600 + [0, 0, 1, 2, 2, 3][i] * 179;
      const style = getComputedStyle(tile);
      const badge = value(tile, "small");
      box(x, y, wide ? 936 : 460, 164, style.backgroundColor, 26);
      text(value(tile, "strong"), x + 26, y + 64, wide ? 347 : badge ? 276 : 410, 62, 810, style.color);
      text(value(tile, ":scope > div > span"), x + 27, y + 121, wide ? 344 : 406, 24, 625, style.color);
      if (badge) text(badge, x + 436, y + 42, 121, 22, 680, style.color, "right");
      if (wide) detail(tile, y);
    });
  }

  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = "";
    const canvas = document.createElement("canvas");
    try {
      await document.fonts.ready;
      canvas.width = 1080;
      canvas.height = 1440;
      const images = [];
      for (const [index, page] of children(document, "section").entries()) {
        draw(canvas, page, index);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
        images.push(new Uint8Array(await blob.arrayBuffer()));
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(imageZip(images));
      link.download = "abacat-2026.zip";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    } catch {
      status.textContent = en ? "Could not create images. Try again." : "图片生成失败，请重试。";
    } finally {
      canvas.width = canvas.height = 0;
      button.disabled = false;
    }
  });
}

module.exports = { installImages };
