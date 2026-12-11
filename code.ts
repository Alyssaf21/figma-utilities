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

/**
 * Detach all styles and variables from selected layers
 * and all nested descendants.
 *
 * Removes:
 * - Fill styles
 * - Stroke styles
 * - Effect styles
 * - Grid styles
 * - Text styles
 * - Fill/stroke/effect variables
 * - Text variables
 * - Bound variables on nodes
 */

async function detachStylesAndVariables() {
  const selection = figma.currentPage.selection;

  if (selection.length === 0) {
    figma.notify("Select one or more layers.");
    return;
  }

  let processed = 0;

  async function clearNode(node: SceneNode) {
    // Paint Variables + Paint Styles
    if ("fills" in node) {
      try {
        if (Array.isArray(node.fills)) {
          node.fills = node.fills.map(fill => {
            if (
              fill.type === "SOLID" ||
              fill.type === "GRADIENT_LINEAR" ||
              fill.type === "GRADIENT_RADIAL" ||
              fill.type === "GRADIENT_ANGULAR" ||
              fill.type === "GRADIENT_DIAMOND" ||
              fill.type === "IMAGE"
            ) {
              const clone = { ...fill };
              delete (clone as any).boundVariables;
              return clone;
            }

            return fill;
          });
        }

        if ("fillStyleId" in node) { node.fillStyleId = ""; }
      } catch { }
    }

    // Stroke Variables + Stroke Styles
    if ("strokes" in node) {
      try {
        if (Array.isArray(node.strokes)) {
          node.strokes = node.strokes.map(stroke => {
            const clone = { ...stroke };
            delete (clone as any).boundVariables;
            return clone;
          });
        }

        if ("strokeStyleId" in node) { node.strokeStyleId = ""; }
      } catch { }
    }

    // Effect Variables + Effect Styles
    if ("effects" in node) {
      try {
        if (Array.isArray(node.effects)) {
          node.effects = node.effects.map(effect => {
            const clone = { ...effect };
            delete (clone as any).boundVariables;
            return clone;
          });
        }

        if ("effectStyleId" in node) { node.effectStyleId = ""; }
      } catch { }
    }

    // Grid Styles
    if (
      node.type === "FRAME" ||
      node.type === "COMPONENT" ||
      node.type === "COMPONENT_SET"
    ) { try { node.gridStyleId = ""; } catch { } }

    // Node-level Variables
    try {
      if ("boundVariables" in node) { (node as any).boundVariables = {}; }
    } catch { }

    // Text Styles + Text Variables
    if (node.type === "TEXT") {
      try {
        if (node.characters.length > 0) {
          console.log("Trying Text");

          const fonts = node.getRangeAllFontNames(0, node.characters.length);
          await Promise.all(fonts.map(font => figma.loadFontAsync(font)));

          node.setTextStyleIdAsync("");
          console.log("Style ID: " + node.textStyleId.toString());

          try { (node as any).boundVariables = {}; } catch { }
        }
      } catch { console.log("Could not detach text style on text layer: " + node.characters); }
    }

    processed++;

    if ("children" in node) { node.children.forEach(child => clearNode(child)); }
  }

  for (const node of selection) { await clearNode(node); }

  figma.notify(`Detached styles and variables from ${processed} layer(s)`);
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