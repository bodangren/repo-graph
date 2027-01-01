//! Project discovery, parallel extraction, and graph assembly.
//!
//! Every file is parsed once. Workers take files from one queue; when a root
//! configuration is scanned, the import closure grows the queue while the files
//! are extracted.

use crate::closure;
use crate::config;
use crate::contracts;
use crate::extract::{self, Call, FileGraph, Modules, Options, Use};
use crate::files;
use crate::include;
use crate::incremental;
use crate::js;
use crate::link::{self, Function, Linker, Target, TypeTarget};
use crate::memory;
use crate::meta;
use crate::model::{Edge, Error, Node, Result, Snapshot, Texts, Unresolved, fail};
use crate::persist::{self, ScannedFile};
use crate::tsconfig::{self, CompilerOptions};
use crate::tsresolve::{Host, Resolver};
use crate::watch;
use oxc_allocator::Allocator;
use rusqlite::Connection;
use rustc_hash::{FxHashMap, FxHashSet};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::VecDeque;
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
            } else if entry.name == "tsconfig.json" && (entry.is_file || files::is_file(&path)) {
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

/// The files that the extraction of one file adds to the queue.
type Follow<'f> = dyn Fn(usize, &mut FileGraph) -> Vec<Job> + Sync + 'f;

/// A full scan adds the import closure that the file gives.
fn follow_closure(group: usize, graph: &mut FileGraph) -> Vec<Job> {
    graph.closure.iter().map(|path| Job { path: path.as_str().into(), group }).collect()
}

/// Extract every queued file; `Err` names the options group that failed.
fn extract_all(
    groups: &[Options],
    jobs: Vec<Job>,
    package_of: &(dyn Fn(&str) -> Arc<str> + Sync),
    follow: &Follow,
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
                    for next in follow(job.group, &mut graph) {
                        if state.seen.insert(next.path.clone()) {
                            state.jobs.push_back(next);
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
    // Before the read, so that an edit after it leaves the record behind the file.
    let stat = files::stat(&job.path);
    let bytes = files::read(&*job.path).map_err(|error| Error::Message(js::io_error(&error, "open", &job.path)))?;
    let mut graph = extract::extract_file(allocator, job.path.clone(), package_of(&job.path), &bytes, options)?;
    if finished.fetch_add(1, Ordering::Relaxed) % BATCH_FILES == BATCH_FILES - 1 {
        memory::check("scan-batch")?;
    }
    graph.stat = stat;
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

/// Takes the unresolved rows of one file at a time, so that the rows of all files need not be in memory.
type Sink<'s> = dyn FnMut(&mut Vec<Unresolved>) -> Result<()> + 's;

/// [`assemble`] with the unresolved rows kept in the snapshot.
fn assemble_kept(graphs: &mut [FileGraph], root: &str, order: EdgeOrder, has_files: bool) -> Result<Snapshot> {
    let mut kept = Vec::new();
    let mut keep = |rows: &mut Vec<Unresolved>| {
        kept.append(rows);
        Ok(())
    };
    let mut snapshot = assemble(graphs, root, order, has_files, &mut keep, &mut |_, _| {})?;
    snapshot.unresolved = kept;
    Ok(snapshot)
}

/// Hold the command between the parse and the write of the records, until a writer of the named pipe closes it. A test
/// changes files in that time. A release build has no such pause.
fn hold_for_test() {
    #[cfg(debug_assertions)]
    if let Some(pipe) = std::env::var_os("REPO_GRAPH_TEST_HOLD") {
        let _ = std::fs::read(pipe);
    }
}

/// Merge per-file graphs and resolve every name that they use.
///
/// `has_files` tells whether the full scan of this root reads any file, not only the files in `graphs`.
fn assemble(
    graphs: &mut [FileGraph],
    root: &str,
    order: EdgeOrder,
    has_files: bool,
    rows: &mut Sink,
    observe: &mut dyn FnMut(&str, u64),
) -> Result<Snapshot> {
    let started = Instant::now();
    hold_for_test();
    let (env_nodes, env_edges) = if !has_files && order == EdgeOrder::Binary { Default::default() } else { contracts::env_file_contracts(root) };
    // Each call, reference, or type use gives at most one edge and one node. The rows are sized once, so no copy of them
    // exists at the peak.
    let calls: usize = graphs.iter().map(|graph| graph.calls.len() + graph.references.len() + graph.type_uses.len()).sum();
    let mut nodes: Vec<Node> = Vec::with_capacity(graphs.iter().map(|graph| graph.nodes.len()).sum::<usize>() + env_nodes.len() + calls);
    let mut edges: Vec<Edge> = Vec::with_capacity(graphs.iter().map(|graph| graph.edges.len()).sum::<usize>() + env_edges.len() + calls);
    let mut unresolved = Vec::new();
    let mut interfaces = Vec::with_capacity(graphs.len());
    let mut uses = Vec::new();
    let mut closures = Vec::new();
    let mut records = Vec::with_capacity(graphs.len());
    // Plain project files win over a scanned file of the same path.
    let env_files: FxHashSet<Arc<str>> = env_nodes.iter().filter(|node| node.kind == "file").map(|node| node.id.clone()).collect();
    let mut contract_ids: FxHashSet<Arc<str>> = FxHashSet::default();
    let mut add = |node: Node, nodes: &mut Vec<Node>| {
        if node.kind != "contract" || contract_ids.insert(node.id.clone()) {
            nodes.push(node);
        }
    };
    let mut texts = Texts::default();
    for (file, graph) in graphs.iter_mut().enumerate() {
        release_between(file);
        interfaces.push((graph.path.clone(), link::interface(graph, root)));
        records.push(ScannedFile::of(graph));
        if !graph.closure.is_empty() {
            closures.push((graph.path.clone(), std::mem::take(&mut graph.closure)));
        }
        uses.extend(graph.uses.take().map(|found| (graph.path.clone(), found)));
        for mut node in std::mem::take(&mut graph.nodes) {
            if !env_files.contains(&node.id) {
                texts.node(&mut node);
                add(node, &mut nodes);
            }
        }
        edges.extend(std::mem::take(&mut graph.edges).into_iter().map(|mut edge| {
            texts.edge(&mut edge);
            edge
        }));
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
    let merged = started.elapsed();
    // The merged file rows are freed, and call resolution is the peak of a scan.
    crate::memory::release_freed();
    let started = Instant::now();
    resolve_names(graphs, &mut nodes, &mut edges, &mut texts, rows)?;
    drop(texts);
    // Calls are resolved, so the lookup tables of the files can go before the sorts below.
    graphs.iter_mut().for_each(|graph| *graph = FileGraph::default());
    observe("call_resolution", elapsed_ms(started));
    let started = Instant::now() - merged;
    let edges = sort_edges(edges, order);
    nodes.sort_unstable_by(|left, right| {
        left.file_path.is_empty().cmp(&right.file_path.is_empty()).then_with(|| js::locale_compare(&left.id, &right.id)).then_with(|| left.id.cmp(&right.id))
    });
    observe("deduplication", elapsed_ms(started));
    Ok(Snapshot { nodes, edges, unresolved: Vec::new(), contract_unresolved: unresolved, interfaces, uses, closures, records, configured: config::Generator::default() })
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

/// The id of the node of a function of a package; the node is added on first use.
fn external_node(function: Function, known: &mut FxHashSet<Arc<str>>, nodes: &mut Vec<Node>, texts: &mut Texts) -> Arc<str> {
    let id = format!("external:{}:{}", function.module, function.export);
    if let Some(id) = known.get(id.as_str()) {
        return id.clone();
    }
    let id: Arc<str> = id.into();
    let name = if function.export == "default" { function.module } else { texts.get(&function.export) };
    let tags = Some(texts.get("[\"external\"]"));
    nodes.push(Node { id: id.clone(), kind: Cow::Borrowed("external"), name, tags, ..Node::default() });
    known.insert(id.clone());
    id
}

/// Metadata of a `calls` edge. `fields` are the members of the literal values of the call.
fn call_metadata(metadata: &mut String, resolution: &str, expression: &str, rule: Option<(&str, bool)>, fields: Option<&str>) {
    metadata.clear();
    metadata.push_str("{\"resolution\":\"");
    metadata.push_str(resolution);
    metadata.push_str("\",\"expression\":");
    js::push_json_string(metadata, expression);
    if let Some((rule, mapped)) = rule {
        metadata.push_str(",\"rule\":\"");
        metadata.push_str(rule);
        metadata.push('"');
        if mapped {
            metadata.push_str(",\"mapped_source\":true");
        }
    }
    if let Some(fields) = fields {
        metadata.push(',');
        metadata.push_str(fields);
    }
    metadata.push('}');
}

/// Metadata of a type edge that a rule gave.
fn rule_metadata<'m>(metadata: &'m mut String, (rule, mapped): (&str, bool)) -> &'m str {
    metadata.clear();
    metadata.push_str("{\"rule\":\"");
    metadata.push_str(rule);
    metadata.push('"');
    if mapped {
        metadata.push_str(",\"mapped_source\":true");
    }
    metadata.push('}');
    metadata
}

/// Files between two releases of freed memory. The extraction threads allocated what a loop over the files frees, so
/// the thread of the loop does not use that memory again.
const FILES_PER_RELEASE: usize = 256;

fn release_between(file: usize) {
    if file % FILES_PER_RELEASE == FILES_PER_RELEASE - 1 {
        memory::release_freed();
    }
}

/// The order of unresolved rows. Rows with the same first four values are one row, and the first one has the line.
fn row_key(row: &Unresolved) -> (&str, &str, &str, Option<&str>) {
    (&row.source, &row.kind, &row.expression, row.metadata.as_deref())
}

/// Resolve every call and reference against the symbols, imports, and exports of all files. A target is a declaration
/// of the repository or a function of a package; a name without one gives an unresolved row.
fn resolve_names(
    graphs: &mut [FileGraph],
    nodes: &mut Vec<Node>,
    edges: &mut Vec<Edge>,
    texts: &mut Texts,
    rows: &mut Sink,
) -> Result<()> {
    let found: Vec<_> = graphs
        .iter_mut()
        .map(|graph| {
            let calls = (std::mem::take(&mut graph.calls), std::mem::take(&mut graph.call_text));
            (calls, std::mem::take(&mut graph.owners), std::mem::take(&mut graph.references), std::mem::take(&mut graph.type_uses))
        })
        .collect();
    let mut tables = FxHashMap::default();
    let mut table_ids = FxHashSet::default();
    for graph in graphs.iter() {
        for (name, id) in &graph.tables {
            table_ids.insert(id);
            tables.entry((&*graph.package, name.as_str())).and_modify(|target| *target = None).or_insert(Some(id));
        }
    }
    let linker = Linker::new(graphs);
    let mut externals = FxHashSet::default();
    let mut metadata = String::new();
    let mut types: Vec<Edge> = Vec::new();
    for (file, (graph, ((mut calls, call_text), owners, references, type_uses))) in graphs.iter().zip(found).enumerate() {
        let mut unresolved = Vec::new();
        // The source of a call, and the name that `this` can refer to.
        let owner_of = |call: &Call| owners.get(call.owner as usize).map_or((&graph.file_id, ""), |owner| (&owner.id, &*owner.name));
        calls.sort_by(|left, right| left.start.cmp(&right.start).then_with(|| js::locale_compare(owner_of(left).0, owner_of(right).0)));
        for call in calls {
            let (source, name) = owner_of(&call);
            let expression = &call_text[call.expression.start as usize..call.expression.end as usize];
            let target = linker.target(file, expression, name, &call.root);
            // A name that is passed on counts only as a function or a class of the repository. `new` also counts as a
            // class of a package. Neither gives a row for a name that is not known.
            let is_counted = match &target {
                Target::Repository(answer) => {
                    let is_declaration = answer.target.starts_with("function:") || answer.target.starts_with("class:");
                    call.used_as == Use::Call || (is_declaration && answer.target != source)
                }
                Target::External(_) => call.used_as != Use::Value,
                Target::Unknown => call.used_as == Use::Call,
            };
            if !is_counted {
                continue;
            }
            let target = match target {
                Target::Repository(answer) => {
                    call_metadata(&mut metadata, "resolved", expression, answer.rule, None);
                    answer.target.clone()
                }
                Target::External(function) => {
                    call_metadata(&mut metadata, "external", expression, None, None);
                    external_node(function, &mut externals, nodes, texts)
                }
                Target::Unknown => {
                    let (expression, line) = (expression.into(), Some(call.line_start));
                    unresolved.push(Unresolved { source: source.clone(), kind: Cow::Borrowed("calls"), expression, line, metadata: None });
                    continue;
                }
            };
            let (kind, metadata) = match call.used_as {
                Use::Value => ("references", None),
                Use::Call | Use::New => ("calls", Some(texts.get(&metadata))),
            };
            edges.push(Edge { source: source.clone(), target, kind: Cow::Borrowed(kind), metadata });
        }
        for reference in references {
            if reference.table {
                let source = reference.source;
                let kind = Cow::Borrowed(reference.kind);
                if let Some(Some(target)) = tables.get(&(&*graph.package, &*reference.expression)) {
                    edges.push(Edge { source, target: Arc::clone(target), kind, metadata: None });
                } else {
                    unresolved.push(Unresolved { source, kind, expression: reference.expression.into(), line: None, metadata: None });
                }
                continue;
            }
            let braced = |fields: &String| Arc::<str>::from(format!("{{{fields}}}"));
            let (target, metadata) = match linker.target(file, &reference.expression, "", &reference.root) {
                Target::Repository(answer) if !reference.source.starts_with("field:") || !table_ids.contains(answer.target) => {
                    (answer.target.clone(), reference.fields.as_ref().map(braced))
                }
                Target::External(function) => {
                    // Only a `calls` edge says how its target was found.
                    let found = (reference.kind == "calls").then(|| {
                        call_metadata(&mut metadata, "external", &reference.expression, None, reference.fields.as_deref());
                        texts.get(&metadata)
                    });
                    (external_node(function, &mut externals, nodes, texts), found)
                }
                Target::Unknown | Target::Repository(_) => {
                    let metadata = reference.fields.as_ref().map(braced);
                    let (source, expression) = (reference.source, reference.expression.into());
                    unresolved.push(Unresolved { source, kind: Cow::Borrowed(reference.kind), expression, line: None, metadata });
                    continue;
                }
            };
            edges.push(Edge { source: reference.source, target, kind: Cow::Borrowed(reference.kind), metadata });
        }
        for used in type_uses {
            let (source, name) = owners.get(used.owner as usize).map_or((&graph.file_id, ""), |owner| (&owner.id, &*owner.name));
            let written = &call_text[used.name.start as usize..used.name.end as usize];
            let kind = used.position.edge();
            let (target, metadata) = match linker.type_target(file, used.position, written, name, used.root.as_deref()) {
                TypeTarget::Repository(answer) => {
                    (answer.target.clone(), answer.rule.map(|rule| texts.get(rule_metadata(&mut metadata, rule))))
                }
                TypeTarget::External(function) => (external_node(function, &mut externals, nodes, texts), None),
                TypeTarget::Missing => {
                    let (source, expression) = (source.clone(), written.into());
                    unresolved.push(Unresolved { source, kind: Cow::Borrowed(kind), expression, line: None, metadata: None });
                    continue;
                }
                TypeTarget::Nothing => continue,
            };
            // A declaration that names itself does not use another one.
            if target != *source {
                types.push(Edge { source: source.clone(), target, kind: Cow::Borrowed(kind), metadata });
            }
        }
        // One edge for each pair of nodes and type: without metadata if a use is direct, else with the smallest text.
        types.sort_unstable_by(|left, right| edge_key(left).cmp(&edge_key(right)));
        types.dedup_by(|next, first| next.source == first.source && next.target == first.target && next.kind == first.kind);
        edges.append(&mut types);
        unresolved.sort_by(|left, right| {
            row_key(left).cmp(&row_key(right)).then_with(|| left.line.unwrap_or(u32::MAX).cmp(&right.line.unwrap_or(u32::MAX)))
        });
        unresolved.dedup_by(|next, first| row_key(next) == row_key(first));
        rows(&mut unresolved)?;
        release_between(file);
    }
    Ok(())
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

fn finish(graphs: Vec<FileGraph>, root: &str, order: EdgeOrder, rows: &mut Sink) -> Result<Scanned> {
    let mut graphs = graphs;
    let has_files = !graphs.is_empty();
    let mut snapshot = assemble(&mut graphs, root, order, has_files, rows, &mut |stage, elapsed| stage_line(stage, None, elapsed))?;
    let files = std::mem::take(&mut snapshot.records);
    Ok(Scanned { snapshot, files })
}

fn extract_batched(host: &Host, root: &str, projects: &[Project], closure: bool) -> Result<Vec<FileGraph>> {
    let resolvers: Vec<Resolver> = projects.iter().map(|project| Resolver::new(host, &project.options).in_workspace(root)).collect();
    let groups: Vec<Options> = resolvers.iter().map(|resolver| Options { root, modules: Modules::Planned(resolver), closure }).collect();
    let configs: Vec<String> = projects.iter().map(|project| project.config_path.clone()).collect();
    let packages = PackageNames::new(&configs);
    let graphs = extract_all(&groups, assign_owners(projects), &|path| packages.of(path), &follow_closure)
        .map_err(|(group, error)| Error::Message(format!("Could not scan TypeScript configuration {}: {error}", projects[group].config_path)))?;
    report_batches(&graphs, projects);
    Ok(graphs.into_iter().map(|(_, graph)| graph).collect())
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
            } else if (entry.name.ends_with(".ts") || entry.name.ends_with(".tsx")) && (entry.is_file || files::is_file(&path)) {
                // A pipe would make the read wait, and a socket or a link to nothing would fail it.
                files.push(path);
            }
        }
    }
    visit(root, &mut files);
    files.retain(|path| !include::SKIP_DIRECTORIES.iter().any(|name| path.contains(&format!("/{name}/"))));
    (files, Vec::new())
}

fn scan_project(host: &Host, root: &str, files: Vec<String>, configs: &[String]) -> Result<Vec<FileGraph>> {
    let packages = PackageNames::new(configs);
    let graphs = extract_project(host, root, files, &CompilerOptions::default(), &|path| packages.of(path))?;
    for (stage, time) in STAGES.iter().zip(sum_times(graphs.iter())) {
        stage_line(stage, None, to_ms(time));
    }
    Ok(graphs)
}

/// Extract files with the import rules of one in-memory Project.
fn extract_project(
    host: &Host,
    root: &str,
    mut files: Vec<String>,
    options: &CompilerOptions,
    package_of: &(dyn Fn(&str) -> Arc<str> + Sync),
) -> Result<Vec<FileGraph>> {
    files.sort_unstable();
    files.dedup();
    let jobs: Vec<Job> = files.into_iter().map(|path| Job { path: path.into(), group: 0 }).collect();
    let indexed: FxHashSet<Arc<str>> = jobs.iter().map(|job| job.path.clone()).collect();
    let resolver = Resolver::new(host, options).in_workspace(root);
    let groups = [Options { root, modules: Modules::Project { resolver: &resolver, indexed: &indexed }, closure: false }];
    let graphs = extract_all(&groups, jobs, package_of, &follow_closure).map_err(|(_, error)| error)?;
    Ok(graphs.into_iter().map(|(_, graph)| graph).collect())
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
    let mut graphs = extract_project(&host, &root, files, &options, &|_| "root".into())?;
    let has_files = !graphs.is_empty();
    let mut snapshot = assemble_kept(&mut graphs, &root, EdgeOrder::Locale, has_files)?;
    let scanned = std::mem::take(&mut snapshot.records);
    Ok((snapshot, scanned))
}

/// Deepest directory that holds every file.
fn common_directory(files: &[String]) -> &str {
    let mut directory = files.first().map_or("/", |file| js::dirname(file));
    while directory != "/" && !files.iter().all(|file| file.strip_prefix(directory).is_some_and(|rest| rest.starts_with('/'))) {
        directory = js::dirname(directory);
    }
    directory
}

/// How a full scan of a root reads its files.
enum Layout {
    /// One Project for each configuration; `closure` adds the files that the imports of a root configuration reach.
    Batched { projects: Vec<Project>, closure: bool },
    /// One in-memory Project.
    Single { files: Vec<String>, configs: Vec<String> },
}

fn layout(host: &Host, root: &str) -> Result<Layout> {
    let mut configs = discover_configs(root);
    configs.sort_by(|left, right| js::utf16_compare(left, right));
    let root_config = js::join(root, "tsconfig.json");
    if std::fs::metadata(&root_config).is_ok_and(|metadata| metadata.is_file()) {
        let project = load_project(host, &root_config)?;
        if !project.files.is_empty() {
            return Ok(Layout::Batched { projects: vec![project], closure: true });
        }
    } else if configs.len() > 1 {
        let projects = configs.iter().map(|path| load_project(host, path)).collect::<Result<Vec<_>>>()?;
        return Ok(Layout::Batched { projects, closure: false });
    }
    let (files, configs) = project_files(host, root);
    Ok(Layout::Single { files, configs })
}

/// The files that an update reads.
pub struct Subset<'a> {
    /// Files to scan. The declarations that their calls can reach are added.
    pub files: &'a [String],
    /// Files whose rows the update replaces.
    pub affected: &'a [String],
    /// Files that the graph holds.
    pub stored: &'a FxHashSet<String>,
    /// Scan every file that a full scan reads, because a configuration changed.
    pub is_everything: bool,
}

/// The rows that an update publishes.
pub struct Partial {
    pub snapshot: Snapshot,
    /// Files that were read. Only they get a freshness record.
    pub read: Vec<Arc<str>>,
    pub batches: usize,
}

/// What a plan compares of one file.
pub struct Surface {
    pub path: Arc<str>,
    pub interface: String,
    /// Ids of the nodes of the file.
    pub nodes: FxHashSet<Arc<str>>,
}

/// The files of a root, read as a full scan of the root reads them.
///
/// A file that a full scan skips is skipped here too.
pub struct Reader {
    host: Host,
    root: String,
    layout: Layout,
}

/// The graphs of the files that a [`Reader`] read.
struct Extracted {
    graphs: Vec<FileGraph>,
    order: EdgeOrder,
    has_files: bool,
    batches: usize,
}

impl Reader {
    /// Find the projects of `root`.
    pub fn open(root: &str) -> Result<Self> {
        let host = Host::new();
        let root = js::resolve(root);
        let layout = layout(&host, &root)?;
        Ok(Self { host, root, layout })
    }

    pub fn take_extended(&self) -> Vec<(String, watch::Stamp)> {
        self.host.take_extended()
    }

    /// Scan a part of the files.
    pub fn scan_subset(&self, subset: &Subset) -> Result<Partial> {
        let Extracted { mut graphs, order, has_files, batches } = self.extract(subset, true)?;
        let read = graphs.iter().map(|graph| graph.path.clone()).collect();
        let snapshot = assemble_kept(&mut graphs, &self.root, order, has_files)?;
        Ok(Partial { snapshot, read, batches })
    }

    /// The files of `specifiers` with a specifier that resolves to one of `targets`.
    pub fn importers_of(&self, specifiers: &[(String, Vec<String>)], targets: &FxHashSet<&str>) -> Vec<String> {
        let Self { host, root, layout } = self;
        let projects: &[Project] = match layout {
            Layout::Batched { projects, .. } => projects,
            Layout::Single { .. } => &[],
        };
        let owners: FxHashMap<Arc<str>, usize> = assign_owners(projects).into_iter().map(|job| (job.path, job.group)).collect();
        let default = CompilerOptions::default();
        let options: Vec<&CompilerOptions> =
            if projects.is_empty() { vec![&default] } else { projects.iter().map(|project| &project.options).collect() };
        let resolvers: Vec<Resolver> = options.iter().map(|options| Resolver::new(host, options).in_workspace(root)).collect();
        // Files of one directory resolve a specifier alike.
        let mut known: FxHashMap<(usize, &str, &str), bool> = FxHashMap::default();
        let mut found = Vec::new();
        for (path, specifiers) in specifiers {
            let group = owners.get(path.as_str()).copied().unwrap_or(0);
            let is_named = specifiers.iter().any(|specifier| {
                *known.entry((group, js::dirname(path), specifier)).or_insert_with(|| {
                    resolvers[group].resolve_source(specifier, path).is_some_and(|(file, _)| targets.contains(js::resolve(&file).as_str()))
                })
            });
            if is_named {
                found.push(path.clone());
            }
        }
        found
    }

    /// Whether a configuration of the root lists the file.
    pub fn listed(&self) -> FxHashSet<Arc<str>> {
        match &self.layout {
            Layout::Batched { projects, .. } => assign_owners(projects).into_iter().map(|job| job.path).collect(),
            Layout::Single { files, .. } => files.iter().map(|path| path.as_str().into()).collect(),
        }
    }

    /// Whether a scan also reads the files that the imports of the listed files reach.
    pub fn follows_imports(&self) -> bool {
        matches!(self.layout, Layout::Batched { closure: true, .. })
    }

    /// The [`Surface`] of each named file that a full scan reads, without the files that it imports.
    pub fn interfaces(&self, subset: &Subset) -> Result<Vec<Surface>> {
        let extracted = self.extract(subset, false)?;
        let surface = |graph: &FileGraph| Surface {
            path: graph.path.clone(),
            interface: link::interface(graph, &self.root),
            nodes: graph.nodes.iter().map(|node| node.id.clone()).collect(),
        };
        Ok(extracted.graphs.iter().map(surface).collect())
    }

    /// Read the files of `subset`, and with `is_following` the files that resolution needs.
    fn extract(&self, subset: &Subset, is_following: bool) -> Result<Extracted> {
    let Self { host, root, layout } = self;
    let (projects, closure, listed, configs): (&[Project], bool, &[String], Vec<String>) = match layout {
        Layout::Batched { projects, closure } => (projects, *closure, &[], projects.iter().map(|project| project.config_path.clone()).collect()),
        Layout::Single { files, configs } => (&[], false, files, configs.clone()),
    };
    let is_batched = matches!(layout, Layout::Batched { .. });
    let owners: FxHashMap<Arc<str>, usize> = if is_batched {
        assign_owners(projects).into_iter().map(|job| (job.path, job.group)).collect()
    } else {
        listed.iter().map(|path| (path.as_str().into(), 0)).collect()
    };
    // The closure of a root configuration reaches files that it does not list. A scan stored them.
    let group_of = |path: &str| {
        owners.get(path).copied().or_else(|| (closure && subset.stored.contains(path) && files::is_file(path)).then_some(0))
    };
    let mut selected: Vec<&str> = subset.files.iter().map(String::as_str).collect();
    if subset.is_everything {
        selected.extend(owners.keys().map(|path| &**path));
    }
    selected.sort_unstable();
    selected.dedup();
    let jobs: Vec<Job> = selected.iter().filter_map(|path| Some(Job { path: (*path).into(), group: group_of(path)? })).collect();
    let mut sizes = vec![0usize; projects.len().max(1)];
    for job in &jobs {
        sizes[job.group] += 1;
    }

    let indexed: FxHashSet<Arc<str>> = owners.keys().cloned().collect();
    let default = CompilerOptions::default();
    let options: Vec<&CompilerOptions> =
        if is_batched { projects.iter().map(|project| &project.options).collect() } else { vec![&default] };
    let resolvers: Vec<Resolver> = options.iter().map(|options| Resolver::new(host, options).in_workspace(root)).collect();
    let groups: Vec<Options> = resolvers
        .iter()
        .map(|resolver| {
            let modules = if is_batched { Modules::Planned(resolver) } else { Modules::Project { resolver, indexed: &indexed } };
            Options { root, modules, closure }
        })
        .collect();

    let affected: FxHashSet<&str> = subset.affected.iter().map(String::as_str).collect();
    let follow = |group: usize, graph: &mut FileGraph| {
        if !is_following {
            return Vec::new();
        }
        // A file that the graph does not hold is new, so all its rows are written.
        let is_caller = affected.contains(&*graph.path) || !subset.stored.contains(&*graph.path);
        let mut next = follow_closure(group, graph);
        if !is_caller {
            next.clear();
        }
        next.extend(graph.context(is_caller).into_iter().filter_map(|path| Some(Job { path: path.into(), group: group_of(path)? })));
        next
    };
    let packages = PackageNames::new(&configs);
    let graphs = extract_all(&groups, jobs, &|path| packages.of(path), &follow).map_err(|(_, error)| error)?;
    let graphs: Vec<FileGraph> = graphs.into_iter().map(|(_, graph)| graph).collect();
    let order = if is_batched { EdgeOrder::Binary } else { EdgeOrder::Locale };
    let batches = sizes.iter().map(|size| size.div_ceil(BATCH_FILES)).sum();
    Ok(Extracted { graphs, order, has_files: !owners.is_empty(), batches })
    }
}

/// What a scan was asked for beyond the files of the project. An update repeats it.
#[derive(Default)]
pub struct ScanOptions {
    /// Absolute path of `--config`.
    pub config: Option<String>,
    /// Patterns of `--include`.
    pub include: Vec<String>,
}

impl ScanOptions {
    /// The options that a database records; none when it records none.
    pub fn stored(db: &Connection) -> Self {
        let stored = meta::get(db, persist::OPTIONS_KEY).ok().flatten();
        let value: Value = stored.and_then(|text| js::parse_json(&text).ok()).unwrap_or_default();
        let include = value["include"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        Self { config: value["config"].as_str().map(str::to_string), include }
    }

    fn to_meta(&self) -> Option<String> {
        let is_empty = self.config.is_none() && self.include.is_empty();
        (!is_empty).then(|| js::stringify(&json!({ "config": self.config, "include": self.include })))
    }
}

/// Run the `scan` command.
pub fn run(project_dir: &str, db_path: &str, config_path: Option<&str>, include_patterns: &[String]) -> Result<()> {
    let started = Instant::now();
    let root = files::real_path(&js::resolve(project_dir));
    let host = Host::new();
    // Before the projects, so that a file that appears during the scan is new later.
    let watched = watch::Scanned::take(&root, include_patterns, config_path);
    stage_line("project_discovery", None, elapsed_ms(started));
    let planning = Instant::now();
    let mut spill = persist::Spill::create(db_path)?;
    let rows: &mut Sink = &mut |rows| spill.write(rows);
    // The files that a configuration lists, when the scan also reads the files that their imports reach.
    let mut listed: FxHashSet<Arc<str>> = FxHashSet::default();
    let (graphs, order, count) = match layout(&host, &root)? {
        Layout::Batched { projects, closure } => {
            stage_line("project_discovery", None, elapsed_ms(planning));
            if closure {
                listed.extend(assign_owners(&projects).into_iter().map(|job| job.path));
            }
            (extract_batched(&host, &root, &projects, closure)?, EdgeOrder::Binary, Some(projects.len()))
        }
        Layout::Single { files, configs } => (scan_project(&host, &root, files, &configs)?, EdgeOrder::Locale, None),
    };
    let extended = host.take_extended();
    drop(host);
    memory::release_freed();
    let Scanned { mut snapshot, files } = finish(graphs, &root, order, rows)?;
    if let Some(count) = count {
        eprintln!("Scanned {count} TypeScript configurations with at most 1 active Project");
    }
    // Taken before the file is read, so a change during the scan is found by the next update.
    let config_hash = config::content_hash(&root, config_path);
    if let Some(config) = config::load(&root, config_path)?.filter(|config| !config.custom_edges.is_empty()) {
        snapshot.configured = config::Generator::new(config.custom_edges, &snapshot.nodes, &snapshot.edges);
    }
    let extra = add_included(&mut snapshot, include::discover(&root, include_patterns), include_patterns);
    let (node_count, edge_count) = (snapshot.nodes.len(), snapshot.edges.len());
    let known: FxHashSet<&str> = files.iter().map(|file| &*file.path).chain(extra.iter().map(String::as_str)).collect();
    let unknown = include::unknown_typescript(&root, &known);
    drop(known);
    memory::check("reach-rebuild")?;
    let persistence = Instant::now();
    let options = ScanOptions { config: config_path.map(js::resolve), include: include_patterns.to_vec() };
    let records = [
        (persist::CLOSURE_KEY, closure::to_meta(&closure::unlisted(snapshot.closures.iter(), &listed), &root)),
        (persist::OPTIONS_KEY, options.to_meta()),
        (persist::INCLUDED_KEY, included_meta(extra.clone())),
        (persist::CONFIG_HASH_KEY, config_hash),
    ];
    let records: Vec<(&str, String)> = records.into_iter().filter_map(|(key, value)| Some((key, value?))).collect();
    let added = persist::write_atomically(db_path, snapshot, Some(spill), files, &extra, &root, &records, (watched, extended))?;
    stage_line("persistence", None, elapsed_ms(persistence));
    eprintln!("Scanned {node_count} nodes, {} edges in {}ms", edge_count + added, elapsed_ms(started));
    if unknown > 0 {
        eprintln!("{unknown} TypeScript files are in no tsconfig.json and are not in the graph.");
    }
    Ok(())
}

/// The value of [`persist::INCLUDED_KEY`]; `None` when no file is only a file node.
pub fn included_meta(mut files: Vec<String>) -> Option<String> {
    incremental::sort_unique(&mut files);
    (!files.is_empty()).then(|| js::stringify(&json!(files)))
}

/// The files that the graph holds as `--include` file nodes.
pub fn stored_included(db: &Connection) -> FxHashSet<String> {
    let stored = meta::get(db, persist::INCLUDED_KEY).ok().flatten();
    let value: Value = stored.and_then(|text| js::parse_json(&text).ok()).unwrap_or_default();
    value.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
}

/// Add a file node for every match of the `--include` patterns that is not in the snapshot, and return those files.
pub fn add_included(snapshot: &mut Snapshot, matches: Vec<String>, patterns: &[String]) -> Vec<String> {
    if patterns.is_empty() {
        return Vec::new();
    }
    let known: FxHashSet<Arc<str>> = snapshot.nodes.iter().filter(|node| node.kind == "file").map(|node| node.id.clone()).collect();
    let mut extra = Vec::new();
    for path in matches {
        let id: Arc<str> = format!("file:{path}").into();
        if known.contains(&id) {
            continue;
        }
        snapshot.nodes.push(Node {
            id,
            kind: Cow::Borrowed("file"),
            name: js::basename(&path).to_string().into(),
            file_path: path.as_str().into(),
            line_start: Some(1),
            line_end: Some(1),
            package_id: Some("root".into()),
            ..Node::default()
        });
        extra.push(path);
    }
    if !crate::update::is_refresh() {
        eprintln!("Included {} file(s) from --include patterns", extra.len());
    }
    extra
}
