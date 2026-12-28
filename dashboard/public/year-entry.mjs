// Only the administrator shell loads this module.
const until = Number(document.getElementById("year-entry")?.dataset.until);
const key = "abacat.2026.dismissed";
let closed = false;

function dismissed() {
  if (closed || !(Date.now() < until)) return true;
  try { return Boolean(localStorage.getItem(key) || sessionStorage.getItem(key)); }
  catch { return false; }
}

function sync() {
  if (dismissed()) {
    closed = true;
    document.querySelectorAll("abacat-review").forEach(action => action.remove());
  }
}

function expire() {
  sync();
  if (!closed) setTimeout(expire, Math.min(until - Date.now(), 2_147_483_647));
}

function dismiss(permanent) {
  try { (permanent ? localStorage : sessionStorage).setItem(key, "1"); }
  catch { /* Storage can be disabled. Still dismiss for this page. */ }
  closed = true;
  sync();
}

class ReviewAction extends HTMLElement {
  connectedCallback() {
    if (dismissed()) return this.remove();
    this.render();
    this.hidden = false;
  }

  render(confirm = false) {
    const t = this.lang === "en" ? (_, en) => en : zh => zh;
    const button = (label, action, name) => {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = label;
      if (name) control.setAttribute("aria-label", name);
      control.onclick = event => {
        event.stopPropagation();
        if (!dismissed()) action();
      };
      return control;
    };
    const focused = this.contains(document.activeElement);
    const group = document.createElement("span");
    if (confirm) {
      group.append(
        button(t("暂时关闭", "This tab"), () => dismiss(false)),
        button(t("永久关闭", "Don't show again"), () => dismiss(true)),
        button(t("取消", "Cancel"), () => this.render()),
      );
    } else {
      const generate = button(t("生成 2026 年终总结", "View 2026 recap"), () => {
        window.open("/api/v1/usage/year-review?preview=1&lang=" + t("zh-CN", "en"), "_blank", "noopener");
      });
      generate.className = "year-generate";
      group.append(generate, button("×", () => this.render(true), t("关闭年终总结入口", "Dismiss year in review")));
    }
    this.replaceChildren(group);
    this.onkeydown = event => {
      if (confirm && event.key === "Escape") this.render();
    };
    if (focused) group.querySelector("button:enabled")?.focus({ preventScroll: true });
  }
}

if (document.documentElement.dataset.initialSession === "active" && !dismissed()) {
  customElements.define("abacat-review", ReviewAction);
  expire();
  addEventListener("storage", sync);
  addEventListener("pageshow", sync);
  document.addEventListener("visibilitychange", sync);
}
