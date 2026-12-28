//! Graphviz DOT documents (`export-dot.ts`).

use super::select::{Graph, Node};
use std::borrow::Cow;
use std::fmt::Write as _;

/// Escape a quoted DOT string; NUL characters are dropped.
fn escape(text: &str) -> Cow<'_, str> {
    if !text.contains(['\0', '\\', '"', '\r', '\n']) {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len() + 8);
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\0' => {}
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => {
                // NUL characters are gone before line breaks are read.
                while chars.next_if_eq(&'\0').is_some() {}
                chars.next_if_eq(&'\n');
                out.push_str("\\n");
            }
            _ => out.push(ch),
        }
    }
    Cow::Owned(out)
}

/// A display label without NUL characters, cut to 200 characters.
pub fn cap_label(name: &str) -> Cow<'_, str> {
    if name.len() <= 200 && !name.contains('\0') {
        return Cow::Borrowed(name);
    }
    let kept: String = name.chars().filter(|ch| *ch != '\0').take(201).collect();
    if kept.chars().count() <= 200 {
        return Cow::Owned(kept);
    }
    Cow::Owned(kept.chars().take(199).chain(['…']).collect())
}

fn push_node(out: &mut String, node: &Node, indent: &str) {
    let shape = match node.kind.as_str() {
        "function" => ", shape=box",
        "class" => ", shape=ellipse",
        "interface" => ", shape=diamond",
        "type_alias" => ", shape=hexagon",
        _ => "",
    };
    let _ = writeln!(out, "{indent}\"{}\" [label=\"{}\"{shape}];", escape(&node.id), escape(&cap_label(&node.name)));
}

/// Render a graph with one cluster per file.
pub fn render(graph: &Graph) -> String {
    let mut nodes: Vec<&Node> = graph.nodes.iter().collect();
    nodes.sort_by_key(|node| node.file_path.as_str());
    let (loose, filed) = nodes.split_at(nodes.partition_point(|node| node.file_path.is_empty()));
    let mut out = String::from("digraph repo_graph {\n");
    for (index, group) in filed.chunk_by(|left, right| left.file_path == right.file_path).enumerate() {
        let _ = writeln!(out, "  subgraph cluster_{index} {{\n    label=\"{}\";", escape(&group[0].file_path));
        for node in group {
            push_node(&mut out, node, "    ");
        }
        out.push_str("  }\n");
    }
    for node in loose {
        push_node(&mut out, node, "  ");
    }
    let ids: Vec<Cow<str>> = graph.nodes.iter().map(|node| escape(&node.id)).collect();
    let types: Vec<Cow<str>> = graph.edge_types.iter().map(|kind| escape(kind)).collect();
    for edge in &graph.edges {
        let _ = writeln!(out, "  \"{}\" -> \"{}\" [label=\"{}\"];", ids[edge.source as usize], ids[edge.target as usize], types[edge.kind as usize]);
    }
    out.push('}');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_like_the_typescript_version() {
        assert_eq!(escape("a\"b\\c\r\nd\re\nf\0g"), "a\\\"b\\\\c\\nd\\ne\\nfg");
        assert_eq!(escape("a\r\0\nb"), "a\\nb");
    }

    #[test]
    fn caps_labels_by_code_points() {
        assert_eq!(cap_label(&"a".repeat(200)), "a".repeat(200));
        assert_eq!(cap_label(&"a".repeat(201)), format!("{}…", "a".repeat(199)));
        assert_eq!(cap_label(&format!("{}😀", "e".repeat(199))), format!("{}😀", "e".repeat(199)));
        assert_eq!(cap_label(&format!("g\0{}\0i", "h".repeat(198))), format!("g{}i", "h".repeat(198)));
    }
}
