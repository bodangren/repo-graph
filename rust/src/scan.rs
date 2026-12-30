//! Project discovery, parallel extraction, and graph assembly.
//!
//! Every file is parsed once. Workers take files from one queue; when a root
//! configuration is scanned, the import closure grows the queue while the files
//! are extracted.

use crate::config;
use crate::contracts;
use crate::extract::{self, FileGraph, Modules, Options};
use crate::include;
use crate::js;
use crate::memory;
use crate::model::{Edge, Error, Node, Result, Snapshot, fail};
use crate::persist::{self, ScannedFile};
use crate::tsconfig::{self, CompilerOptions};
use crate::tsresolve::{Host, Resolver};
use oxc_allocator::Allocator;
use rustc_hash::{FxHashMap, FxHashSet};
use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

/// Files per batch in the Bun version; it sizes diagnostics and memory checks.
const BATCH_FILES: usize = 32;
const STAGES: [&str; 6] = ["primary_extraction", "schema_pass", "framework_pass", "string_literal_pass", "param_flow_pass", "route_pass"];

fn stage_line(stage: &str, scope: Option<(usize, usize)>, milliseconds: u64) {
    let scope = scope.map(|(index, count)| format!(" [{index}/{count}]")).unwrap_or_default();
    eprintln!("Stage {stage}{scope}: {milliseconds}ms; RSS {} MiB", memory::rss_mib_rounded());
}

fn elapsed_ms(started: Instant) -> u64 {
    (started.elapsed().as_secs_f64() * 1000.0).round() as u64
}

fn to_ms(nanoseconds: u64) -> u64 {
    (nanoseconds + 500_000) / 1_000_000
}

/// Every `tsconfig.json` under the root in directory order.
fn discover_configs(root: &str) -> Vec<String> {
    fn visit(directory: &str, found: &mut Vec<String>) {
        for entry in include::list(directory).into_iter().flatten() {
            let path = js::join(directory, &entry.name);
            if entry.is_directory {
                visit(&path, found);
            } else if entry.name == "tsconfig.json" {
                found.push(path);
            }
        }
    }
    let mut found = Vec::new();
    visit(root, &mut found);
    found
}

/// One parsed configuration and the source files it lists.
struct Project {
    config_path: String,
    files: Vec<String>,
    options: CompilerOptions,
}

fn load_project(host: &Host, config_path: &str) -> Result<Project> {
    let parsed = tsconfig::parse_config_file(host, config_path).and_then(|parsed| {
        let errors: Vec<&str> = parsed.errors.iter().filter(|(code, _)| *code != 18003).map(|(_, message)| message.as_str()).collect();
        if errors.is_empty() { Ok(parsed) } else { Err(errors.join("; ")) }
    });
    match parsed {
        Ok(parsed) => {
            let mut files: Vec<String> =
                parsed.file_names.iter().map(|file| js::resolve(file)).filter(|file| extract::has_script_extension(file)).collect();
            files.sort_by(|left, right| js::utf16_compare(left, right));
            files.dedup();
            Ok(Project { config_path: config_path.to_string(), files, options: parsed.options })
        }
        Err(message) => fail(format!("Could not parse TypeScript configuration {config_path}: {message}")),
    }
}

/// Assign every file to the deepest configuration that lists it.
fn assign_owners(projects: &[Project]) -> Vec<Job> {
    let mut owners: FxHashMap<&str, usize> = FxHashMap::default();
    let depth = |index: usize| js::dirname(&projects[index].config_path).split('/').count();
    for (index, project) in projects.iter().enumerate() {
        for file in &project.files {
            let owner = owners.entry(file).or_insert(index);
            let deeper = depth(index).cmp(&depth(*owner));
            if deeper.is_gt() || (deeper.is_eq() && js::locale_compare(&project.config_path, &projects[*owner].config_path).is_lt()) {
                *owner = index;
            }
        }
    }
    let mut owners: Vec<(usize, &str)> = owners.into_iter().map(|(file, group)| (group, file)).collect();
    // In this order a worker that finds an error leaves no earlier file unread.
    owners.sort_unstable();
    owners.into_iter().map(|(group, file)| Job { path: file.into(), group }).collect()
}

/// One file to extract and the options group it belongs to.
struct Job {
    path: Arc<str>,
    group: usize,
}

/// Shared state of the extraction workers.
struct Queue {
    jobs: VecDeque<Job>,
    seen: FxHashSet<Arc<str>>,
    active: usize,
    failure: Option<(usize, Arc<str>, Error)>,
}

/// Ends the process when it is dropped, which happens only while a worker unwinds. Release builds abort anyway.
struct AbortOnPanic;

impl Drop for AbortOnPanic {
    fn drop(&mut self) {
        std::process::abort();
    }
}

/// Extract every queued file; `Err` names the options group that failed.
fn extract_all(
    groups: &[Options],
    jobs: Vec<Job>,
    package_of: &(dyn Fn(&str) -> Arc<str> + Sync),
) -> Result<Vec<(usize, FileGraph)>, (usize, Error)> {
    let first_group = jobs.first().map_or(0, |job| job.group);
    memory::check("scan-batch").map_err(|error| (first_group, error))?;
    let queue = Mutex::new(Queue {
        seen: jobs.iter().map(|job| job.path.clone()).collect(),
        jobs: jobs.into(),
        active: 0,
        failure: None,
    });
    let ready = Condvar::new();
    let finished = AtomicUsize::new(0);
    let worker = || {
        let mut allocator = Allocator::default();
        let mut done: Vec<(usize, FileGraph)> = Vec::new();
        let mut state = queue.lock().unwrap();
        loop {
            if state.failure.is_some() {
                return done;
            }
            let Some(job) = state.jobs.pop_front() else {
                if state.active == 0 {
                    ready.notify_all();
                    return done;
                }
                state = ready.wait(state).unwrap();
                continue;
            };
            state.active += 1;
            drop(state);
            // The other workers wait for this one, so a panic must end the scan instead of leaving them waiting.
            let guard = AbortOnPanic;
            let result = extract_job(&allocator, &job, &groups[job.group], package_of, &finished);
            std::mem::forget(guard);
            allocator.reset();
            state = queue.lock().unwrap();
            state.active -= 1;
            match result {
                Ok(mut graph) => {
                    for path in std::mem::take(&mut graph.closure) {
                        let path: Arc<str> = path.into();
                        if state.seen.insert(path.clone()) {
                            state.jobs.push_back(Job { path, group: job.group });
                        }
                    }
                    done.push((job.group, graph));
                }
                Err(error) => {
                    // The TypeScript version reads the groups and their files in order, so the first file with an error is the one to report.
                    let is_first = |(group, path, _): &(usize, Arc<str>, Error)| {
                        job.group.cmp(group).then_with(|| js::utf16_compare(&job.path, path)).is_lt()
                    };
                    if state.failure.as_ref().is_none_or(is_first) {
                        state.failure = Some((job.group, job.path, error));
                    }
                }
            }
            ready.notify_all();
        }
    };
    let threads = std::thread::available_parallelism().map_or(1, usize::from).min(8);
    let mut graphs = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|_| std::thread::Builder::new().stack_size(crate::PARSER_STACK).spawn_scoped(scope, worker).expect("the system can start a thread"))
            .collect();
        handles.into_iter().flat_map(|handle| handle.join().expect("a worker does not panic")).collect::<Vec<_>>()
    });
    if let Some((group, _, error)) = queue.into_inner().unwrap().failure {
        return Err((group, error));
    }
    graphs.sort_by(|left, right| left.1.path.cmp(&right.1.path));
    Ok(graphs)
}

fn extract_job(
    allocator: &Allocator,
    job: &Job,
    options: &Options,
    package_of: &(dyn Fn(&str) -> Arc<str> + Sync),
    finished: &AtomicUsize,
) -> Result<FileGraph> {
    let bytes = std::fs::read(&*job.path).map_err(|error| Error::Message(js::io_error(&error, "open", &job.path)))?;
    let graph = extract::extract_file(allocator, job.path.clone(), package_of(&job.path), &bytes, options)?;
    if finished.fetch_add(1, Ordering::Relaxed) % BATCH_FILES == BATCH_FILES - 1 {
        memory::check("scan-batch")?;
    }
    Ok(graph)
}

/// How merged rows are ordered.
#[derive(Clone, Copy, PartialEq)]
enum EdgeOrder {
    /// Batched scans sort edges by their bytes.
    Binary,
    /// A single in-memory Project sorts edges with `localeCompare`.
    Locale,
}

/// Merge per-file graphs, resolve calls, and add placeholder nodes.
fn assemble(graphs: &mut [FileGraph], root: &str, order: EdgeOrder, observe: &mut dyn FnMut(&str, u64)) -> Snapshot {
    let started = Instant::now();
    let calls = resolve_calls(graphs);
    observe("call_resolution", elapsed_ms(started));
    let started = Instant::now();
    let (env_nodes, env_edges) = if graphs.is_empty() && order == EdgeOrder::Binary { Default::default() } else { contracts::env_file_contracts(root) };
    let mut nodes: Vec<Node> = Vec::with_capacity(graphs.iter().map(|graph| graph.nodes.len()).sum::<usize>() + calls.0.len());
    let mut edges: Vec<Edge> = Vec::with_capacity(graphs.iter().map(|graph| graph.edges.len()).sum::<usize>() + calls.1.len());
    let mut unresolved = Vec::new();
    // Plain project files win over a scanned file of the same path.
    let env_files: FxHashSet<Arc<str>> = env_nodes.iter().filter(|node| node.kind == "file").map(|node| node.id.clone()).collect();
    let mut contract_ids: FxHashSet<Arc<str>> = FxHashSet::default();
    let mut add = |node: Node, nodes: &mut Vec<Node>| {
        if node.kind != "contract" || contract_ids.insert(node.id.clone()) {
            nodes.push(node);
        }
    };
    for graph in graphs.iter_mut() {
        // Calls are resolved, so the lookup tables of the file can go before the sorts below.
        let mut graph = std::mem::take(graph);
        for node in std::mem::take(&mut graph.nodes) {
            if !env_files.contains(&node.id) {
                add(node, &mut nodes);
            }
        }
        edges.append(&mut graph.edges);
        if graph.unresolved_fetches > 0 {
            unresolved.push((graph.path.to_string(), graph.unresolved_fetches));
        }
    }
    let mut env_seen: FxHashMap<Arc<str>, usize> = FxHashMap::default();
    for node in env_nodes {
        if node.kind == "file" {
            // The last writer of a repeated file id wins.
            if let Some(position) = env_seen.get(&node.id) {
                nodes[*position] = node;
                continue;
            }
            env_seen.insert(node.id.clone(), nodes.len());
        }
        add(node, &mut nodes);
    }
    edges.extend(env_edges);
    nodes.extend(calls.0);
    edges.extend(calls.1);
    let edges = sort_edges(edges, order);
    add_placeholders(&mut nodes, &edges);
    nodes.sort_unstable_by(|left, right| {
        left.file_path.is_empty().cmp(&right.file_path.is_empty()).then_with(|| js::locale_compare(&left.id, &right.id)).then_with(|| left.id.cmp(&right.id))
    });
    observe("deduplication", elapsed_ms(started));
    Snapshot { nodes, edges, contract_unresolved: unresolved }
}

fn edge_key(edge: &Edge) -> (&str, &str, &str, &str) {
    (&edge.source, &edge.target, &edge.kind, edge.metadata.as_deref().unwrap_or(""))
}

fn sort_edges(mut edges: Vec<Edge>, order: EdgeOrder) -> Vec<Edge> {
    if order == EdgeOrder::Binary {
        edges.sort_unstable_by(|left, right| edge_key(left).cmp(&edge_key(right)));
        edges.dedup_by(|left, right| edge_key(left) == edge_key(right));
        return edges;
    }
    let compare = |left: &Edge, right: &Edge| js::locale_compare_joined(<[&str; 4]>::from(edge_key(left)), <[&str; 4]>::from(edge_key(right)));
    let mut order: Vec<u32> = (0..edges.len() as u32).collect();
    order.sort_unstable_by(|left, right| compare(&edges[*left as usize], &edges[*right as usize]).then(left.cmp(right)));
    // Different edges can be equal in this order. They stay in the order they were found, and only true repetitions go.
    let mut kept: Vec<u32> = Vec::with_capacity(order.len());
    for ties in order.chunk_by(|left, right| compare(&edges[*left as usize], &edges[*right as usize]).is_eq()) {
        let first = kept.len();
        for index in ties {
            if !kept[first..].iter().any(|known| edge_key(&edges[*known as usize]) == edge_key(&edges[*index as usize])) {
                kept.push(*index);
            }
        }
    }
    let mut edges: Vec<Option<Edge>> = edges.into_iter().map(Some).collect();
    kept.into_iter().filter_map(|index| edges[index as usize].take()).collect()
}

/// Add a node for every edge target that names a symbol without a file.
fn add_placeholders(nodes: &mut Vec<Node>, edges: &[Edge]) {
    let mut known: FxHashSet<&Arc<str>> = FxHashSet::default();
    let mut added = Vec::new();
    for edge in edges.iter().filter(|edge| edge.target.contains(":*:")) {
        if !known.insert(&edge.target) {
            continue;
        }
        let mut parts = edge.target.splitn(3, ':');
        let kind = parts.next().unwrap_or_default().to_string();
        added.push(Node {
            id: edge.target.clone(),
            kind: Cow::Owned(kind),
            name: parts.nth(1).unwrap_or_default().to_string(),
            tags: Some("[\"unresolved\"]".into()),
            ..Node::default()
        });
    }
    nodes.extend(added);
}

/// Resolve every call site against the symbols and imports of all files.
fn resolve_calls(graphs: &mut [FileGraph]) -> (Vec<Node>, Vec<Edge>) {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    let mut calls: Vec<Vec<extract::Call>> = graphs.iter_mut().map(|graph| std::mem::take(&mut graph.calls)).collect();
    let by_path: FxHashMap<&str, usize> = graphs.iter().enumerate().map(|(index, graph)| (&*graph.path, index)).collect();
    let lookup = |path: &str, name: &str| by_path.get(path).and_then(|index| graphs[*index].lookups.get(name));
    for (graph, calls) in graphs.iter().zip(&mut calls) {
        calls.sort_by(|left, right| {
            left.start.cmp(&right.start).then_with(|| js::locale_compare(&graph.owners[left.owner as usize].id, &graph.owners[right.owner as usize].id))
        });
        let mut last_unresolved = None;
        for call in calls.drain(..) {
            let owner = &graph.owners[call.owner as usize];
            let target = call_target(graph, &call.expression, &owner.name, &lookup);
            let mut metadata = String::with_capacity(call.expression.len() + 48);
            metadata.push_str("{\"resolution\":\"");
            metadata.push_str(if target.is_some() { "resolved" } else { "unresolved" });
            metadata.push_str("\",\"expression\":");
            js::push_json_string(&mut metadata, &call.expression);
            metadata.push('}');
            let target = target.cloned().unwrap_or_else(|| {
                let id: Arc<str> = format!("unresolved-call:{}:{}", graph.path, call.start).into();
                if last_unresolved != Some(call.start) {
                    last_unresolved = Some(call.start);
                    nodes.push(Node {
                        id: id.clone(),
                        kind: Cow::Borrowed("function"),
                        name: call.expression.to_string(),
                        line_start: Some(call.line_start),
                        line_end: Some(call.line_end),
                        tags: Some("[\"unresolved\",\"dynamic\"]".into()),
                        ..Node::default()
                    });
                }
                id
            });
            edges.push(extract::edge(&owner.id, target, "calls", Some(metadata)));
        }
    }
    (nodes, edges)
}

/// `resolveDeferredCallTarget`: local symbols first, then the first import that binds the name.
fn call_target<'g>(
    graph: &'g FileGraph,
    expression: &str,
    owner: &str,
    lookup: &dyn Fn(&str, &str) -> Option<&'g Arc<str>>,
) -> Option<&'g Arc<str>> {
    let mut parts = expression.rsplit('.');
    let called = parts.next().unwrap_or(expression);
    let qualifier = parts.next();
    let local = |name: &str| graph.lookups.get(name);
    let named = qualifier.filter(|qualifier| !qualifier.is_empty());
    if named.is_none_or(|qualifier| qualifier == "this")
        && let Some(target) = local(called)
    {
        return Some(target);
    }
    if let Some(qualifier) = named {
        if let Some(target) = local(&format!("{qualifier}.{called}")) {
            return Some(target);
        }
        if qualifier == "this"
            && let Some((class, _)) = owner.split_once('.')
            && let Some(target) = local(&format!("{class}.{called}"))
        {
            return Some(target);
        }
    }
    let requested = qualifier.unwrap_or(called);
    for group in &graph.imports {
        if let Some(binding) =
            group.bindings.iter().find(|binding| !binding.is_default && (&*binding.local == requested || &*binding.imported == requested))
        {
            return lookup(&group.target, &binding.imported);
        }
        if group.bindings.iter().any(|binding| binding.is_default && &*binding.local == requested) {
            return lookup(&group.target, "default").or_else(|| lookup(&group.target, requested));
        }
    }
    None
}

fn sum_times<'g>(graphs: impl Iterator<Item = &'g FileGraph>) -> [u64; 6] {
    let mut total = [0; 6];
    for graph in graphs {
        for (slot, value) in total.iter_mut().zip(graph.times.0) {
            *slot += value;
        }
    }
    total
}

/// Print the stage and batch lines of a batched scan, sized like Bun's batches.
fn report_batches(graphs: &[(usize, FileGraph)], projects: &[Project]) {
    let mut batches: Vec<(&str, Vec<&FileGraph>)> = Vec::new();
    for (index, project) in projects.iter().enumerate() {
        let owned: Vec<&FileGraph> = graphs.iter().filter(|(group, _)| *group == index).map(|(_, graph)| graph).collect();
        batches.extend(owned.chunks(BATCH_FILES).map(|chunk| (project.config_path.as_str(), chunk.to_vec())));
    }
    batches.sort_by(|left, right| js::locale_compare(left.0, right.0).then_with(|| js::locale_compare(&left.1[0].path, &right.1[0].path)));
    let count = batches.len();
    for (index, (config_path, files)) in batches.iter().enumerate() {
        let times = sum_times(files.iter().copied());
        for (stage, time) in STAGES.iter().zip(times) {
            stage_line(stage, Some((index + 1, count)), to_ms(time));
        }
        eprintln!(
            "Batch {}/{count}: {} files from {config_path} in {}ms; RSS {} MiB",
            index + 1,
            files.len(),
            to_ms(times.iter().sum()),
            memory::rss_mib_rounded()
        );
    }
}

/// Files and rows of one scan, before persistence.
struct Scanned {
    snapshot: Snapshot,
    files: Vec<ScannedFile>,
}

fn finish(graphs: Vec<FileGraph>, root: &str, order: EdgeOrder) -> Scanned {
    let mut graphs = graphs;
    let files =
        graphs.iter_mut().map(|graph| ScannedFile { path: graph.path.clone(), content_hash: std::mem::take(&mut graph.content_hash) }).collect();
    let snapshot = assemble(&mut graphs, root, order, &mut |stage, elapsed| stage_line(stage, None, elapsed));
    Scanned { snapshot, files }
}

fn scan_batched(host: &Host, root: &str, projects: &[Project], closure: bool) -> Result<Scanned> {
    let resolvers: Vec<Resolver> = projects.iter().map(|project| Resolver::new(host, &project.options)).collect();
    let groups: Vec<Options> = resolvers.iter().map(|resolver| Options { modules: Modules::Planned(resolver), closure }).collect();
    let configs: Vec<String> = projects.iter().map(|project| project.config_path.clone()).collect();
    let packages = PackageNames::new(&configs);
    let graphs = extract_all(&groups, assign_owners(projects), &|path| packages.of(path))
        .map_err(|(group, error)| Error::Message(format!("Could not scan TypeScript configuration {}: {error}", projects[group].config_path)))?;
    report_batches(&graphs, projects);
    let scanned = finish(graphs.into_iter().map(|(_, graph)| graph).collect(), root, EdgeOrder::Binary);
    eprintln!("Scanned {} TypeScript configurations with at most 1 active Project", projects.len());
    Ok(scanned)
}

/// Package ids by directory; files of one directory share one string.
struct PackageNames<'c> {
    configs: &'c [String],
    names: Mutex<FxHashMap<String, Arc<str>>>,
}

impl<'c> PackageNames<'c> {
    fn new(configs: &'c [String]) -> Self {
        Self { configs, names: Mutex::default() }
    }

    fn of(&self, path: &str) -> Arc<str> {
        let directory = js::dirname(path);
        let mut names = self.names.lock().unwrap();
        if let Some(name) = names.get(directory) {
            return name.clone();
        }
        let name: Arc<str> = extract::package_id(path, self.configs).into();
        names.insert(directory.to_string(), name.clone());
        name
    }
}

/// The configurations whose directories name the packages in a full scan of `root`, chosen as [`run`] chooses them.
pub fn package_configs(root: &str) -> Vec<String> {
    let host = Host::new();
    let root_config = js::join(root, "tsconfig.json");
    let has_root = std::fs::metadata(&root_config).is_ok_and(|metadata| metadata.is_file());
    if has_root && load_project(&host, &root_config).is_ok_and(|project| !project.files.is_empty()) {
        return vec![root_config];
    }
    let configs = discover_configs(root);
    if !has_root && configs.len() > 1 {
        return configs;
    }
    project_files(&host, root).1
}

/// Files that a single in-memory Project loads, and the configurations they came from.
fn project_files(host: &Host, root: &str) -> (Vec<String>, Vec<String>) {
    let configs = discover_configs(root);
    let mut files: Vec<String> = Vec::new();
    for config_path in &configs {
        match tsconfig::parse_config_file(host, config_path) {
            Ok(parsed) => files.extend(parsed.file_names.iter().map(|file| js::resolve(file)).filter(|file| host.is_file(file))),
            Err(message) => eprintln!("Warning: could not load {config_path}: {message}"),
        }
    }
    if !files.is_empty() {
        return (files, configs);
    }
    fn visit(directory: &str, files: &mut Vec<String>) {
        for entry in include::list(directory).into_iter().flatten().filter(|entry| !entry.name.starts_with('.')) {
            let path = js::join(directory, &entry.name);
            // Glob matching follows links.
            let is_directory = entry.is_directory || (!entry.is_file && std::fs::metadata(&path).is_ok_and(|metadata| metadata.is_dir()));
            if is_directory {
                visit(&path, files);
            } else if entry.name.ends_with(".ts") || entry.name.ends_with(".tsx") {
                files.push(path);
            }
        }
    }
    visit(root, &mut files);
    files.retain(|path| !include::SKIP_DIRECTORIES.iter().any(|name| path.contains(&format!("/{name}/"))));
    (files, Vec::new())
}

fn scan_project(host: &Host, root: &str) -> Result<Scanned> {
    let (files, configs) = project_files(host, root);
    let packages = PackageNames::new(&configs);
    let graphs = extract_project(host, files, &CompilerOptions::default(), &|path| packages.of(path))?;
    for (stage, time) in STAGES.iter().zip(sum_times(graphs.iter())) {
        stage_line(stage, None, to_ms(time));
    }
    Ok(finish(graphs, root, EdgeOrder::Locale))
}

/// Extract files with the import rules of one in-memory Project.
fn extract_project(
    host: &Host,
    mut files: Vec<String>,
    options: &CompilerOptions,
    package_of: &(dyn Fn(&str) -> Arc<str> + Sync),
) -> Result<Vec<FileGraph>> {
    files.sort_unstable();
    files.dedup();
    let jobs: Vec<Job> = files.into_iter().map(|path| Job { path: path.into(), group: 0 }).collect();
    let indexed: FxHashSet<Arc<str>> = jobs.iter().map(|job| job.path.clone()).collect();
    let resolver = Resolver::new(host, options);
    let groups = [Options { modules: Modules::Project { resolver: &resolver, indexed: &indexed }, closure: false }];
    let graphs = extract_all(&groups, jobs, package_of).map_err(|(_, error)| error)?;
    Ok(graphs.into_iter().map(|(_, graph)| graph).collect())
}

/// Scan exactly the given files as one in-memory Project (`scanProject` in a bounded update).
///
/// `packages` maps absolute paths to package ids; a missing entry is `root`.
pub fn scan_bounded(files: &[String], root: &str, packages: &HashMap<String, String>) -> Result<Snapshot> {
    let host = Host::new();
    let package_of = |path: &str| -> Arc<str> { packages.get(path).map_or("root", String::as_str).into() };
    let mut graphs = extract_project(&host, files.to_vec(), &CompilerOptions::default(), &package_of)?;
    Ok(assemble(&mut graphs, root, EdgeOrder::Locale, &mut |_, _| {}))
}

/// Scan one in-memory Project that takes its options from a configuration, without stage output.
///
/// Without `files` it scans the files that the configuration lists. Every file belongs to the package `root`.
pub fn scan_configured(config_path: Option<&str>, files: Option<Vec<String>>) -> Result<(Snapshot, Vec<ScannedFile>)> {
    let host = Host::new();
    let parsed = config_path.map(|path| tsconfig::parse_config_file(&host, path)).transpose().map_err(Error::Message)?;
    let (listed, options) = parsed.map(|parsed| (parsed.file_names, parsed.options)).unwrap_or_default();
    let files = files.unwrap_or_else(|| listed.iter().map(|file| js::resolve(file)).filter(|file| host.is_file(file)).collect());
    let root = config_path.map_or_else(|| common_directory(&files), js::dirname).to_string();
    let mut graphs = extract_project(&host, files, &options, &|_| "root".into())?;
    let scanned =
        graphs.iter_mut().map(|graph| ScannedFile { path: graph.path.clone(), content_hash: std::mem::take(&mut graph.content_hash) }).collect();
    Ok((assemble(&mut graphs, &root, EdgeOrder::Locale, &mut |_, _| {}), scanned))
}

/// Deepest directory that holds every file.
fn common_directory(files: &[String]) -> &str {
    let mut directory = files.first().map_or("/", |file| js::dirname(file));
    while directory != "/" && !files.iter().all(|file| file.strip_prefix(directory).is_some_and(|rest| rest.starts_with('/'))) {
        directory = js::dirname(directory);
    }
    directory
}

/// Scan exactly the given files with their own configurations (`scanSourceFilesInBatches`).
///
/// Returns the snapshot and the number of batches the Bun version would run.
pub fn scan_files(files: &[String], root: &str, packages: &HashMap<String, String>) -> Result<(Snapshot, usize)> {
    let host = Host::new();
    let mut configs = discover_configs(&js::resolve(root));
    configs.sort_by(|left, right| js::utf16_compare(left, right));
    let mut projects = configs.iter().map(|path| load_project(&host, path)).collect::<Result<Vec<_>>>()?;
    let default_group = projects.len();
    let mut selected: Vec<String> = files.iter().map(|path| js::resolve(path)).collect();
    selected.sort_unstable();
    selected.dedup();
    let owners: FxHashMap<Arc<str>, usize> = assign_owners(&projects).into_iter().map(|job| (job.path, job.group)).collect();
    projects.push(Project { config_path: String::new(), files: Vec::new(), options: CompilerOptions::default() });
    let resolvers: Vec<Resolver> = projects.iter().map(|project| Resolver::new(&host, &project.options)).collect();
    let groups: Vec<Options> = resolvers.iter().map(|resolver| Options { modules: Modules::Planned(resolver), closure: false }).collect();
    let mut sizes = vec![0usize; projects.len()];
    let jobs: Vec<Job> = selected
        .iter()
        .map(|path| {
            let group = owners.get(path.as_str()).copied().unwrap_or(default_group);
            sizes[group] += 1;
            Job { path: path.as_str().into(), group }
        })
        .collect();
    let planned = PackageNames::new(&configs);
    let package_of = |path: &str| -> Arc<str> {
        match packages.get(path) {
            Some(name) => name.as_str().into(),
            None if owners.contains_key(path) => planned.of(path),
            None => "root".into(),
        }
    };
    let graphs = extract_all(&groups, jobs, &package_of).map_err(|(_, error)| error)?;
    let mut graphs: Vec<FileGraph> = graphs.into_iter().map(|(_, graph)| graph).collect();
    let snapshot = assemble(&mut graphs, root, EdgeOrder::Locale, &mut |_, _| {});
    Ok((snapshot, sizes.iter().map(|size| size.div_ceil(BATCH_FILES)).sum()))
}

/// Run the `scan` command.
pub fn run(project_dir: &str, db_path: &str, config_path: Option<&str>, include_patterns: &[String]) -> Result<()> {
    let started = Instant::now();
    let root = js::resolve(project_dir);
    let host = Host::new();
    let mut configs = discover_configs(&root);
    configs.sort_by(|left, right| js::utf16_compare(left, right));
    stage_line("project_discovery", None, elapsed_ms(started));
    let root_config = js::join(&root, "tsconfig.json");
    let has_root = std::fs::metadata(&root_config).is_ok_and(|metadata| metadata.is_file());
    let planning = Instant::now();
    let projects = if has_root {
        Some(vec![load_project(&host, &root_config)?]).filter(|projects| !projects[0].files.is_empty())
    } else if configs.len() > 1 {
        Some(configs.iter().map(|path| load_project(&host, path)).collect::<Result<Vec<_>>>()?)
    } else {
        None
    };
    let Scanned { mut snapshot, files } = match projects {
        Some(projects) => {
            stage_line("project_discovery", None, elapsed_ms(planning));
            scan_batched(&host, &root, &projects, has_root)?
        }
        None => scan_project(&host, &root)?,
    };
    drop(host);
    if let Some(config) = config::load(&root, config_path)?.filter(|config| !config.custom_edges.is_empty()) {
        let candidates: Vec<config::Candidate> = snapshot.nodes.iter().map(config::Candidate::from).collect();
        let imports: Vec<(Arc<str>, Arc<str>)> =
            snapshot.edges.iter().filter(|edge| edge.kind == "imports").map(|edge| (edge.source.clone(), edge.target.clone())).collect();
        let edges = config::apply(&candidates, &config.custom_edges, &imports)?;
        eprintln!("Applied {} custom edge(s) from config", edges.len());
        snapshot.edges.extend(edges);
    }
    let extra = add_included(&mut snapshot, &root, include_patterns);
    let (node_count, edge_count) = (snapshot.nodes.len(), snapshot.edges.len());
    memory::check("reach-rebuild")?;
    let persistence = Instant::now();
    persist::write_atomically(db_path, snapshot, files, &extra, &root)?;
    stage_line("persistence", None, elapsed_ms(persistence));
    eprintln!("Scanned {node_count} nodes, {edge_count} edges in {}ms", elapsed_ms(started));
    Ok(())
}

/// Add a file node for every `--include` match that is not in the graph.
fn add_included(snapshot: &mut Snapshot, root: &str, patterns: &[String]) -> Vec<String> {
    if patterns.is_empty() {
        return Vec::new();
    }
    let known: FxHashSet<Arc<str>> = snapshot.nodes.iter().filter(|node| node.kind == "file").map(|node| node.id.clone()).collect();
    let mut extra = Vec::new();
    for path in include::discover(root, patterns) {
        let id: Arc<str> = format!("file:{path}").into();
        if known.contains(&id) {
            continue;
        }
        snapshot.nodes.push(Node {
            id,
            kind: Cow::Borrowed("file"),
            name: js::basename(&path).to_string(),
            file_path: path.as_str().into(),
            line_start: Some(1),
            line_end: Some(1),
            package_id: Some("root".into()),
            ..Node::default()
        });
        extra.push(path);
    }
    eprintln!("Included {} file(s) from --include patterns", extra.len());
    extra
}
