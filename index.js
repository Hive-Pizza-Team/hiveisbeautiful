// Created by peakd.com/@hivetrending
import data from "./hive-dapps.json" assert { type: "json" };
import {
  buildLegendNames,
  legendName as legendNameFor,
  LEGEND_SIZE,
  bubbleRadius,
  clamp,
  findAppId as findAppIdIn,
  findAppIdFromHESymbol as findAppIdFromHESymbolIn,
  getLabel as getLabelIn,
  getNodeColor as getNodeColorIn,
  getNodeLabel as getNodeLabelIn,
  pickLabelLayout,
  tallyLegend,
  topLegend,
} from "./lib.js";

// global configuration
const width = 800;
const height = 600;

const plusOrMinus = () => {
  return Math.random() < 0.5 ? -1 : 1;
};
const randomOffset = (num) => {
  return num * plusOrMinus() * Math.random();
};

function updateData(nodes) {
  var u = d3.select("svg#viz").selectAll("g").data(nodes);

  u.enter()
    .append("g")
    .attr("class", "node")
    .each(function (d) {
      d3.select(this)
        .append("circle")
        .attr("class", function (d) {
          return `${d.color} stroke`;
        })
        .attr("r", function (d) {
          return bubbleRadius(d.label);
        });

      d3.select(this)
        .append("text")
        .attr("dominant-baseline", "central")
        .attr("text-anchor", "middle")
        .text(function (d) {
          return d.label;
        })
        .style("font-size", "17px")
        .each(function (d) {
          const r = bubbleRadius(d.label);
          const layout = pickLabelLayout(d.label, r, () => this.getComputedTextLength());
          if (layout.lines.length === 1 && layout.fontSize === 17) return;
          const text = d3.select(this).style("font-size", `${layout.fontSize}px`);
          if (layout.lines.length > 1) {
            text.text(null);
            layout.lines.forEach((line, i) => {
              text
                .append("tspan")
                .attr("x", 0)
                .attr("dy", i === 0 ? `${-0.575 * (layout.lines.length - 1)}em` : "1.15em")
                .text(line);
            });
          }
        });
    });

  u.exit().remove();
}

function ticked() {
  var nodes = d3.select("svg#viz").selectAll("g");
  nodes.attr("transform", function (d) {
    return "translate(" + d.x + "," + d.y + ")";
  });
}

function handleComment(op) {
  const appId = findAppId(op);

  var label = "";
  if (appId) {
    label = data[appId].label;
  } else {
    label = getLabel(op);
  }

  var color;
  if (appId) {
    color = getNodeColor(appId);
  } else {
    color = getNodeColor(label);
  }

  return [
    {
      label: label,
      color: color,
      x: width / 2 + randomOffset(100),
      y: height / 2 + randomOffset(100),
    },
  ];
}

function handleHiveEngineOps(op) {
  var nodes = [];
  var json = op[1].json;

  try {
    json = JSON.parse(json);
  } catch (err) {
    console.warn("Invalid JSON:", err);
    return [];
  }

  if (!json) {
    return nodes;
  }

  if (Array.isArray(json)) {
    for (const heOp of json) {
      const appId = findAppIdFromHESymbol(heOp.contractPayload.symbol);

      if (!appId) {
        continue;
      }

      const label = getNodeLabel(appId);
      const color = getNodeColor(appId);

      nodes.push({
        label: label,
        color: color,
        x: width / 2 + randomOffset(100),
        y: height / 2 + randomOffset(100),
      });
    }
  } else if (json.contractPayload) {
    const symbol = json.contractPayload.symbol;
    const appId = findAppIdFromHESymbol(symbol);

    if (!appId) {
      return nodes;
    }

    const label = getNodeLabel(appId);
    const color = getNodeColor(appId);

    console.debug(appId, label, color);

    nodes.push({
      label: label,
      color: color,
      x: width / 2 + randomOffset(100),
      y: height / 2 + randomOffset(100),
    });
  }

  return nodes;
}

function handleCustomJson(op) {
  if (document.querySelector("#flexCheckCustomJSONs").value == "true") {
    console.error('Custom JSON hidden');
    return [];
  }

  var nodes = [];
  // Hive-Engine tokens
  var id = op[1].id;
  if (id.startsWith("ssc-mainnet")) {
    nodes = nodes.concat(handleHiveEngineOps(op));
  }

  const appId = findAppId(op);
  var label = getLabel(op);

  if (!label) {
    console.error("missing label for:", appId);
  }

  var color;
  if (appId) {
    color = getNodeColor(appId);
  } else {
    color = getNodeColor(label);
  }

  nodes.push({
    label: label,
    color: color,
    x: width / 2 + randomOffset(100),
    y: height / 2 + randomOffset(100),
  });

  return nodes;
}

function handleGeneric(op) {
  const label = getLabel(op);
  const color = getNodeColor(label);

  return [
    {
      label: label,
      color: color,
      x: width / 2 + randomOffset(100),
      y: height / 2 + randomOffset(100),
    },
  ];
}

function createNodes(transactions) {
  var nodes = [];

  transactions.forEach((tx) => {
    tx.operations.forEach((op) => {
      const opname = op[0];
      var nodesThisOp = [];
      if (opname === "comment") {
        nodesThisOp = handleComment(op);
      } else if (opname === "custom_json") {
        nodesThisOp = handleCustomJson(op);
      } else {
        nodesThisOp = handleGeneric(op);
      }

      nodes = nodes.concat(nodesThisOp);
    });
  });
  return nodes;
}

function findAppIdFromHESymbol(symbol) {
  return findAppIdFromHESymbolIn(data, symbol);
}

function findAppId(operation) {
  return findAppIdIn(data, operation);
}

function getLabel(operation) {
  return getLabelIn(data, operation);
}

function getNodeLabel(appId) {
  return getNodeLabelIn(data, appId);
}

function getNodeColor(appId) {
  return getNodeColorIn(data, appId);
}

// Start button controls
function gotoblock() {
  var blockNum = prompt(
    "Enter block number:",
    document.querySelector("#blockNum").innerText
  );

  // sanitize
  blockNum = parseInt(blockNum) - 1;

  if (!blockNum || blockNum < 0) {
    getLatestBlocknum();
  } else {
    document.querySelector("#blockNum").data = `${blockNum + 1}`;
    document.querySelector("#blockNum").innerText = `${blockNum}`;
  }
  runLoop();
}

document.querySelector("button#gotoblock").onclick = (e) => {
  gotoblock();
};

function pauseSimulation(pause) {
  if (document.querySelector("button#play").hidden) {
    document.querySelector("button#pause").hidden = true;
    document.querySelector("button#play").hidden = false;
  } else {
    document.querySelector("button#play").hidden = true;
    document.querySelector("button#pause").hidden = false;
  }
}

document.querySelector("button#pause").onclick = (e) => {
  pauseSimulation();
};
document.querySelector("button#play").onclick = (e) => {
  pauseSimulation();
};

function hideCustomJsons() {
  if (document.querySelector("#flexCheckCustomJSONs").value) {
    document.querySelector("#flexCheckCustomJSONs").value = false;
  } else {
    document.querySelector("#flexCheckCustomJSONs").value = true;
  }
}

document.querySelector("#flexCheckCustomJSONs").onclick = (e) => {
  hideCustomJsons();
};

function toggleSpeed(up) {
  const minSpeed = 1.0;
  const maxSpeed = 10.0;
  const speedIncrement = 1.0;

  const currentSpeed = getSpeedSetting();

  if (up) {
    var newSpeed = currentSpeed + speedIncrement;
  } else {
    var newSpeed = currentSpeed - speedIncrement;
  }

  newSpeed = clamp(newSpeed, minSpeed, maxSpeed);

  // update UI
  document.querySelector("#speedgauge").data = `${newSpeed}`;
  document.querySelector("#speedgauge").innerText = `${newSpeed}x`;
}

document.querySelector("button#fastforward").onclick = (e) => {
  toggleSpeed(true);
};

document.querySelector("button#backward").onclick = (e) => {
  toggleSpeed(false);
};

function getSpeedSetting() {
  if (!document.querySelector("#speedgauge").data) {
    document.querySelector("#speedgauge").data = "1.0";
  }

  var currentSpeed = parseFloat(document.querySelector("#speedgauge").data);
  return currentSpeed;
}

// End button controls
hive.api.setOptions({ url: "https://api.deathwing.me/" });

function getLatestBlocknum() {
  // Get the current blocknum
  hive.api.getDynamicGlobalProperties(function (err, result) {
    if (err) {
      console.error(err);
      return;
    }

    var currentWitness = result.current_witness;
    document.querySelector("#currentWitness").innerText = `${currentWitness}`;

    var blockNum = result.head_block_number;
    document.querySelector("#blockNum").innerText = `${blockNum}`;
    document.querySelector("#blockNum").data = `${blockNum}`;

    runLoop();
  });
}

// Live legend: the most frequent labels seen since the page loaded.
const legendCounts = new Map();
const LEGEND_NAMES = buildLegendNames(data);
const legendName = (label) => legendNameFor(LEGEND_NAMES, label);

function updateLegend(nodes) {
  tallyLegend(legendCounts, nodes);
  const top = topLegend(legendCounts, LEGEND_SIZE);
  const legend = document.querySelector("#legend");
  if (!legend || top.length === 0) return;
  legend.replaceChildren();
  for (const [label, { count, color }] of top) {
    const badge = document.createElement("span");
    badge.className = `legend-badge lb-${color}`;
    badge.textContent = count.toLocaleString();
    const name = document.createElement("span");
    name.className = "legend-label";
    name.textContent = legendName(label);
    legend.append(badge, name);
  }
}

function runLoop() {
  var blockNum = document.querySelector("#blockNum").data;
  if (!blockNum) {
    console.debug("Failed to find block");
    return;
  }

  hive.api.getBlock(blockNum, function (err, result) {
    //console.log(err, result);
    //console.log(blockNum)
    if (err) {
      console.error(err);
      return;
    }

    var block = result;
    // check if the block looks okay
    if (!block || !block.transactions) {
      return;
    }

    const blockSize = block.transactions.length;
    document.querySelector(
      "#blockSize"
    ).innerText = `${blockSize.toLocaleString()} transactions`;

    d3.select("svg#viz").selectAll("g").remove();

    var nodes = createNodes(block.transactions);
    updateData(nodes);
    updateLegend(nodes);

    var simulation = d3
      .forceSimulation(nodes)
      .force("center", d3.forceCenter(width / 2, height / 2))
      .force(
        "collision",
        d3.forceCollide().radius(function (d) {
          return bubbleRadius(d.label);
        })
      )
      .on("tick", ticked)
      .alpha(10);

    block.transactions.forEach((tx) => {
      tx.operations.forEach((op) => {
        if (op[0] === "custom_json") {
          if (getLabel(op) == "Other") {
            console.warn("Unknown app", JSON.stringify(op));
          }
        }
      });
    });

    // if we succeeded so far, advance to next block
    if (document.querySelector("#blockNum").data == `${parseInt(blockNum)}`) {
      document.querySelector("#blockNum").data = `${parseInt(blockNum) + 1}`;
      document.querySelector("#blockNum").innerText = `${blockNum}`;
      document.querySelector("#currentWitness").innerText = `${block.witness}`;
      document.querySelector("#timestamp").innerText = `${block.timestamp}`;
    }
  });

  console.info("Parsed block number:", blockNum);
}

// initialize, read params
var urlParams = new URLSearchParams(window.location.search);
if (urlParams.has("block")) {
  var blockNum = urlParams.get("block");
  var blockNum = parseInt(blockNum);

  if (isNaN(blockNum) || blockNum < 0) {
    getLatestBlocknum();
  } else {
    document.querySelector("#blockNum").innerText = `${blockNum}`;
    document.querySelector("#blockNum").data = `${blockNum}`;
    runLoop();
  }
} else {
  getLatestBlocknum();
}

// "Next block" countdown in the block info panel.
let nextBlockAt = 0;
function setNextBlock(ms) {
  nextBlockAt = Date.now() + ms;
}
setInterval(() => {
  const remaining = nextBlockAt - Date.now();
  const el = document.querySelector("#countdown");
  if (el) el.textContent = remaining > 0 ? `${(remaining / 1000).toFixed(1)}s` : "—";
}, 100);

// repeat every N ms
function runtimeAdjustSpeed() {
  if (
    document.querySelector("button#pause").hidden != true &&
    getSpeedSetting() != 0
  ) {
    runLoop();
  }

  var currentSpeed = Math.abs(3000 / getSpeedSetting());

  if (currentSpeed != Infinity) {
    setNextBlock(currentSpeed);
    setTimeout(() => {
      runtimeAdjustSpeed();
    }, currentSpeed);
  } else {
    setTimeout(() => {
      runtimeAdjustSpeed();
    }, 1000);
  }
}

runtimeAdjustSpeed();

document.onkeydown = checkKey;

function checkKey(e) {
  e = e || window.event;

  if (e.keyCode == "38") {
    // up arrow
  } else if (e.keyCode == "40") {
    // down arrow
  } else if (e.keyCode == "37") {
    // left arrow
    toggleSpeed(false);
  } else if (e.keyCode == "39") {
    // right arrow
    toggleSpeed(true);
  } else if (e.keyCode == "32") {
    // spacebar
    pauseSimulation();
  } else if (e.keyCode == "83") {
    // s
    gotoblock();
  }
}

// override default space key handler
window.addEventListener("keydown", function (e) {
  if (e.keyCode == 32 && e.target == document.body) {
    e.preventDefault();
  }
});
