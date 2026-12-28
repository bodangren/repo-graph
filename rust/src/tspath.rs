//! TypeScript path helpers for POSIX paths.

/// True for a path that starts at the file system root.
pub fn is_rooted(path: &str) -> bool {
    path.starts_with('/')
}

/// True for `.`, `..`, `./x`, and `../x`.
pub fn is_relative(path: &str) -> bool {
    path == "." || path == ".." || path.starts_with("./") || path.starts_with("../") || path.starts_with(".\\") || path.starts_with("..\\")
}

/// `isExternalModuleNameRelative`.
pub fn is_module_relative(name: &str) -> bool {
    is_relative(name) || is_rooted(name)
}

/// Join a base and a path; a rooted path replaces the base.
pub fn combine(base: &str, path: &str) -> String {
    let path = path.replace('\\', "/");
    if base.is_empty() || is_rooted(&path) {
        return path;
    }
    if path.is_empty() {
        return base.to_string();
    }
    if base.ends_with('/') { format!("{base}{path}") } else { format!("{base}/{path}") }
}

/// `normalizePath`: reduce `.` and `..`, keeping a trailing separator.
pub fn normalize(path: &str) -> String {
    let path = path.replace('\\', "/");
    if !path.contains("//") && !path.contains("/.") && !path.starts_with('.') {
        return path;
    }
    let trailing = path.len() > 1 && path.ends_with('/');
    let mut out = from_components(&reduced_components(&path));
    if trailing && !out.ends_with('/') && !out.is_empty() {
        out.push('/');
    }
    out
}

/// `getNormalizedAbsolutePath`: resolve against a base without a trailing separator.
pub fn absolute(path: &str, base: &str) -> String {
    from_components(&normalized_components(path, base))
}

/// `getNormalizedPathComponents`: root (`/` or empty) followed by reduced segments.
pub fn normalized_components(path: &str, base: &str) -> Vec<String> {
    reduced_components(&combine(base, path))
}

fn reduced_components(path: &str) -> Vec<String> {
    let rooted = path.starts_with('/');
    let mut out: Vec<String> = vec![if rooted { "/".into() } else { String::new() }];
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if out.len() > 1 && out.last().is_some_and(|last| last != "..") {
                    out.pop();
                } else if !rooted {
                    out.push("..".into());
                }
            }
            _ => out.push(part.to_string()),
        }
    }
    out
}

fn from_components(components: &[String]) -> String {
    format!("{}{}", components[0], components[1..].join("/"))
}

/// `getPathComponents`: root followed by raw segments, `.` and `..` included.
pub fn components(path: &str) -> Vec<&str> {
    let (root, rest) = match path.strip_prefix('/') {
        Some(rest) => ("/", rest),
        None => ("", path),
    };
    let mut out = vec![root];
    out.extend(rest.split('/'));
    if out.last().is_some_and(|last| last.is_empty()) && out.len() > 1 {
        out.pop();
    }
    out
}

/// `getDirectoryPath`.
pub fn directory(path: &str) -> &str {
    let trimmed = if path.len() > 1 { path.strip_suffix('/').unwrap_or(path) } else { path };
    match trimmed.rfind('/') {
        Some(0) => "/",
        Some(index) => &trimmed[..index],
        None => "",
    }
}

/// `getBaseFileName`.
pub fn base_name(path: &str) -> &str {
    let trimmed = path.strip_suffix('/').unwrap_or(path);
    trimmed.rsplit('/').next().unwrap_or(trimmed)
}

/// `containsPath` for two absolute, normalized paths.
pub fn contains(parent: &str, child: &str) -> bool {
    let parent = parent.strip_suffix('/').unwrap_or(parent);
    let child = child.strip_suffix('/').unwrap_or(child);
    child == parent || (child.starts_with(parent) && child.as_bytes().get(parent.len()) == Some(&b'/'))
}

/// `getRelativePathFromDirectory` for absolute paths.
pub fn relative(from: &str, to: &str) -> String {
    let from = normalized_components(from, "");
    let to = normalized_components(to, "");
    let shared = from.iter().zip(&to).take_while(|(left, right)| left == right).count();
    let mut parts: Vec<&str> = vec![".."; from.len() - shared];
    parts.extend(to[shared..].iter().map(String::as_str));
    parts.join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_like_typescript() {
        assert_eq!(normalize("/a/./b/../c/"), "/a/c/");
        assert_eq!(normalize("../x/./y"), "../x/y");
        assert_eq!(normalize("/a//b"), "/a/b");
        assert_eq!(absolute("./x/", "/r"), "/r/x");
        assert_eq!(absolute("../x", "/r/s"), "/r/x");
        assert_eq!(components("./a/b"), vec!["", ".", "a", "b"]);
        assert_eq!(directory("/a"), "/");
        assert_eq!(directory("/a/b/"), "/a");
        assert_eq!(relative("/a/b", "/a/c/d"), "../c/d");
        assert!(contains("/a", "/a/b") && !contains("/a", "/ab"));
    }
}
