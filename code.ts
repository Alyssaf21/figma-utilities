/// <reference types="@figma/plugin-typings" />

figma.showUI(__html__, {
  width: 450,
  height: 500,
  themeColors: true
});

type ActionId =
  | "update-measurements"
  | "reset-text-names"
  | "name-to-content"
  | "style-links"
  | "detach";

figma.ui.onmessage = async (msg) => {
  switch (msg.type) {
    case "run-action":
      await runAction(msg.actionId);
      break;
  }
};

async function runAction(actionId: ActionId) {
  switch (actionId) {
    case "update-measurements":
      figma.notify("Update Measurements");
      break;

    case "reset-text-names":
      resetTextNames();
      figma.notify("Reset text names");
      break;

    case "name-to-content":
      figma.notify("Name to Content");
      setTextContentToLayerName(false);
      break;

    case "style-links":
      figma.notify("Style links");
      styleLinksOnly({ textDecoration: "underline" });
      break;

    case "detach":
      figma.notify("detach");
      detachStylesAndVariables();
      break;
  }
}

function resetTextNames() {
  const textNodes: TextNode[] = [];

  function collectTextNodes(node: SceneNode) {
    if (node.type === "TEXT") { textNodes.push(node); }
    if ("children" in node) { node.children.forEach(collectTextNodes); }
  }

  figma.currentPage.selection.forEach(collectTextNodes);

  for (const node of textNodes) {
    node.autoRename = true;
    if (!node.autoRename) { node.name = ""; } // fallback for text in instances
  }

  figma.notify(`Reset names of ${textNodes.length} text layer(s)`);
}

async function setTextContentToLayerName(reverse: any) {
  const textNodes: TextNode[] = [];

  function collectTextNodes(node: SceneNode) {
    if (node.type === "TEXT") { textNodes.push(node); }
    if ("children" in node) { node.children.forEach(collectTextNodes); }
  }

  figma.currentPage.selection.forEach(collectTextNodes);

  for (const node of textNodes) {
    const fonts = node.getRangeAllFontNames(0, node.characters.length);
    await Promise.all(fonts.map(font => figma.loadFontAsync(font)));
    if (reverse) { node.name = node.characters; }
    else { node.characters = node.name; }
  }

  figma.notify(`Updated content of ${textNodes.length} text layer(s)`);
}

// 📖 Styles links in selected text with variable (if any, defaults to blue) and optional underline (defaults to preserve existing underline style)
// ✅ Quickly apply a link color and underline style to links in text

// styleLinksOnly();
// styleLinksOnly({ colorVariableName: "Link", });
// styleLinksOnly({ colorVariableName: "Annotation Links", textDecoration: "underline" });
// styleLinksOnly({ colorVariableName: "Link", textDecoration: "preserve", });

async function styleLinksOnly(options?: {
  colorVariableName?: string;
  textDecoration?: "underline" | "none" | "preserve";
}) {
  const textDecoration = options?.textDecoration ?? "preserve"; // Defaults to "preserve"
  let variable: Variable | undefined;

  if (options?.colorVariableName) {
    variable = (await figma.variables.getLocalVariablesAsync("COLOR")).find(v => v.name === options.colorVariableName);
  }

  const textNodes: TextNode[] = [];

  function collect(node: SceneNode) {
    if (node.type === "TEXT") { textNodes.push(node); }
    if ("children" in node) { node.children.forEach(collect); }
  }

  figma.currentPage.selection.forEach(collect);

  const linkRegex =
    /(?:https?:\/\/[^\s]+|www\.[^\s]+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi;

  let styledLinks = 0;

  function applyLinkStyle(node: TextNode, start: number, end: number) {
    if (variable) {
      node.setRangeFills(start, end, [
        {
          type: "SOLID",
          color: { r: 0, g: 0, b: 0 },
          boundVariables: { color: { type: "VARIABLE_ALIAS", id: variable.id, }, },
        },
      ]);
    } else { node.setRangeFills(start, end, [{ type: "SOLID", color: { r: 0.04, g: 0.5, b: 0.95, }, },]); }

    switch (textDecoration) {
      case "underline":
        node.setRangeTextDecoration(start, end, "UNDERLINE");
        break;

      case "none":
        node.setRangeTextDecoration(start, end, "NONE");
        break;

      case "preserve": // Do nothing
        break;
    }
  }

  for (const node of textNodes) {
    const fonts = node.getRangeAllFontNames(0, node.characters.length);
    await Promise.all(fonts.map(font => figma.loadFontAsync(font)));

    const text = node.characters;
    let position = 0;

    while (position < text.length) {
      const hyperlink = node.getRangeHyperlink(position, position + 1);

      if (!hyperlink || (typeof hyperlink) == "number") { position++; continue; }

      let end = position + 1;

      while (end < text.length &&
        JSON.stringify(node.getRangeHyperlink(end, end + 1)) === JSON.stringify(hyperlink)) {
        end++;
      }

      applyLinkStyle(node, position, end);

      styledLinks++;
      position = end;
    }

    // Style plain-text URLs/emails
    let match: RegExpExecArray | null;
    linkRegex.lastIndex = 0;
    while ((match = linkRegex.exec(text))) {
      applyLinkStyle(node, match.index, match.index + match[0].length);
      styledLinks++;
    }
    figma.notify(`Styled ${styledLinks} link(s)`);
  }
}

// ============================================================================
// DROP-IN REPLACEMENT for `detachStylesAndVariables` in code.ts
//
// 1. Delete the existing doc comment + `async function detachStylesAndVariables() { ... }`
// 2. Paste everything below in its place.
// 3. In runAction, change the "detach" case to:
//
//      case "detach":
//        await detachStylesAndVariables();
//        break;
//
// No imports/exports (code.ts is a plain script), and every helper is prefixed
// with "detach" so nothing collides with your other actions.
// ============================================================================

interface DetachSummary {
  layers: number;
  styles: number;
  variables: number;
  errors: string[];
}

// Node fields whose bindings live inside paints/effects/grids and need their own API.
const DETACH_SPECIAL_FIELDS = ["fills", "strokes", "effects", "layoutGrids", "componentProperties", "textRangeFills"];

const DETACH_STYLE_PROPS: [string, string][] = [
  ["fillStyleId", "setFillStyleIdAsync"],
  ["strokeStyleId", "setStrokeStyleIdAsync"],
  ["effectStyleId", "setEffectStyleIdAsync"],
  ["gridStyleId", "setGridStyleIdAsync"],
];

function detachFail(summary: DetachSummary, node: SceneNode, what: string, e: unknown) {
  const message = (e && (e as any).message) || String(e);
  summary.errors.push(`[${node.name}] ${what}: ${message}`);
}

// ---------- Variable unbinding helpers ----------

function detachUnbindPaints(paints: any): any[] | null {
  if (!paints || typeof paints === "symbol") return null;
  let changed = false;
  const next = (paints as any[]).map(p => {
    if (p.type === "SOLID" && p.boundVariables && p.boundVariables.color) {
      changed = true;
      return figma.variables.setBoundVariableForPaint(p, "color", null);
    }
    if (
      typeof p.type === "string" &&
      p.type.indexOf("GRADIENT") === 0 &&
      p.gradientStops.some((s: any) => s.boundVariables && Object.keys(s.boundVariables).length > 0)
    ) {
      changed = true;
      return Object.assign({}, p, {
        gradientStops: p.gradientStops.map((s: any) => ({ position: s.position, color: s.color })),
      });
    }
    return p;
  });
  return changed ? next : null;
}

function detachUnbindEffects(effects: any): any[] | null {
  let changed = false;
  const next = (effects as any[]).map(e => {
    if (!e.boundVariables) return e;
    let out = e;
    for (const field of Object.keys(e.boundVariables)) {
      out = figma.variables.setBoundVariableForEffect(out, field as any, null);
      changed = true;
    }
    return out;
  });
  return changed ? next : null;
}

function detachUnbindGrids(grids: any): any[] | null {
  let changed = false;
  const next = (grids as any[]).map(g => {
    if (!g.boundVariables) return g;
    let out = g;
    for (const field of Object.keys(g.boundVariables)) {
      out = figma.variables.setBoundVariableForLayoutGrid(out, field as any, null);
      changed = true;
    }
    return out;
  });
  return changed ? next : null;
}

// ---------- Text ----------

async function detachLoadFonts(node: TextNode) {
  if (node.characters.length === 0) {
    if (node.fontName !== figma.mixed) await figma.loadFontAsync(node.fontName);
    return;
  }
  for (const f of node.getRangeAllFontNames(0, node.characters.length)) await figma.loadFontAsync(f);
}

async function detachTextStyles(summary: DetachSummary, node: TextNode) {
  await detachLoadFonts(node);
  if (node.characters.length === 0) {
    if (typeof node.textStyleId === "string" && node.textStyleId !== "") {
      await node.setTextStyleIdAsync("");
      summary.styles++;
    }
    if (typeof node.fillStyleId === "string" && node.fillStyleId !== "") {
      await node.setFillStyleIdAsync("");
      summary.styles++;
    }
    return;
  }
  // Segments handle both uniform and mixed styling.
  for (const s of node.getStyledTextSegments(["textStyleId", "fillStyleId"])) {
    if (s.textStyleId) {
      await node.setRangeTextStyleIdAsync(s.start, s.end, "");
      summary.styles++;
    }
    if (s.fillStyleId) {
      await node.setRangeFillStyleIdAsync(s.start, s.end, "");
      summary.styles++;
    }
  }
}

async function detachTextVariables(summary: DetachSummary, node: TextNode) {
  if (node.characters.length === 0) return;
  await detachLoadFonts(node);
  let segs: any[];
  try {
    segs = (node as any).getStyledTextSegments(["fills", "boundVariables"]);
  } catch (e) {
    segs = (node as any).getStyledTextSegments(["fills"]);
  }
  for (const s of segs) {
    const next = detachUnbindPaints(s.fills);
    if (next) {
      node.setRangeFills(s.start, s.end, next);
      summary.variables++;
    }
    if (s.boundVariables) {
      for (const field of Object.keys(s.boundVariables)) {
        if (field === "fills") continue;
        try {
          (node as any).setRangeBoundVariable(s.start, s.end, field, null);
          summary.variables++;
        } catch (e) {
          detachFail(summary, node, `text variable "${field}"`, e);
        }
      }
    }
  }
}

// ---------- Per node ----------

async function detachNodeStyles(summary: DetachSummary, node: SceneNode) {
  const n = node as any;
  for (const [prop, setter] of DETACH_STYLE_PROPS) {
    if (node.type === "TEXT" && prop === "fillStyleId") continue; // handled per text range
    if (!(prop in node)) continue;
    const id = n[prop];
    if (typeof id === "string" && id !== "") {
      await n[setter]("");
      summary.styles++;
    }
  }
  if (node.type === "TEXT") await detachTextStyles(summary, node);
}

async function detachNodeVariables(summary: DetachSummary, node: SceneNode) {
  const n = node as any;

  // Simple fields: width, corner radius, spacing, padding, opacity, stroke weight, visibility, etc.
  if (n.boundVariables) {
    for (const field of Object.keys(n.boundVariables)) {
      if (DETACH_SPECIAL_FIELDS.indexOf(field) !== -1) continue;
      try {
        n.setBoundVariable(field, null);
        summary.variables++;
      } catch (e) {
        detachFail(summary, node, `variable "${field}"`, e);
      }
    }
  }

  // Paints, effects and grids: rebuild the array without the bindings and reassign it.
  const lists: [string, (v: any) => any[] | null][] = [
    ["fills", detachUnbindPaints],
    ["strokes", detachUnbindPaints],
    ["effects", detachUnbindEffects],
    ["layoutGrids", detachUnbindGrids],
  ];
  for (const [prop, unbind] of lists) {
    if (!(prop in node) || typeof n[prop] === "symbol") continue;
    try {
      const next = unbind(n[prop]);
      if (next) {
        n[prop] = next;
        summary.variables++;
      }
    } catch (e) {
      detachFail(summary, node, prop, e);
    }
  }

  if (node.type === "TEXT") await detachTextVariables(summary, node);
}

// ---------- Core: usable from any action ----------

async function detachLayers(nodes: readonly SceneNode[]): Promise<DetachSummary> {
  const summary: DetachSummary = { layers: 0, styles: 0, variables: 0, errors: [] };

  // The given layers plus all descendants (including layers inside instances), without duplicates.
  const seen = new Set<string>();
  const all: SceneNode[] = [];
  const add = (n: SceneNode) => {
    if (!seen.has(n.id)) {
      seen.add(n.id);
      all.push(n);
    }
  };
  for (const n of nodes) {
    add(n);
    if ("findAll" in n) n.findAll(() => true).forEach(add);
  }
  summary.layers = all.length;

  for (const node of all) {
    // Styles first: detaching a style can expose variable bindings that were inside it.
    try { await detachNodeStyles(summary, node); } catch (e) { detachFail(summary, node, "styles", e); }
    try { await detachNodeVariables(summary, node); } catch (e) { detachFail(summary, node, "variables", e); }
  }
  return summary;
}

/**
 * Detach all styles and variables from selected layers and all nested descendants.
 *
 * Removes fill, stroke, effect, grid and text styles, plus variables bound to
 * fills, strokes, effects, layout grids, text ranges and simple node fields
 * (size, radius, spacing, padding, opacity, etc.). Values are kept; only the links are removed.
 */
async function detachStylesAndVariables() {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    figma.notify("Select one or more layers.");
    return;
  }

  const result = await detachLayers(selection);
  result.errors.forEach(e => console.error(e));

  figma.notify(
    `Detached ${result.styles} style(s) and ${result.variables} variable(s) from ${result.layers} layer(s)` +
      (result.errors.length ? `, ${result.errors.length} error(s) in console` : "")
  );
}