/* ============================================================
   IN & OUT PILATES — Gift pass helpers
   Used by index.html (read-only) and admin.html (read + save).
   Stored in the "settings" table under the key "giftPass".
   ============================================================ */
(function () {
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function str(v, d) { return (v == null ? d : String(v)).trim(); }

  function normalize(data) {
    var def = window.GIFTPASS_DEFAULT;
    if (!data || typeof data !== "object") data = def;
    var link = str(data.link, def.link);
    if (!/^https:\/\//i.test(link)) link = def.link;
    return {
      show: data.show !== false,
      heading: str(data.heading, def.heading),
      product: str(data.product, def.product),
      price: str(data.price, def.price),
      details: (Array.isArray(data.details) ? data.details : def.details)
        .map(function (t) { return str(t, ""); }).filter(Boolean),
      note: str(data.note, def.note),
      link: link,
      button: str(data.button, def.button) || def.button
    };
  }

  function html(d) {
    var items = d.details.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("");
    return '<div class="gift-card">' +
      '<span class="gift-eyebrow">IN&amp;OUT PILATES</span>' +
      (d.heading ? '<h2 class="gift-heading">' + esc(d.heading) + "</h2>" : "") +
      (d.product ? '<p class="gift-product">' + esc(d.product) + "</p>" : "") +
      (d.price ? '<p class="gift-price">' + esc(d.price) + "</p>" : "") +
      (items ? '<ul class="gift-list">' + items + "</ul>" : "") +
      (d.note ? '<p class="gift-note">' + esc(d.note) + "</p>" : "") +
      '<a href="' + esc(d.link) + '" target="_blank" rel="noopener" class="btn btn--primary btn--lg">' + esc(d.button) + "</a>" +
      "</div>";
  }

  /* Draw into the homepage section; hides the section when "show" is off. */
  function render(data, sectionEl, boxEl) {
    var d = normalize(data);
    sectionEl.style.display = d.show ? "" : "none";
    if (d.show) boxEl.innerHTML = html(d);
  }

  async function load() {
    if (!window.DB) return normalize(null);
    return normalize(await window.DB.getSetting("giftPass", null));
  }

  async function save(data) {
    if (!window.DB) throw new Error("not-configured");
    return window.DB.setSetting("giftPass", normalize(data));
  }

  window.GiftPass = { normalize: normalize, html: html, render: render, load: load, save: save };
})();
