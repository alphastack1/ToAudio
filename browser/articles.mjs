import { block } from "./pacing.mjs";
const junk =
  /(?:^|[\s_-])(?:ad|ads|advertisement|adslot|sidebar|featured-file-list|sponsored-content|outbrain|taboola|newsletter-signup|email-signup|related-stories|recommended|cookie-banner|social-share|paywall|comments)(?:$|[\s_-])/i;
const leaf = "p,h1,h2,h3,h4,blockquote,figcaption,li,pre,td,th";
export function isPromotionCandidate(s) {
  return (
    s.length <= 240 &&
    (/^(subscribe (now|today|to)|sign up (for|to)|buy now\b|use (coupon|discount|promo) code|sponsored (links|content)[:|])/i.test(
      s,
    ) ||
      /\b(your inbox|delivered to you)\b.{0,70}\b(sign up|subscribe)\b/i.test(
        s,
      ))
  );
}
export function parseArticle(html, origin) {
  const t = document.createElement("template");
  t.innerHTML = html;
  const root = t.content;
  const titleFromMeta =
    root.querySelector('meta[property="og:title"]')?.content ||
    root.querySelector("title")?.textContent;
  let structured;
  for (const s of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(s.textContent),
        entries = Array.isArray(data)
          ? data
          : [data, ...(data["@graph"] || [])];
      structured =
        entries.find((e) => typeof e.articleBody === "string") || structured;
    } catch {}
  }
  root
    .querySelectorAll(
      "script,style,nav,aside,footer,form,iframe,button,dialog,textarea,noscript,template,[hidden],[aria-hidden=true],[role=navigation]",
    )
    .forEach((n) => n.remove());
  for (const n of root.querySelectorAll("[class],[id],[aria-label]")) {
    if (junk.test([n.className, n.id, n.getAttribute("aria-label")].join(" ")))
      n.remove();
  }
  const weight = (n) =>
    [...n.querySelectorAll("p")].reduce(
      (sum, p) => sum + Math.min(p.textContent.length, 800),
      0,
    ) -
    [...n.querySelectorAll("a")].reduce(
      (sum, a) => sum + a.textContent.length * 0.7,
      0,
    );
  const choices = [...root.querySelectorAll("article")];
  const article =
    choices.sort((a, b) => weight(b) - weight(a))[0] ||
    root.querySelector("main,[role=main]") ||
    root;
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const body = article.querySelector(
    '[itemprop="articleBody"],.entry-content,.post-content',
  );
  const main = body?.querySelector("p") ? body : article;
  const title = clean(
    article.querySelector("h1")?.textContent ||
      titleFromMeta ||
      structured?.headline ||
      "Web article",
  );
  for (const table of main.querySelectorAll("table")) {
    const labels = [...table.querySelectorAll("th")].map((node) =>
      clean(node.textContent),
    );
    if (
      labels.length &&
      labels.every((label) =>
        /^(credits?|language|date (added|published)|file (size|format))$/i.test(
          label,
        ),
      )
    )
      table.remove();
  }
  const blocks = [];
  for (const n of main.querySelectorAll(leaf)) {
    if (n.querySelector(leaf)) continue;
    const value = clean(n.textContent);
    if (
      !value ||
      value === title ||
      (/^(news )?media contacts?\b/i.test(value) &&
        /[\w.-]+@[\w.-]+/.test(value)) ||
      /^(advertisement|skip past newsletter promotion|after newsletter promotion|view image in fullscreen|free newsletter\s*\|\s*weekly)$/i.test(
        value,
      )
    )
      continue;
    const role = /^H[1-4]$/.test(n.tagName)
      ? "heading"
      : { FIGCAPTION: "caption", BLOCKQUOTE: "quote", LI: "list" }[n.tagName] ||
        "paragraph";
    blocks.push(block(value, role, origin, role === "heading" ? 0.8 : 0));
  }
  if (!blocks.length && structured?.articleBody)
    blocks.push(
      ...structured.articleBody
        .split(/\n+/)
        .filter(Boolean)
        .map((s) => block(s, "paragraph", origin)),
    );
  if (!blocks.length)
    throw Error(
      "No readable article was found. Save a PDF from the original page or paste its text.",
    );
  const lead = main.querySelector("figure img")?.getAttribute("src");
  const social = root.querySelector('meta[property="og:image"]')?.content;
  const image =
    [lead, social].find((value) =>
      /^data:image\/(?:jpeg|png|webp);base64,/i.test(value || ""),
    ) ||
    social ||
    lead;
  let coverImage = "";
  if (image && image.length < 4_000_000) {
    if (/^data:image\/(?:jpeg|png|webp);base64,/i.test(image))
      coverImage = image;
    else if (/^https?:\/\//i.test(origin)) {
      try {
        const url = new URL(image, origin);
        if (
          url.origin === new URL(origin).origin &&
          !url.username &&
          !url.password
        )
          coverImage = url.href;
      } catch {}
    }
  }
  return {
    title,
    chapters: [{ title, blocks }],
    warnings: [],
    article: true,
    coverImage,
  };
}
export async function fetchArticle(address) {
  const u = new URL(address);
  if (!["https:", "http:"].includes(u.protocol) || u.username || u.password)
    throw Error("Enter a public article address.");
  let r;
  try {
    r = await fetch(u, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(22000),
    });
  } catch {
    throw Error(
      "The browser could not read this site directly. Save the article as HTML or PDF, or paste its text in the Document tab.",
    );
  }
  if (!r.ok)
    throw Error(
      "The publisher returned HTTP " +
        r.status +
        ". Try a saved HTML file or PDF.",
    );
  if (!/html/i.test(r.headers.get("content-type") || ""))
    throw Error("This address did not return an HTML article.");
  return parseArticle(await r.text(), r.url);
}
