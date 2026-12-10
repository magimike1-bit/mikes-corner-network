#!/usr/bin/env python3
"""NET-LOGO-FLEET chunk: generate fleet-style logo.svg for 10 sites + render logo-300.png.
Fleet style (site-builder SS5 + BC LS Retail Tips precedent): 512x512 viewBox,
rounded square (rx=96), linear gradient in the site accent, cream pictogram mark.
"""
import colorsys, pathlib, sys
sys.path.insert(0, "/tmp/logovenv/lib/python3.12/site-packages")
import cairosvg

SITES_ROOT = pathlib.Path.home() / "workspace/sites"
GH_ROOT = SITES_ROOT / "github-network"
BRAND_ROOT = pathlib.Path.home() / "workspace/brand"
CREAM = "#fdf6ec"
GOLD = "#ffd166"

def darken(hexcolor, f=0.60):
    h = hexcolor.lstrip("#")
    r, g, b = (int(h[i:i+2], 16) for i in (0, 2, 4))
    r, g, b = (max(0, min(255, round(c * f))) for c in (r, g, b))
    return f"#{r:02x}{g:02x}{b:02x}"

def svg(accent, label, mark):
    dark = darken(accent)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="{label}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{accent}"/>
      <stop offset="1" stop-color="{dark}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="96" fill="url(#bg)"/>
{mark}
</svg>
'''

MARKS = {
"car-cost": ("#c2410c", "True Cost of a Car logo: a car with a dollar coin", f'''
  <circle cx="388" cy="118" r="54" fill="{GOLD}" stroke="#7c2d12" stroke-width="8"/>
  <text x="388" y="140" font-size="66" font-weight="800" text-anchor="middle" fill="#7c2d12" font-family="Arial, Helvetica, sans-serif">$</text>
  <path d="M84 330 L92 262 Q94 246 110 242 L150 232 L184 176 Q190 164 206 164 L306 164 Q320 164 328 176 L360 232 L402 242 Q418 246 420 262 L428 330 Q428 344 414 344 L98 344 Q84 344 84 330 Z" fill="{CREAM}"/>
  <path d="M196 182 L234 182 L234 226 L174 226 Z" fill="#7c2d12"/>
  <path d="M250 182 L294 182 Q304 182 310 192 L336 226 L250 226 Z" fill="#7c2d12"/>
  <circle cx="152" cy="344" r="31" fill="#7c2d12"/>
  <circle cx="152" cy="344" r="13" fill="{CREAM}"/>
  <circle cx="360" cy="344" r="31" fill="#7c2d12"/>
  <circle cx="360" cy="344" r="13" fill="{CREAM}"/>'''),
"career-specialization": ("#0f7a5c", "Career Specialization logo: a target with an arrow in the centre", f'''
  <circle cx="246" cy="266" r="122" fill="none" stroke="{CREAM}" stroke-width="34"/>
  <circle cx="246" cy="266" r="64" fill="none" stroke="{CREAM}" stroke-width="28" opacity="0.8"/>
  <path d="M356 156 L268 244" stroke="{GOLD}" stroke-width="30" stroke-linecap="round"/>
  <path d="M356 156 L302 162 M356 156 L350 210" stroke="{GOLD}" stroke-width="24" stroke-linecap="round" fill="none"/>
  <circle cx="246" cy="266" r="21" fill="{GOLD}"/>'''),
"christmas-gift-guide-2026": ("#b91c1c", "Christmas Gift Guide 2026 logo: a gift box with a gold bow", '''
  <ellipse cx="212" cy="126" rx="54" ry="30" transform="rotate(-24 212 126)" fill="none" stroke="#d4a017" stroke-width="21"/>
  <ellipse cx="300" cy="126" rx="54" ry="30" transform="rotate(24 300 126)" fill="none" stroke="#d4a017" stroke-width="21"/>
  <rect x="96" y="168" width="320" height="64" rx="14" fill="#fdf6ec"/>
  <rect x="116" y="232" width="280" height="180" rx="14" fill="#fdf6ec"/>
  <rect x="232" y="168" width="48" height="244" fill="#d4a017"/>'''),
"cranky-teenager": ("#e2572b", "Dealing With a Cranky Teenager logo: a speech bubble with a lightning bolt", f'''
  <rect x="92" y="104" width="328" height="242" rx="48" fill="{CREAM}"/>
  <path d="M168 346 L146 434 L252 346 Z" fill="{CREAM}"/>
  <polygon points="272,140 192,276 242,276 218,338 312,208 260,208" fill="#9a3412"/>'''),
"crypto-investing": ("#5b3df5", "Crypto Investing logo: a coin with a rising chart line", f'''
  <circle cx="256" cy="256" r="142" fill="none" stroke="{CREAM}" stroke-width="30"/>
  <circle cx="256" cy="256" r="106" fill="none" stroke="{CREAM}" stroke-width="7" opacity="0.55"/>
  <polyline points="178,310 234,254 270,284 338,198" fill="none" stroke="{GOLD}" stroke-width="27" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M338 198 L302 196 M338 198 L336 162" stroke="{GOLD}" stroke-width="23" stroke-linecap="round" fill="none"/>'''),
"crypto-mining": ("#b45309", "Crypto Mining Guide logo: a pickaxe over gold nuggets", f'''
  <rect x="238" y="168" width="36" height="234" rx="18" transform="rotate(13 256 168)" fill="#6b3410"/>
  <path d="M100 254 Q256 56 412 254 Q256 150 100 254 Z" fill="{CREAM}"/>
  <path d="M112 388 L154 342 L194 388 L172 416 L134 416 Z" fill="{GOLD}"/>
  <path d="M330 396 L360 362 L392 396 L376 416 L344 416 Z" fill="{GOLD}" opacity="0.85"/>'''),
"cupboard-meals": ("#b45309", "Cupboard Meals logo: a cooking pot with steam", f'''
  <path d="M202 158 q18-28 0-54 q-18-26 0-52" fill="none" stroke="{CREAM}" stroke-width="17" stroke-linecap="round" opacity="0.85"/>
  <path d="M292 158 q18-28 0-54 q-18-26 0-52" fill="none" stroke="{CREAM}" stroke-width="17" stroke-linecap="round" opacity="0.85"/>
  <circle cx="256" cy="184" r="17" fill="{CREAM}"/>
  <rect x="138" y="198" width="236" height="27" rx="13" fill="{CREAM}"/>
  <path d="M126 225 L386 225 L364 372 Q361 396 336 396 L176 396 Q151 396 148 372 Z" fill="{CREAM}"/>
  <path d="M126 252 q-36 12-31 48" fill="none" stroke="{CREAM}" stroke-width="17" stroke-linecap="round"/>
  <path d="M386 252 q36 12 31 48" fill="none" stroke="{CREAM}" stroke-width="17" stroke-linecap="round"/>
  <rect x="176" y="292" width="160" height="19" rx="9" fill="#92400e" opacity="0.35"/>'''),
"dad-jokes": ("#c2410c", "Dad Jokes Vault logo: a laughing face", f'''
  <circle cx="256" cy="256" r="142" fill="{GOLD}"/>
  <path d="M168 228 q26-28 52 0" fill="none" stroke="#7c2d12" stroke-width="17" stroke-linecap="round"/>
  <path d="M292 228 q26-28 52 0" fill="none" stroke="#7c2d12" stroke-width="17" stroke-linecap="round"/>
  <path d="M172 288 q84 88 168 0 q-16 70-84 70 q-68 0-84-70 Z" fill="#7c2d12"/>
  <path d="M214 332 q42 24 84 0 q-12 22-42 22 q-30 0-42-22 Z" fill="#e2572b"/>'''),
"data-management": ("#1b6e8f", "Data Management Basics logo: a database cylinder", f'''
  <path d="M126 168 L126 340 Q126 386 256 386 Q386 386 386 340 L386 168 Q386 214 256 214 Q126 214 126 168 Z" fill="{CREAM}"/>
  <path d="M126 254 Q256 298 386 254" fill="none" stroke="#155a75" stroke-width="15" opacity="0.4"/>
  <path d="M126 312 Q256 356 386 312" fill="none" stroke="#155a75" stroke-width="15" opacity="0.4"/>
  <ellipse cx="256" cy="168" rx="130" ry="46" fill="#dceefb"/>'''),
"dealing-with-four-kids": ("#a34d2a", "Life With Four Kids logo: two adults and two children standing together", f'''
  <circle cx="118" cy="194" r="32" fill="{CREAM}"/>
  <path d="M76 396 L76 262 Q76 220 118 220 Q160 220 160 262 L160 396 Z" fill="{CREAM}"/>
  <circle cx="208" cy="254" r="26" fill="{GOLD}"/>
  <path d="M174 396 L174 308 Q174 274 208 274 Q242 274 242 308 L242 396 Z" fill="{GOLD}"/>
  <circle cx="298" cy="194" r="32" fill="{CREAM}"/>
  <path d="M256 396 L256 262 Q256 220 298 220 Q340 220 340 262 L340 396 Z" fill="{CREAM}"/>
  <circle cx="388" cy="254" r="26" fill="{GOLD}"/>
  <path d="M354 396 L354 308 Q354 274 388 274 Q422 274 422 308 L422 396 Z" fill="{GOLD}"/>
  <rect x="66" y="396" width="380" height="14" rx="7" fill="{CREAM}" opacity="0.5"/>'''),
}

for site, (accent, label, mark) in MARKS.items():
    content = svg(accent, label, mark)
    targets = [SITES_ROOT / site, BRAND_ROOT / site]
    gh = GH_ROOT / site
    if gh.is_dir():
        targets.append(gh)
    for t in targets:
        t.mkdir(parents=True, exist_ok=True)
        (t / "logo.svg").write_text(content)
        cairosvg.svg2png(bytestring=content.encode(), write_to=str(t / "logo-300.png"),
                         output_width=300, output_height=300)
    print(f"{site}: wrote logo.svg + logo-300.png to {[str(t) for t in targets]}")
print("done")
