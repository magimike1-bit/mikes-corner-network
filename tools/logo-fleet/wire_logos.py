#!/usr/bin/env python3
"""Wire .brand-logo header img + favicon pair into every page of the 10 chunk sites.
Applied to ~/workspace/sites/<site> and (where present) ~/workspace/sites/github-network/<site>.
Prefix per page is derived from that page's own stylesheet href so relative and
root-relative sites both resolve correctly. Idempotent: pages already referencing
logo.svg are skipped.
"""
import pathlib, re, sys

SITES = ["car-cost","career-specialization","christmas-gift-guide-2026","cranky-teenager",
         "crypto-investing","crypto-mining","cupboard-meals","dad-jokes","data-management",
         "dealing-with-four-kids"]
ROOTS = [pathlib.Path.home()/"workspace/sites", pathlib.Path.home()/"workspace/sites/github-network"]
CSS_RULE = """
.brand-logo {
  width: 36px; height: 36px;
  border-radius: 8px;
  vertical-align: -10px;
  margin-right: .5rem;
}
"""
IMG = '<img class="brand-logo" src="{p}logo.svg" alt="" width="36" height="36">'
FAV = '<link rel="icon" href="{p}logo.svg" type="image/svg+xml">\n{ind}<link rel="icon" href="{p}logo-300.png" type="image/png">'

brand_re = re.compile(r'(<a\s+class="brand[^"]*"[^>]*>)(.*?)(</a>)', re.S)
mark_re = re.compile(r'<span class="brand-mark"[^>]*>.*?</span>', re.S)
css_re = re.compile(r'href="([^"]*style\.css)"')
charset_re = re.compile(r'^([ \t]*)<meta charset[^>]*>.*$', re.M)
head_re = re.compile(r'^([ \t]*)<head[^>]*>.*$', re.M)

grand = {}
for root in ROOTS:
    for site in SITES:
        d = root / site
        if not d.is_dir():
            continue
        stats = {"pages": 0, "wired": 0, "already": 0, "no_brand": [], "no_head": [], "fav_existing": 0}
        for f in sorted(d.rglob("*.html")):
            if "repurposed" in f.parts:
                continue
            stats["pages"] += 1
            t = f.read_text(errors="ignore")
            if "logo.svg" in t:
                stats["already"] += 1
                continue
            # prefix from stylesheet href, else brand href, else depth
            m = css_re.search(t)
            if m:
                prefix = m.group(1)[: -len("style.css")]
            else:
                depth = len(f.relative_to(d).parts) - 1
                prefix = "../" * depth
            changed = False
            # favicon pair
            if 'rel="icon"' not in t:
                mc = charset_re.search(t)
                mh = head_re.search(t)
                if mc:
                    ind = mc.group(1)
                    t = t[: mc.end()] + "\n" + ind + FAV.format(p=prefix, ind=ind) + t[mc.end():]
                    changed = True
                elif mh:
                    ind = mh.group(1)
                    t = t[: mh.end()] + "\n" + ind + "  " + FAV.format(p=prefix, ind=ind + "  ") + t[mh.end():]
                    changed = True
                else:
                    stats["no_head"].append(str(f.relative_to(d)))
            else:
                stats["fav_existing"] += 1
            # brand img
            bm = brand_re.search(t)
            if bm:
                inner = bm.group(2)
                img = IMG.format(p=prefix)
                if mark_re.search(inner):
                    inner2 = mark_re.sub(img, inner, count=1)
                else:
                    sep = "" if (not inner or inner[0].isspace() or inner[0] == "<") else " "
                    inner2 = img + sep + inner
                t = t[: bm.start()] + bm.group(1) + inner2 + bm.group(3) + t[bm.end():]
                changed = True
            else:
                stats["no_brand"].append(str(f.relative_to(d)))
            if changed:
                f.write_text(t)
                stats["wired"] += 1
        # CSS rule
        cssf = d / "style.css"
        css_note = "no style.css"
        if cssf.exists():
            ct = cssf.read_text(errors="ignore")
            if ".brand-logo" not in ct:
                cssf.write_text(ct.rstrip("\n") + "\n" + CSS_RULE)
                css_note = "rule appended"
            else:
                css_note = "rule already present"
        stats["css"] = css_note
        grand[f"{root.name}/{site}"] = stats
        print(f"{root.name}/{site}: pages={stats['pages']} wired={stats['wired']} already={stats['already']} "
              f"fav_existing={stats['fav_existing']} no_brand={len(stats['no_brand'])} no_head={len(stats['no_head'])} css={css_note}")
        for x in stats["no_brand"][:5]:
            print(f"    no-brand: {x}")
        for x in stats["no_head"][:5]:
            print(f"    no-head: {x}")
print("TOTAL wired:", sum(s["wired"] for s in grand.values()), "| already:", sum(s["already"] for s in grand.values()),
      "| no_brand pages:", sum(len(s["no_brand"]) for s in grand.values()))
