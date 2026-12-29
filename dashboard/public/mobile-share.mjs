// The server bundles the fixed public repository and its QR matrix into this module.
function drawCard({ date, period, count, models }, logo, t, el) {
  const canvas = el("canvas", "share-card");
  canvas.width = 1080;
  canvas.height = models.length ? 1074 + 122 * models.length : 992;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", ["Abacat", date, period, count + " Token",
    ...models.map(row => row.name + " · " + row.count), project.repository].join(", "));
  const ctx = canvas.getContext("2d");
  const ink = "#073e34", green = "#00785a", muted = "#506d65";
  function box(x, y, w, h, radius, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  }
  function text(value, x, y, size, weight, color, width, align = "left") {
    ctx.font = weight + " " + size + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(value, x, y, width);
  }

  box(0, 0, canvas.width, canvas.height, 0, "#f3f8ef");
  if (logo) ctx.drawImage(logo, 66, 48, 92, 92);
  text(t("账房猫  Abacat", "Abacat"), logo ? 182 : 68, 111, 49, 720, ink, 520);
  text(date.replaceAll("-", "."), 1010, 107, 37, 550, muted, 300, "right");

  box(56, 190, 968, 430, 46, ink);
  // Nested arcs echo the counters on the Abacat icon.
  ctx.save();
  ctx.clip();
  ctx.lineWidth = 15;
  ctx.strokeStyle = "#16594c";
  for (let r = 110; r <= 438; r += 40) {
    ctx.beginPath();
    ctx.arc(1020, 190, r, 0, Math.PI);
    ctx.stroke();
  }
  ctx.restore();
  text(t("我的 AI 用量", "My AI usage") + "   /   " + period, 114, 292, 45, 570, "#b4f8d5", 838);
  text(count, 102, 477, 166, 740, "#ffffff", 850);
  text(t("Token", "Tokens"), 115, 556, 42, 550, "#b4f8d5", 850);
  if (models.length) text(t("常用模型", "Top models"), 70, 720, 47, 700, ink, 860);
  models.forEach(({ name, count, share }, i) => {
    const y = 807 + i * 122;
    text(name, 70, y, 39, 590, ink, 628);
    text(count, 1010, y, 40, 620, green, 290, "right");
    box(70, y + 25, 940, 16, 8, "#d7e6dc");
    box(70, y + 25, Math.max(16, 940 * Math.min(1, share)), 16, 8, green);
  });

  const y = canvas.height - 305;
  box(70, y, 940, 2, 0, "#c9dcd2");
  text(t("你的 AI 用了多少 Token？", "How many tokens do you use?"), 70, y + 98, 43, 690, ink, 654);
  text(t("扫码去 GitHub 获取账房猫", "Scan to get Abacat on GitHub"), 70, y + 167, 36, 560, green, 645);
  text(project.repository.slice("https://".length), 70, y + 226, 31, 500, muted, 645);
  const cell = Math.floor(248 / project.matrix.length);
  const side = cell * project.matrix.length;
  const left = 1010 - side, top = y + 30;
  ctx.fillStyle = "#fff";
  ctx.fillRect(left, top, side, side);
  ctx.fillStyle = "#071c18";
  project.matrix.forEach((line, row) => {
    for (let i = 0; i < line.length; i++) if (line[i] === "1") ctx.fillRect(left + cell * i, top + cell * row, cell, cell);
  });
  return canvas;
}

export async function showReport({ card, content, sheet, t, el }) {
  const logo = new Image();
  logo.src = new URL("./favicon.svg", import.meta.url).href;
  const icon = await logo.decode().then(() => logo, () => null);
  if (!content.isConnected || !sheet.open) return;
  const canvas = drawCard(card, icon, t, el);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  if (!content.isConnected || !sheet.open) return;
  if (!blob) throw new Error("PNG export failed");
  const filename = "abacat-" + card.date + ".png";
  const save = el("a", "button primary", t("保存图片", "Save image"));
  save.href = URL.createObjectURL(blob);
  save.download = filename;
  sheet.addEventListener("close", () => URL.revokeObjectURL(save.href), { once: true });
  const actions = el("div", "share-actions", save);
  const note = el("p", "share-note", t("不含费用、设备、项目和会话信息", "No costs, devices, projects or sessions included"));
  note.setAttribute("role", "status");
  if (navigator.share && navigator.canShare && typeof File === "function") {
    const payload = { files: [new File([blob], filename, { type: blob.type })] };
    if (navigator.canShare(payload)) {
      save.classList.remove("primary");
      const share = el("button", "button primary", t("分享图片", "Share image"));
      share.type = "button";
      share.addEventListener("click", async () => {
        share.disabled = true;
        try {
          await navigator.share(payload);
        } catch (error) {
          if (error.name !== "AbortError") note.textContent = t("分享失败，请先保存图片。", "Couldn’t share. Save the image instead.");
        } finally {
          share.disabled = false;
        }
      });
      actions.append(share);
    }
  }
  content.replaceChildren(canvas, actions, note);
}
