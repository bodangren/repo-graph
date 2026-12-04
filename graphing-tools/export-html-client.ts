/** Pure browser-independent geometry and graph helpers embedded in HTML pages. */
export const CLIENT_LOGIC = `
function matchNodesByLabel(labels, query) {
  var needle = String(query).trim().toLowerCase();
  if (!needle) return [];
  var found = [];
  for (var i = 0; i < labels.length; i++) {
    if (String(labels[i]).toLowerCase().indexOf(needle) !== -1) found.push(i);
  }
  return found;
}
function hitTestNode(xs, ys, wx, wy, radius) {
  var best = -1, bestDistance = radius * radius;
  for (var i = 0; i < xs.length; i++) {
    var dx = xs[i] - wx, dy = ys[i] - wy, distance = dx * dx + dy * dy;
    if (distance <= bestDistance && (best === -1 || distance < bestDistance)) {
      best = i; bestDistance = distance;
    }
  }
  return best;
}
function hitTestEdge(xs, ys, edges, wx, wy, tolerance) {
  var best = -1, bestDistance = tolerance * tolerance;
  for (var i = 0; i < edges.length; i++) {
    var a = edges[i][0], b = edges[i][1];
    var ax = xs[a], ay = ys[a], dx = xs[b] - ax, dy = ys[b] - ay;
    var length = dx * dx + dy * dy;
    var t = length ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / length)) : 0;
    var ex = ax + t * dx - wx, ey = ay + t * dy - wy, distance = ex * ex + ey * ey;
    if (distance <= bestDistance && (best === -1 || distance < bestDistance)) {
      best = i; bestDistance = distance;
    }
  }
  return best;
}
function screenToWorld(view, sx, sy) {
  return { x: (sx - view.x) / view.k, y: (sy - view.y) / view.k };
}
function worldToScreen(view, wx, wy) {
  return { x: wx * view.k + view.x, y: wy * view.k + view.y };
}
function clientToCanvas(x, y, rect, canvasWidth, canvasHeight) {
  if (!rect.width || !rect.height) return { x: x, y: y };
  return {
    x: (x - rect.left) * canvasWidth / rect.width,
    y: (y - rect.top) * canvasHeight / rect.height
  };
}
function zoomAt(view, sx, sy, factor, kMin, kMax) {
  var k = Math.max(kMin, Math.min(kMax, view.k * factor));
  if (k === view.k) return { x: view.x, y: view.y, k: view.k };
  var world = screenToWorld(view, sx, sy);
  return { x: sx - world.x * k, y: sy - world.y * k, k: k };
}
function fitView(xs, ys, width, height, padding) {
  if (!xs.length || !ys.length) return { x: width / 2, y: height / 2, k: 1 };
  var minX = xs[0], maxX = xs[0], minY = ys[0], maxY = ys[0];
  for (var i = 1; i < xs.length; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  var spanX = maxX - minX, spanY = maxY - minY;
  var usableWidth = Math.max(1, width - padding * 2), usableHeight = Math.max(1, height - padding * 2);
  var k = Math.min(spanX ? usableWidth / spanX : Infinity, spanY ? usableHeight / spanY : Infinity);
  if (!Number.isFinite(k)) k = 1;
  k = Math.max(0.01, Math.min(10, k));
  return { x: width / 2 - (minX + maxX) * k / 2, y: height / 2 - (minY + maxY) * k / 2, k: k };
}
function nodeDetails(nodes, edges, index) {
  var node = nodes[index], incoming = 0, outgoing = 0;
  for (var i = 0; i < edges.length; i++) {
    if (edges[i][0] === index) outgoing++;
    if (edges[i][1] === index) incoming++;
  }
  return { id: node.id, label: node.label, type: node.type, file: node.file, package: node.package, incoming: incoming, outgoing: outgoing };
}
function nodeColor(type) {
  var types = ["file", "function", "class", "interface", "type_alias", "variable", "import", "export"];
  var colors = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#db2777", "#65a30d"];
  var known = types.indexOf(type);
  if (known >= 0) return colors[known];
  var hash = 0, text = String(type);
  for (var i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return colors[hash % colors.length];
}
function legendTypes(nodes) {
  var counts = Object.create(null);
  for (var i = 0; i < nodes.length; i++) counts[nodes[i].type] = (counts[nodes[i].type] || 0) + 1;
  return Object.keys(counts).sort().map(function(type) {
    return { type: type, count: counts[type], color: nodeColor(type) };
  });
}
`;

/** DOM boot code for drawing and interacting with the exported graph. */
export const CLIENT_BOOT = `
(function() {
  var data = JSON.parse(document.getElementById("rg-data").textContent);
  var canvas = document.getElementById("rg-canvas");
  var search = document.getElementById("rg-search");
  var details = document.getElementById("rg-details");
  var legend = document.getElementById("rg-legend");
  var context = canvas.getContext("2d");
  var xs = data.nodes.map(function(node) { return node.x; });
  var ys = data.nodes.map(function(node) { return node.y; });
  var view = fitView(xs, ys, canvas.width, canvas.height, 36);
  var selected = -1, hoverEdge = -1, matches = [];
  var dragEnd = null;
  function draw() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.save();
    context.translate(view.x, view.y);
    context.scale(view.k, view.k);
    for (var i = 0; i < data.edges.length; i++) {
      var edge = data.edges[i], a = data.nodes[edge[0]], b = data.nodes[edge[1]];
      context.beginPath(); context.moveTo(a.x, a.y); context.lineTo(b.x, b.y);
      context.strokeStyle = i === hoverEdge ? "#ef4444" : "#94a3b8";
      context.lineWidth = (i === hoverEdge ? 2 : 1) / view.k; context.stroke();
    }
    for (var j = 0; j < data.nodes.length; j++) {
      var node = data.nodes[j];
      context.beginPath(); context.arc(node.x, node.y, j === selected ? 8 : 5, 0, Math.PI * 2);
      context.fillStyle = nodeColor(node.type); context.fill();
      if (matches.indexOf(j) >= 0) {
        context.beginPath(); context.arc(node.x, node.y, 10, 0, Math.PI * 2);
        context.strokeStyle = "#111827"; context.lineWidth = 1 / view.k; context.stroke();
      }
    }
    context.restore();
    document.body.dataset.rendered = String(data.nodes.length);
  }
  function showDetails(index) {
    if (index < 0) { details.textContent = ""; return; }
    var item = nodeDetails(data.nodes, data.edges, index);
    details.textContent = item.label + " (" + item.type + ")\\n" + item.file + "\\npackage_id: " + String(item.package) +
      "\\nIncoming: " + item.incoming + " · Outgoing: " + item.outgoing;
  }
  search.addEventListener("input", function() {
    matches = matchNodesByLabel(data.nodes.map(function(node) { return node.label; }), search.value);
    draw();
  });
  canvas.addEventListener("click", function(event) {
    if (dragEnd) {
      var nearDragEnd = Math.hypot(event.clientX - dragEnd.x, event.clientY - dragEnd.y) <= 5;
      dragEnd = null;
      if (nearDragEnd) return;
    }
    var rect = canvas.getBoundingClientRect();
    var canvasPoint = clientToCanvas(event.clientX, event.clientY, rect, canvas.width, canvas.height);
    var point = screenToWorld(view, canvasPoint.x, canvasPoint.y);
    var cssPerBitmap = canvas.width && rect.width ? rect.width / canvas.width : 1;
    var drawnRadiusCss = 8 * view.k * cssPerBitmap;
    var hitRadiusWorld = Math.max(10, drawnRadiusCss + 2) / (view.k * cssPerBitmap);
    selected = hitTestNode(xs, ys, point.x, point.y, hitRadiusWorld);
    showDetails(selected); draw();
  });
  canvas.addEventListener("pointermove", function(event) {
    var rect = canvas.getBoundingClientRect();
    var canvasPoint = clientToCanvas(event.clientX, event.clientY, rect, canvas.width, canvas.height);
    var point = screenToWorld(view, canvasPoint.x, canvasPoint.y);
    hoverEdge = hitTestEdge(xs, ys, data.edges, point.x, point.y, 7 / view.k);
    if (hoverEdge >= 0) {
      var type = data.edgeTypes[data.edges[hoverEdge][2]];
      details.textContent = "Edge: " + type;
    } else if (selected >= 0) showDetails(selected);
    else details.textContent = "";
    draw();
  });
  canvas.addEventListener("wheel", function(event) {
    var rect = canvas.getBoundingClientRect();
    var canvasPoint = clientToCanvas(event.clientX, event.clientY, rect, canvas.width, canvas.height);
    view = zoomAt(view, canvasPoint.x, canvasPoint.y, event.deltaY < 0 ? 1.15 : 0.87, 0.1, 8);
    draw();
  });
  canvas.addEventListener("pointerdown", function(event) {
    dragEnd = null;
    var rect = canvas.getBoundingClientRect();
    var start = clientToCanvas(event.clientX, event.clientY, rect, canvas.width, canvas.height);
    var startX = event.clientX, startY = event.clientY, originX = view.x, originY = view.y;
    var moved = false, endX = startX, endY = startY;
    function move(next) {
      var deltaX = next.clientX - startX, deltaY = next.clientY - startY;
      if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) moved = true;
      endX = next.clientX; endY = next.clientY;
      var point = clientToCanvas(next.clientX, next.clientY, rect, canvas.width, canvas.height);
      view.x = originX + point.x - start.x;
      view.y = originY + point.y - start.y;
      draw();
    }
    function stop(event) {
      if (event) { endX = event.clientX; endY = event.clientY; }
      if (moved) dragEnd = { x: endX, y: endY };
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    }
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", stop);
  });
  var items = legendTypes(data.nodes);
  if (legend.appendChild && document.createElement) {
    for (var itemIndex = 0; itemIndex < items.length; itemIndex++) {
      var item = items[itemIndex], swatch = document.createElement("span");
      swatch.style.display = "inline-block";
      swatch.style.width = "0.7em";
      swatch.style.height = "0.7em";
      swatch.style.backgroundColor = item.color;
      swatch.style.marginRight = "0.25em";
      legend.appendChild(swatch);
      var label = document.createElement("span");
      label.textContent = item.type + " (" + item.count + ") ";
      legend.appendChild(label);
    }
  } else {
    legend.textContent = items.map(function(item) {
      return item.type + " (" + item.count + ")";
    }).join(" · ");
  }
  draw();
})();
`;
