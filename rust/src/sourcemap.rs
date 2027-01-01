//! Map a built file of a workspace package back to its source (rule `workspace_source`).
//!
//! The built file does not need to exist, so a checkout gives the same graph before and after a build.

use crate::js;
use crate::tsconfig;
use crate::tsresolve::Host;
use serde_json::Value;

const TYPESCRIPT: [&str; 4] = [".ts", ".tsx", ".mts", ".cts"];
const JAVASCRIPT: [&str; 2] = [".js", ".jsx"];
/// Longest first, so that `.d.ts` is not read as `.ts`.
const BUILT: [&str; 6] = [".d.ts", ".d.mts", ".d.cts", ".js", ".mjs", ".cjs"];

/// The configurations that can name the directories of a package, the one of the build first.
const CONFIGS: [&str; 2] = ["tsconfig.build.json", "tsconfig.json"];

/// The directories that a configuration of a package names.
pub struct Layout {
    outputs: Vec<String>,
    sources: Option<String>,
}

/// Read the layout of one package; `None` when no configuration of it builds files.
pub fn read_layout(host: &Host, package: &str) -> Option<Layout> {
    CONFIGS.iter().find_map(|name| layout_of(host, package, name))
}

fn layout_of(host: &Host, package: &str, name: &str) -> Option<Layout> {
    let config = js::join(package, name);
    if !host.is_file(&config) {
        return None;
    }
    let options = tsconfig::parse_config_file(host, &config).ok()?.options;
    let inside = |directory: &str| directory.strip_prefix(package).is_some_and(|rest| rest.starts_with('/'));
    let mut outputs: Vec<String> =
        [options.declaration_dir, options.out_dir].into_iter().flatten().map(|directory| js::resolve_from(package, &directory)).collect();
    outputs.retain(|directory| inside(directory));
    outputs.dedup();
    let sources = options.root_dir.map(|directory| js::resolve_from(package, &directory));
    (!outputs.is_empty()).then_some(Layout { outputs, sources })
}

/// The real path of a file that may not exist.
fn real_path(host: &Host, file: &str) -> String {
    let mut existing = file;
    while existing.len() > 1 && !host.is_file(existing) && !host.is_directory(existing) {
        existing = js::dirname(existing);
    }
    format!("{}{}", host.realpath(existing), &file[existing.len()..])
}

/// The source file of a built file of a package inside `root`.
///
/// `is_entry` is true for an import of the package name itself, which the `source` and `module` fields describe.
pub fn source_of(host: &Host, root: &str, file: &str, is_entry: bool) -> Option<String> {
    let file = real_path(host, file);
    let inside = |path: &str, directory: &str| path.strip_prefix(directory).is_some_and(|rest| rest.starts_with('/'));
    if !inside(&file, root) || file.contains("/node_modules/") {
        return None;
    }
    let mut package = js::dirname(&file);
    while !host.is_file(&js::join(package, "package.json")) {
        if !inside(package, root) {
            return None;
        }
        package = js::dirname(package);
    }
    let layout = host.layout(package)?;
    let output = layout.outputs.iter().find(|output| inside(&file, output))?;
    let rest = &file[output.len() + 1..];
    let built = BUILT.iter().find_map(|extension| rest.strip_suffix(extension))?;
    // Without `rootDir`, TypeScript takes the common directory of the sources.
    let bases = match &layout.sources {
        Some(sources) => vec![sources.clone()],
        None => vec![package.to_string(), js::join(package, "src")],
    };
    let is_source = |path: &String| {
        host.is_file(path)
            && inside(path, package)
            && !layout.outputs.iter().any(|output| inside(path, output))
            && inside(&host.realpath(path), root)
    };
    let found: Vec<String> = bases
        .iter()
        .filter_map(|base| {
            let stem = js::join(base, built);
            TYPESCRIPT.iter().chain(&JAVASCRIPT).map(|extension| format!("{stem}{extension}")).find(|candidate| is_source(candidate))
        })
        .collect();
    match &found[..] {
        [source] => Some(source.clone()),
        [] if is_entry => {
            let manifest: Value = serde_json::from_slice(&crate::files::read(js::join(package, "package.json")).ok()?).ok()?;
            ["source", "module"].iter().filter_map(|field| manifest.get(field)?.as_str()).map(|path| js::resolve_from(package, path)).find(|path| {
                is_source(path) && TYPESCRIPT.iter().any(|extension| path.ends_with(extension)) && !path.ends_with(".d.ts")
            })
        }
        _ => None,
    }
}
