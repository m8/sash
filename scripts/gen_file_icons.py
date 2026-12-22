"""Builds src/ui/file_icons_seti.ts from VS Code's vs-seti-icon-theme.json and the Seti UI SVGs (both MIT).

Usage: python3 scripts/gen_file_icons.py src/ui/file_icons_seti.ts   (needs `gh`; downloads go to a temp folder)
"""
import json, os, re, subprocess, sys, tempfile
D = os.environ.get("SETI_CACHE") or tempfile.mkdtemp(prefix="seti-")
if not os.path.exists(f"{D}/vs-seti.json"):
    raw = subprocess.run(["gh", "api", "repos/microsoft/vscode/contents/extensions/theme-seti/icons/vs-seti-icon-theme.json",
                          "-H", "Accept: application/vnd.github.raw"], capture_output=True, text=True, check=True).stdout
    open(f"{D}/vs-seti.json", "w").write(raw)
theme = json.load(open(f"{D}/vs-seti.json"))
defs, by_ext, by_name, by_lang = theme["iconDefinitions"], theme["fileExtensions"], theme["fileNames"], theme["languageIds"]

# Extensions of VS Code's built-in languages (its language extensions), for the languages Seti knows.
LANG_EXTS = {
  "typescript": "ts mts cts", "typescriptreact": "tsx", "javascript": "js mjs cjs", "javascriptreact": "jsx",
  "json": "json json5 code-workspace", "jsonc": "jsonc", "jsonl": "jsonl", "markdown": "md markdown mdx mkd",
  "rust": "rs", "python": "py pyi pyw", "c": "c i", "cpp": "cpp cc cxx c++ ino ipp tpp", "cuda-cpp": "cu",
  "go": "go", "html": "html htm xhtml", "css": "css", "scss": "scss", "less": "less",
  "shellscript": "sh bash zsh ksh fish bashrc zshrc profile", "yaml": "yml yaml", "xml": "xml xsd xsl plist",
  "lua": "lua", "java": "java", "ruby": "rb gemspec rake", "php": "php", "perl": "pl pm",
  "swift": "swift", "dart": "dart", "julia": "jl", "sql": "sql", "latex": "tex ltx", "tex": "sty cls bbx cbx",
  "powershell": "ps1 psm1", "bat": "bat cmd", "makefile": "mk", "dotenv": "env", "properties": "properties cfg conf",
  "csharp": "cs", "fsharp": "fs fsx", "clojure": "clj cljs cljc", "objective-c": "m", "objective-cpp": "mm",
  "groovy": "groovy", "kotlin": "kt", "haskell": "hs", "ocaml": "ml", "elixir": "ex", "elm": "elm", "vue": "vue",
  "terraform": "tf", "sass": "sass", "handlebars": "hbs handlebars",
}
LANG_NAMES = {"makefile": "makefile gnumakefile", "dockerfile": "dockerfile containerfile", "ignore": ".gitignore .dockerignore .npmignore .ignore",
              "dockercompose": "docker-compose.yml docker-compose.yaml compose.yml compose.yaml", "dotenv": ".env"}
# Seti's own file names, minus build tools whose names Sash users rarely see.
KEEP_NAME = re.compile(r"^(readme|changelog|changes|version|license|licence|copying|contributing|compiling|todo|tsconfig\.json|vite\.config|cmakelists|pom\.xml|yarn\.|jenkinsfile|procfile|mix|swagger)")
# .cls is LaTeX in Sash's users' folders, not Salesforce; Seti's 3D-model and Godot extras are left out.
SKIP_EXT = {"cls"}

ROLE = {"#519aba": "blue", "#6d8086": "grey", "#8dc149": "green", "#cbcb41": "yellow", "#e37933": "orange",
        "#cc3e44": "red", "#a074c4": "purple", "#f55385": "pink", "#d4d7d6": "white", "#41535b": "ignore", "#4d5a5e": "ignore"}

NUM = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")
ARITY = {"m": 2, "l": 2, "h": 1, "v": 1, "c": 6, "s": 4, "q": 4, "t": 2, "a": 7, "z": 0}

def fmt(x):
    t = f"{x:.1f}".rstrip("0").rstrip(".")
    t = "0" if t in ("-0", "") else t
    return t.replace("0.", ".", 1) if t.startswith(("0.", "-0.")) else t

def round_path(d):
    """Rounds the numbers of SVG path data to one decimal. Arc flags stay as they are, with spaces around them."""
    out, i, cmd, args = [], 0, None, []
    def flush():
        toks = [a if (cmd.lower() == "a" and k % 7 in (3, 4)) else fmt(float(a)) for k, a in enumerate(args)]
        text = ""
        for k, t in enumerate(toks):
            flag = cmd.lower() == "a" and k % 7 in (3, 4)
            prev_flag = cmd.lower() == "a" and (k - 1) % 7 in (3, 4)
            if k and (flag or prev_flag or not (t.startswith("-") or (t.startswith(".") and "." in toks[k - 1]))):
                text += " "
            text += t
        out.append(cmd + text)
    while i < len(d):
        ch = d[i]
        if ch.isalpha() and ch not in "eE":
            if cmd is not None: flush()
            cmd, args, i = ch, [], i + 1
        elif ch in " ,\t\n\r":
            i += 1
        elif cmd.lower() == "a" and len(args) % 7 in (3, 4):
            args.append(ch); i += 1  # a flag is one character
        else:
            m = NUM.match(d, i); args.append(m.group(0)); i = m.end()
    if cmd is not None: flush()
    return "".join(out)

def glyph_of(icon_id):  # "_typescript_1" -> "typescript"; "_go2" -> "go2"; "_R" -> "R"
    return re.sub(r"_\d+$", "", icon_id[1:])

ext_map, name_map = {}, {}
for lang, exts in LANG_EXTS.items():
    if lang in by_lang:
        for e in exts.split(): ext_map[e] = by_lang[lang]
for e, icon in by_ext.items():
    if e not in SKIP_EXT: ext_map[e] = icon  # an extension rule beats the language, as in VS Code
for lang, names in LANG_NAMES.items():
    if lang in by_lang:
        for n in names.split(): name_map[n] = by_lang[lang]
for n, icon in by_name.items():
    if KEEP_NAME.match(n): name_map[n] = icon

# Glyphs for file types people meet often. Others get the default icon, to keep Sash small.
KEEP_GLYPHS = set("""typescript javascript react json markdown rust python c cpp cu asm go2 html css sass less shell yml xml
config default lua java ruby php perl swift dart julia db tex windows powershell makefile docker git info license clock
tsconfig vite image svg pdf font audio video zip csv xls word notebook lock zig vue svelte terraform kotlin haskell ocaml
elixir elm clojure c-sharp f-sharp npm yarn graphql wasm R todo""".split())
ext_map = {e: i for e, i in ext_map.items() if glyph_of(i) in KEEP_GLYPHS}
name_map = {n: i for n, i in name_map.items() if glyph_of(i) in KEEP_GLYPHS}
used = sorted({glyph_of(i) for i in list(ext_map.values()) + list(name_map.values())} | {"default"})
os.makedirs(f"{D}/svg", exist_ok=True)
paths = {}
for g in used:
    f = f"{D}/svg/{g}.svg"
    if not os.path.exists(f):
        r = subprocess.run(["gh", "api", f"repos/jesseweed/seti-ui/contents/icons/{g}.svg", "-H", "Accept: application/vnd.github.raw"], capture_output=True, text=True)
        if r.returncode or "<svg" not in r.stdout:
            print("missing glyph", g, file=sys.stderr); continue
        open(f, "w").write(r.stdout)
    svg = open(f).read()
    head = re.search(r"<svg[^>]*>", svg).group(0)
    vb = re.search(r'viewBox="([^"]+)"', head)
    if vb: box = re.sub(r"\s+", " ", vb.group(1).replace(",", " ")).strip()
    else:
        w, hh = re.search(r'width="([\d.]+)', head).group(1), re.search(r'height="([\d.]+)', head).group(1)
        box = f"0 0 {w} {hh}"
    inner = re.sub(r"^.*?<svg[^>]*>|</svg>\s*$", "", svg.strip(), flags=re.S)
    # A <use> of a shape in <defs> becomes the shape itself; gradients and the rest of <defs> go.
    defs_src = " ".join(re.findall(r"<defs>(.*?)</defs>", inner, flags=re.S))
    def use(m):
        ref = re.search(r'href="#([^"]+)"', m.group(0)).group(1)
        el = re.search(r'<(\w+)[^>]*\sid="%s"[^>]*/>' % re.escape(ref), defs_src)
        return el.group(0) if el else ""
    inner = re.sub(r"<use[^>]*/>", use, inner)
    inner = re.sub(r"<defs>.*?</defs>|<title>.*?</title>|<!--.*?-->|<(linear|radial)Gradient.*?</(linear|radial)Gradient>|<style[^>]*>.*?</style>", "", inner, flags=re.S)
    inner = re.sub(r'\s(font-[a-z]+|letter-spacing|word-spacing|xml:space)="[^"]*"', "", inner)
    inner = re.sub(r'\s(fill|stroke|style|class|id|fill-rule|clip-rule|opacity|fill-opacity)="[^"]*"', "", inner)
    inner = re.sub(r"\s+", " ", inner).replace("> <", "><").strip()
    assert not re.search(r"<(use|image|text|linearGradient)", inner), (g, inner[:200])
    # One decimal is plenty for a 20 px icon. Path data is parsed, because arc flags may touch the next number.
    inner = re.sub(r'\sd="([^"]+)"', lambda m: f' d="{round_path(m.group(1))}"', inner)
    inner = re.sub(r'\s(cx|cy|r|x|y|width|height|rx|ry)="([^"]+)"', lambda m: f' {m.group(1)}="{fmt(float(m.group(2))) if NUM.fullmatch(m.group(2)) else m.group(2)}"', inner)
    paths[g] = [box, inner]

def entry(icon_id):
    g = glyph_of(icon_id)
    if g not in paths: return None
    color = defs[icon_id].get("fontColor", "#d4d7d6").lower()
    return [g, ROLE[color]]

exts = {e: entry(i) for e, i in sorted(ext_map.items()) if entry(i)}
names = {n: entry(i) for n, i in sorted(name_map.items()) if entry(i)}
default = entry(theme["file"])
out = f"""// Generated by scripts/gen_file_icons.py from VS Code's Seti icon theme (extensions/theme-seti, MIT) and the Seti UI icons
// (github.com/jesseweed/seti-ui, MIT, (c) 2014 Jesse Weed). See THIRD-PARTY-NOTICES.md. Do not edit by hand.

/** Seti glyphs: [viewBox, SVG shapes without colors]. */
export const SETI_GLYPHS: Record<string, [string, string]> = {json.dumps(paths, indent=2)};

/** Icon and color role of a file name (lower case), as VS Code's Seti theme gives it. */
export const SETI_NAMES: Record<string, [string, string]> = {json.dumps(names, separators=(',', ':'))};

/** Icon and color role of a file extension (lower case, without the dot; also "test.ts" and the like). */
export const SETI_EXTENSIONS: Record<string, [string, string]> = {json.dumps(exts, separators=(',', ':'))};

export const SETI_DEFAULT: [string, string] = {json.dumps(default)};
"""
open(sys.argv[1], "w").write(out)
print(len(paths), "glyphs,", len(exts), "extensions,", len(names), "names,", len(out), "bytes; roles", sorted({v[1] for v in list(exts.values()) + list(names.values())}))
