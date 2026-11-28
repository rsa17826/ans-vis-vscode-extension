const vscode = require("vscode")

// \e  \x1b  \033  \u001b  real ESC char  ESC  ␛   followed by [params m
const SEQ =
  /(?:\\e|\\x1[bB]|\\0?33|\\u001[bB]|\x1b|ESC|\u241b)\[([0-9;]*)m/g

const BASIC = [
  "#000000",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
]
const BRIGHT = [
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#ffffff",
]

function color256(n) {
  if (n < 8) return BASIC[n]
  if (n < 16) return BRIGHT[n - 8]
  if (n < 232) {
    const i = n - 16
    const lvl = (v) => (v === 0 ? 0 : 55 + v * 40)
    return rgb(
      lvl(Math.floor(i / 36)),
      lvl(Math.floor(i / 6) % 6),
      lvl(i % 6),
    )
  }
  const g = 8 + (n - 232) * 10
  return rgb(g, g, g)
}

function rgb(r, g, b) {
  const h = (v) =>
    Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")
  return `#${h(r)}${h(g)}${h(b)}`
}

function freshState() {
  return {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    strike: false,
  }
}

function applySgr(state, paramStr) {
  const p =
    paramStr === "" ?
      [0]
    : paramStr.split(";").map((s) => (s === "" ? 0 : Number(s)))
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    if (c === 0) Object.assign(state, freshState())
    else if (c === 1) state.bold = true
    else if (c === 2) state.dim = true
    else if (c === 3) state.italic = true
    else if (c === 4) state.underline = true
    else if (c === 9) state.strike = true
    else if (c === 22) {
      state.bold = false
      state.dim = false
    } else if (c === 23) state.italic = false
    else if (c === 24) state.underline = false
    else if (c === 29) state.strike = false
    else if (c >= 30 && c <= 37) state.fg = BASIC[c - 30]
    else if (c === 39) state.fg = null
    else if (c >= 40 && c <= 47) state.bg = BASIC[c - 40]
    else if (c === 49) state.bg = null
    else if (c >= 90 && c <= 97) state.fg = BRIGHT[c - 90]
    else if (c >= 100 && c <= 107) state.bg = BRIGHT[c - 100]
    else if (c === 38 || c === 48) {
      const key = c === 38 ? "fg" : "bg"
      if (p[i + 1] === 5) {
        state[key] = color256(p[i + 2])
        i += 2
      } else if (p[i + 1] === 2) {
        state[key] = rgb(p[i + 2], p[i + 3], p[i + 4])
        i += 4
      }
    }
    // other SGR codes (blink, inverse, fonts...) have no text-decoration equivalent and are ignored
  }
}

function isPlain(s) {
  return (
    !s.fg &&
    !s.bg &&
    !s.bold &&
    !s.dim &&
    !s.italic &&
    !s.underline &&
    !s.strike
  )
}

function styleKey(s) {
  return [
    s.fg,
    s.bg,
    +s.bold,
    +s.dim,
    +s.italic,
    +s.underline,
    +s.strike,
  ].join("|")
}

function renderOptions(s) {
  const o = {}
  if (s.fg) o.color = s.fg
  if (s.bg) o.backgroundColor = s.bg
  if (s.bold) o.fontWeight = "bold"
  if (s.italic) o.fontStyle = "italic"
  const deco = []
  if (s.underline) deco.push("underline")
  if (s.strike) deco.push("line-through")
  if (deco.length) o.textDecoration = deco.join(" ")
  if (s.dim) o.opacity = "0.6"
  return o
}

const types = new Map() // styleKey -> TextEditorDecorationType
const markerTypes = {
  dim: vscode.window.createTextEditorDecorationType({
    opacity: "0.35",
  }),
  hide: vscode.window.createTextEditorDecorationType({
    opacity: "0",
    letterSpacing: "-1em",
  }),
}
const appliedKeys = new Map() // editor -> Set<styleKey>

function typeFor(key, state) {
  if (!types.has(key))
    types.set(
      key,
      vscode.window.createTextEditorDecorationType(
        renderOptions(state),
      ),
    )
  return types.get(key)
}

function compute(doc, resetAtEol) {
  const segments = new Map() // key -> { state, ranges }
  const markers = []
  let state = freshState()

  const emit = (line, a, b) => {
    if (b <= a || isPlain(state)) return
    const key = styleKey(state)
    if (!segments.has(key))
      segments.set(key, { state: { ...state }, ranges: [] })
    segments.get(key).ranges.push(new vscode.Range(line, a, line, b))
  }

  for (let ln = 0; ln < doc.lineCount; ln++) {
    const text = doc.lineAt(ln).text
    if (resetAtEol) state = freshState()
    let segStart = 0
    SEQ.lastIndex = 0
    let m
    while ((m = SEQ.exec(text)) !== null) {
      emit(ln, segStart, m.index)
      markers.push(
        new vscode.Range(ln, m.index, ln, m.index + m[0].length),
      )
      applySgr(state, m[1])
      segStart = m.index + m[0].length
    }
    emit(ln, segStart, text.length)
  }
  return { segments, markers }
}

function clear(editor) {
  const prev = appliedKeys.get(editor)
  if (prev)
    for (const key of prev) editor.setDecorations(types.get(key), [])
  editor.setDecorations(markerTypes.dim, [])
  editor.setDecorations(markerTypes.hide, [])
  appliedKeys.delete(editor)
}

function update(editor) {
  const cfg = vscode.workspace.getConfiguration("ansiColors")
  const langs = cfg.get("languages")
  const enabled = cfg.get("enabled")
  if (
    !enabled ||
    (langs.length > 0 && !langs.includes(editor.document.languageId))
  ) {
    clear(editor)
    return
  }

  const { segments, markers } = compute(
    editor.document,
    cfg.get("resetAtEndOfLine"),
  )

  const prev = appliedKeys.get(editor)
  if (prev)
    for (const key of prev)
      if (!segments.has(key))
        editor.setDecorations(types.get(key), [])
  for (const [key, { state, ranges }] of segments)
    editor.setDecorations(typeFor(key, state), ranges)
  appliedKeys.set(editor, new Set(segments.keys()))

  const display = cfg.get("sequenceDisplay")
  editor.setDecorations(
    markerTypes.dim,
    display === "dim" ? markers : [],
  )
  editor.setDecorations(
    markerTypes.hide,
    display === "hide" ? markers : [],
  )
}

function activate(context) {
  let timer
  const updateAll = () =>
    vscode.window.visibleTextEditors.forEach(update)
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(updateAll, 80)
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(schedule),
    vscode.window.onDidChangeVisibleTextEditors(schedule),
    vscode.window.onDidChangeActiveTextEditor(schedule),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("ansiColors")) updateAll()
    }),
    vscode.commands.registerCommand("ansiColors.toggle", async () => {
      const cfg = vscode.workspace.getConfiguration("ansiColors")
      await cfg.update(
        "enabled",
        !cfg.get("enabled"),
        vscode.ConfigurationTarget.Global,
      )
    }),
    {
      dispose: () => {
        for (const t of types.values()) t.dispose()
        Object.values(markerTypes).forEach((t) => t.dispose())
      },
    },
  )

  updateAll()
}

function deactivate() {}

module.exports = { activate, deactivate }
