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
function zoomAt(view, sx, sy, factor, kMin, kMax) {
  var k = Math.max(kMin, Math.min(kMax, view.k * factor));
  if (k === view.k) return { x: view.x, y: view.y, k: view.k };
  var world = screenToWorld(view, sx, sy);
  return { x: sx - world.x * k, y: sy - world.y * k, k: k };
}
function fitView(xs, ys, width, height, padding) {
  if (!xs.length || !ys.length) return { x: width / 2, y: height / 2, k: 1 };
  var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
  var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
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
function legendTypes(nodes) {
  var counts = Object.create(null);
  for (var i = 0; i < nodes.length; i++) counts[nodes[i].type] = (counts[nodes[i].type] || 0) + 1;
  return Object.keys(counts).sort().map(function(type) { return { type: type, count: counts[type] }; });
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
  var palette = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2"];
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
      context.fillStyle = palette[j % palette.length]; context.fill();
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
    var rect = canvas.getBoundingClientRect();
    var point = screenToWorld(view, event.clientX - rect.left, event.clientY - rect.top);
    selected = hitTestNode(xs, ys, point.x, point.y, 10 / view.k);
    showDetails(selected); draw();
  });
  canvas.addEventListener("pointermove", function(event) {
    var rect = canvas.getBoundingClientRect();
    var point = screenToWorld(view, event.clientX - rect.left, event.clientY - rect.top);
    hoverEdge = hitTestEdge(xs, ys, data.edges, point.x, point.y, 7 / view.k);
    if (hoverEdge >= 0) {
      var type = data.edgeTypes[data.edges[hoverEdge][2]];
      details.textContent = "Edge: " + type;
    } else if (selected >= 0) showDetails(selected);
    else details.textContent = "";
    draw();
  });
  canvas.addEventListener("wheel", function(event) {
    view = zoomAt(view, event.offsetX, event.offsetY, event.deltaY < 0 ? 1.15 : 0.87, 0.1, 8);
    draw();
  });
  canvas.addEventListener("pointerdown", function(event) {
    var startX = event.clientX, startY = event.clientY, originX = view.x, originY = view.y;
    function move(next) { view.x = originX + next.clientX - startX; view.y = originY + next.clientY - startY; draw(); }
    function stop() { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop); }
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", stop);
  });
  var items = legendTypes(data.nodes);
  legend.textContent = items.map(function(item, index) {
    return item.type + " (" + item.count + ")";
  }).join(" · ");
  draw();
})();
`;
