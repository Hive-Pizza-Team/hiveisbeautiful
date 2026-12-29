export function clamp(num, min, max) {
  return num <= min ? min : num >= max ? max : num;
}

export function bubbleRadius(label) {
  return clamp(String(label ?? "").length * 6.25, 20, 40);
}

export function findAppIdFromHESymbol(data, symbol) {
  for (const [appId, appData] of Object.entries(data)) {
    if (appData.hiveEngineSymbols) {
      if (appData.hiveEngineSymbols.includes(symbol)) {
        console.debug("from HE symbol appId", appId);
        return appId;
      }
    }
  }
}

export function findAppId(data, operation) {
  const opname = operation[0];

  var json = operation[1].json_metadata;
  if (json) {
    var json = JSON.parse(json);
  }

  if (json && json.app) {
    var app = json.app;

    if (typeof app === "string") {
      app = app.split("/")[0];
      app = app.split("-mobile-")[0]; // liketu-mobile-1.0.0-2d3f547
    } else if (app.name) {
      app = app.name;
    }
  }
  if (app) {
    console.debug("JSON app name", app);
  }

  if (app) {
    for (const [appId, appData] of Object.entries(data)) {
      if (appData.appNames) {
        for (const appName of appData.appNames) {
          if (appName.startsWith(app.toLowerCase())) {
            console.debug("appId", appId);
            return appId;
          }
        }
      }
    }
    console.warn("Did not find app in registry: ", app);
  }

  if (opname == "custom_json") {
    var id = operation[1].id;

    for (const [appId, app] of Object.entries(data)) {
      if (app.customJsonPrefixes) {
        for (const prefix of app.customJsonPrefixes) {
          if (id.startsWith(prefix)) {
            console.debug("appId", appId);
            return appId;
          }
        }
      }
    }
  }
  return null;
}

export function getLabel(data, operation) {
  var opname = operation[0];

  if (opname == "comment") {
    const appId = findAppId(data, operation);
    if (appId && !Object.keys(data[appId]).includes("label")) {
      console.log(appId, "missing label");
    }
    if (appId && data[appId].label) {
      console.debug("app data", data[appId]);
      return data[appId].label;
    } else {
      console.debug("Using opname as label");
      return opname.charAt(0).toUpperCase() + opname.slice(1);
    }
  } else if (opname == "custom_json") {
    var id = operation[1].id;

    var json = operation[1].json;

    var app = json.app;
    if (typeof app === "string") {
      app = app.split("/")[0];
      app = app.split("-mobile-")[0]; // liketu-mobile-1.0.0-2d3f547
    }
    if (typeof app === "object" && Object.keys(app).includes("name")) {
      app = app.name;
    }

    if (app) {
      for (const appData of Object.values(data)) {
        if (appData.appNames) {
          for (const appName of appData.appNames) {
            if (appName.startsWith(app)) {
              console.debug("Labeled by app name:", appData.label);
              return appData.label;
            }
          }
        }
      }
    }

    for (const appData of Object.values(data)) {
      if (appData.customJsonPrefixes) {
        for (const prefix of appData.customJsonPrefixes) {
          if (id.startsWith(prefix)) {
            return appData.label;
          }
        }
      }
    }

    if (id == "notify") {
      return "Notify";
    } else if (id == "follow") {
      return "Follow";
    } else if (id == "reblog") {
      return "Reblog";
    } else if (id == "community") {
      return "Community";
    } else if (id === "rc") {
      return "RC";
    } else {
      console.warn("Unrecognized CustomJSON id:", id);
      return "Other";
    }
  } else if (opname == "vote") {
    if (operation[1].weight > 0) {
      return "Up";
    } else {
      return "Down";
    }
  } else if (opname == "transfer") {
    return "Xfer";
  } else if (opname.startsWith("limit")) {
    return "Market";
  } else if (opname == "comment_options") {
    return "Com Opts";
  } else {
    // shorten the label
    var label = operation[0].split("_")[0];
    // capitalize first letter
    var label = label.charAt(0).toUpperCase() + label.slice(1);
    label = label.substring(0, 9);
    return label;
  }
}

export function getNodeLabel(data, appId) {
  if (Object.keys(data).includes(appId) && data[appId].label) {
    return data[appId].label;
  } else {
    console.warn("Label not found for: ", appId);
    return "Other";
  }
}

export function getNodeColor(data, appId) {
  if (Object.keys(data).includes(appId) && data[appId].color) {
    return data[appId].color;
  } else {
    return "gray";
  }
}

// Fit long labels inside their bubble: wrap onto up to three
// lines at spaces and shrink the font, picking the layout that
// keeps the text largest.
export function pickLabelLayout(label, radius, measure) {
  const fullWidth = measure(label); // at 17px
  if (fullWidth <= 2 * radius - 8) {
    return { lines: [label], fontSize: 17 };
  }
  const words = label.split(" ");
  const candidates = [[label]];
  for (let i = 1; i < words.length; i++) {
    candidates.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
    for (let j = i + 1; j < words.length; j++) {
      candidates.push([
        words.slice(0, i).join(" "),
        words.slice(i, j).join(" "),
        words.slice(j).join(" "),
      ]);
    }
  }
  const sizeFor = (lines) => {
    const longest = Math.max(...lines.map((l) => l.length)) / label.length;
    const byWidth = (17 * (2 * radius - 10)) / (fullWidth * longest);
    const byHeight = (2 * radius - 12) / (1.15 * lines.length);
    return Math.max(8, Math.min(17, Math.floor(Math.min(byWidth, byHeight))));
  };
  let best = candidates[0];
  for (const c of candidates) {
    if (sizeFor(c) > sizeFor(best)) best = c;
  }
  return { lines: best, fontSize: sizeFor(best) };
}

export const LEGEND_SIZE = 8;

// Short bubble labels are spelled out in the legend using each app's optional "name".
export const GENERIC_NAMES = {
  Up: "Upvote",
  Down: "Downvote",
  Xfer: "Transfer",
  Market: "Market order",
  "Com Opts": "Comment options",
  RC: "Delegate RC",
  Other: "Other custom JSON",
};

export function buildLegendNames(data) {
  const names = new Map();
  for (const appData of Object.values(data || {})) {
    if (appData?.name && appData.label && !names.has(appData.label)) {
      names.set(appData.label, appData.name);
    }
  }
  return names;
}

export function legendName(names, label) {
  return names.get(label) || GENERIC_NAMES[label] || label;
}

export function tallyLegend(counts, nodes) {
  for (const node of nodes) {
    const key = node.label;
    const entry = counts.get(key) || { count: 0, color: String(node.color || "gray") };
    entry.count += 1;
    entry.color = String(node.color || "gray");
    counts.set(key, entry);
  }
  return counts;
}

export function topLegend(counts, size = LEGEND_SIZE) {
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, size);
}
