//! Self-contained interactive HTML pages (`export-html.ts`).

use super::dot::cap_label;
use super::layout;
use super::select::Graph;
use crate::js;
use std::fmt::Write as _;

/// The page script (`export-html-client.ts`), byte for byte.
const CLIENT: &str = include_str!("client.js");

const STYLE: &str = r"
*{box-sizing:border-box}body{margin:0;background:#f8fafc;color:#172033;font:14px system-ui,sans-serif}
header{padding:16px 22px;background:#fff;border-bottom:1px solid #dbe3ef}h1{font-size:20px;margin:0}
main{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:12px;padding:12px}
canvas{display:block;width:100%;height:min(76vh,760px);min-height:360px;background:#fff;border:1px solid #dbe3ef;border-radius:8px;touch-action:none}
aside{display:flex;flex-direction:column;gap:12px}input{width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:6px}
#rg-details,#rg-legend{white-space:pre-wrap;overflow-wrap:anywhere;background:#fff;border:1px solid #dbe3ef;border-radius:8px;padding:12px}
@media(max-width:760px){main{grid-template-columns:1fr}canvas{min-height:55vh}aside{display:grid;grid-template-columns:1fr}}
";

fn escape_title(title: &str) -> String {
    title.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

/// Append a JSON string literal that is safe inside a script element.
fn push_string(out: &mut String, text: &str) {
    let start = out.len();
    js::push_json_string(out, text);
    if !out[start..].contains(['<', '>', '&', '\u{2028}', '\u{2029}']) {
        return;
    }
    let literal = out.split_off(start);
    for ch in literal.chars() {
        match ch {
            '<' | '>' | '&' | '\u{2028}' | '\u{2029}' => {
                let _ = write!(out, "\\u{:04x}", u32::from(ch));
            }
            _ => out.push(ch),
        }
    }
}

fn push_data(out: &mut String, graph: &Graph) {
    let ends: Vec<(u32, u32)> = graph.edges.iter().map(|edge| (edge.source, edge.target)).collect();
    let positions = layout::compute(graph.nodes.len(), &ends);
    out.push_str("{\"nodes\":[");
    for (index, (node, (x, y))) in graph.nodes.iter().zip(positions).enumerate() {
        out.push_str(if index == 0 { "{" } else { ",{" });
        for (key, value) in [("id", node.id.as_str()), ("label", &cap_label(&node.name)), ("type", &node.kind), ("file", &node.file_path)] {
            let _ = write!(out, "\"{key}\":");
            push_string(out, value);
            out.push(',');
        }
        out.push_str("\"package\":");
        match &node.package {
            Some(package) => push_string(out, package),
            None => out.push_str("null"),
        }
        let _ = write!(out, ",\"x\":{},\"y\":{}}}", js::number_to_string(x), js::number_to_string(y));
    }
    out.push_str("],\"edges\":[");
    for (index, edge) in graph.edges.iter().enumerate() {
        let comma = if index == 0 { "" } else { "," };
        let _ = write!(out, "{comma}[{},{},{}]", edge.source, edge.target, edge.kind);
    }
    out.push_str("],\"edgeTypes\":[");
    for (index, kind) in graph.edge_types.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        push_string(out, kind);
    }
    out.push_str("]}");
}

/// Render a graph as one interactive page.
pub fn render(graph: &Graph, title: Option<&str>) -> String {
    let title = escape_title(title.unwrap_or("repo-graph Visualization"));
    let mut out = String::with_capacity(CLIENT.len() + 4096 + graph.nodes.len() * 256 + graph.edges.len() * 16);
    let _ = write!(
        out,
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>{STYLE}</style>
</head>
<body>
<header><h1>{title}</h1></header>
<main>
<canvas id="rg-canvas" width="1200" height="800" aria-label="Interactive graph"></canvas>
<aside>
<input id="rg-search" type="search" placeholder="Search nodes by label" aria-label="Search nodes">
<div id="rg-details" aria-live="polite"></div>
<div id="rg-legend" aria-label="Node type legend"></div>
</aside>
</main>
<script type="application/json" id="rg-data">"#
    );
    push_data(&mut out, graph);
    let _ = write!(out, "</script>\n<script>{CLIENT}</script>\n</body>\n</html>");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_strings_cannot_close_the_script() {
        let mut out = String::new();
        push_string(&mut out, "</script>&\u{2028}\"é");
        assert_eq!(out, "\"\\u003c/script\\u003e\\u0026\\u2028\\\"é\"");
    }
}
