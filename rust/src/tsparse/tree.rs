//! The syntax tree of the TypeScript parser, in one arena.

use std::borrow::Cow;

use super::kind::Kind;

/// Index of a node.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Id(u32);

/// Index of a node list.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct List(u32);

/// One child property of a node.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Slot {
    /// The property is `undefined`.
    None,
    /// A single node.
    Node(Id),
    /// A `NodeArray`.
    List(List),
}

impl From<Id> for Slot {
    fn from(id: Id) -> Self {
        Self::Node(id)
    }
}

impl From<List> for Slot {
    fn from(list: List) -> Self {
        Self::List(list)
    }
}

impl<T: Into<Slot>> From<Option<T>> for Slot {
    fn from(value: Option<T>) -> Self {
        value.map_or(Self::None, Into::into)
    }
}

/// `let` (`NodeFlags.Let`).
pub const LET: u16 = 1;
/// `const` (`NodeFlags.Const`).
pub const CONST: u16 = 2;
/// `using`, and with [`CONST`] `await using` (`NodeFlags.Using`).
pub const USING: u16 = 4;
/// `namespace a.b` part (`NodeFlags.NestedNamespace`).
pub const NESTED_NAMESPACE: u16 = 8;
/// `namespace` instead of `module` (`NodeFlags.Namespace`).
pub const NAMESPACE: u16 = 32;
/// Part of an optional chain (`NodeFlags.OptionalChain`).
pub const OPTIONAL_CHAIN: u16 = 64;
/// `declare global` (`NodeFlags.GlobalAugmentation`).
pub const GLOBAL: u16 = 2048;
/// `import type`, `export type`, and `type` in a specifier.
pub const TYPE_ONLY: u16 = 1 << 12;
/// `export =` instead of `export default`.
pub const EXPORT_EQUALS: u16 = 1 << 13;
/// `T?` or `T!` instead of `?T` or `!T`.
pub const POSTFIX: u16 = 1 << 14;
/// `typeof import(...)`.
pub const TYPE_OF: u16 = 1 << 15;
/// The value of a string or template has lone surrogates in the notation of oxc.
pub const LONE_SURROGATES: u16 = 1 << 9;
/// The string, template, or regular expression has no end.
pub const UNTERMINATED: u16 = 1 << 10;

/// A syntax node or token.
#[derive(Clone, Copy)]
pub struct Node {
    /// Syntax kind.
    pub kind: Kind,
    /// Operator or keyword of kinds that store one, `Unknown` for all others.
    pub operator: Kind,
    /// Node flags.
    pub flags: u16,
    /// Position before the leading trivia.
    pub pos: usize,
    /// End position.
    pub end: usize,
    text: u32,
    slots: u32,
    slot_count: u32,
}

struct ListData {
    pos: usize,
    end: usize,
    first: u32,
    len: u32,
    missing: bool,
}

/// Sizes of the arena, to drop the nodes of a failed speculation.
#[derive(Clone, Copy)]
pub struct Mark {
    nodes: usize,
    slots: usize,
    lists: usize,
    items: usize,
    texts: usize,
}

/// All nodes of one source text.
pub struct Tree<'s> {
    /// The source text.
    pub source: &'s str,
    nodes: Vec<Node>,
    slots: Vec<Slot>,
    lists: Vec<ListData>,
    items: Vec<Id>,
    texts: Vec<Cow<'s, str>>,
}

impl<'s> Tree<'s> {
    /// Create an empty tree.
    pub fn new(source: &'s str) -> Self {
        Self { source, nodes: Vec::new(), slots: Vec::new(), lists: Vec::new(), items: Vec::new(), texts: vec![Cow::Borrowed("")] }
    }

    /// Current sizes.
    pub fn mark(&self) -> Mark {
        Mark {
            nodes: self.nodes.len(),
            slots: self.slots.len(),
            lists: self.lists.len(),
            items: self.items.len(),
            texts: self.texts.len(),
        }
    }

    /// Drop everything added after a mark.
    pub fn truncate(&mut self, mark: Mark) {
        self.nodes.truncate(mark.nodes);
        self.slots.truncate(mark.slots);
        self.lists.truncate(mark.lists);
        self.items.truncate(mark.items);
        self.texts.truncate(mark.texts);
    }

    /// Add a node. The slots are the children in the order of `forEachChild`.
    pub fn add(&mut self, kind: Kind, pos: usize, end: usize, slots: &[Slot]) -> Id {
        let first = self.slots.len() as u32;
        self.slots.extend_from_slice(slots);
        self.nodes.push(Node { kind, operator: Kind::Unknown, flags: 0, pos, end, text: 0, slots: first, slot_count: slots.len() as u32 });
        Id(self.nodes.len() as u32 - 1)
    }

    /// Give a node a text.
    pub fn set_text(&mut self, id: Id, text: Cow<'s, str>) {
        self.nodes[id.0 as usize].text = self.texts.len() as u32;
        self.texts.push(text);
    }

    /// Add a list.
    pub fn add_list(&mut self, items: &[Id], pos: usize, end: usize, missing: bool) -> List {
        let first = self.items.len() as u32;
        self.items.extend_from_slice(items);
        self.lists.push(ListData { pos, end, first, len: items.len() as u32, missing });
        List(self.lists.len() as u32 - 1)
    }

    /// Change a node.
    pub fn node_mut(&mut self, id: Id) -> &mut Node {
        &mut self.nodes[id.0 as usize]
    }

    /// A node.
    pub fn node(&self, id: Id) -> &Node {
        &self.nodes[id.0 as usize]
    }

    /// Kind of a node.
    pub fn kind(&self, id: Id) -> Kind {
        self.node(id).kind
    }

    /// Text of an identifier or literal, empty for all others.
    pub fn text(&self, id: Id) -> &Cow<'s, str> {
        &self.texts[self.node(id).text as usize]
    }

    /// All child properties of a node.
    pub fn slots(&self, id: Id) -> &[Slot] {
        let node = self.node(id);
        &self.slots[node.slots as usize..][..node.slot_count as usize]
    }

    /// Child property that holds a node.
    pub fn child(&self, id: Id, slot: usize) -> Option<Id> {
        match self.slots(id).get(slot) {
            Some(Slot::Node(child)) => Some(*child),
            _ => None,
        }
    }

    /// Child property that holds a list.
    pub fn list(&self, id: Id, slot: usize) -> Option<List> {
        match self.slots(id).get(slot) {
            Some(Slot::List(list)) => Some(*list),
            _ => None,
        }
    }

    /// Nodes of a list.
    pub fn items(&self, list: List) -> &[Id] {
        let list = &self.lists[list.0 as usize];
        &self.items[list.first as usize..][..list.len as usize]
    }

    /// Nodes of a list property, empty if it is `undefined`.
    pub fn children(&self, id: Id, slot: usize) -> &[Id] {
        self.list(id, slot).map_or(&[], |list| self.items(list))
    }

    /// Start and end of a list.
    pub fn list_range(&self, list: List) -> (usize, usize) {
        let list = &self.lists[list.0 as usize];
        (list.pos, list.end)
    }

    /// True for a list whose opening bracket is missing.
    pub fn is_missing_list(&self, list: List) -> bool {
        self.lists[list.0 as usize].missing
    }

    /// True for a node that the parser added without any text.
    pub fn is_missing(&self, id: Id) -> bool {
        let node = self.node(id);
        node.pos == node.end && node.kind != Kind::EndOfFileToken
    }

    /// Call a function for each direct child, in the order of `forEachChild`.
    pub fn for_each_child(&self, id: Id, visit: &mut dyn FnMut(Id)) {
        for slot in self.slots(id) {
            match slot {
                Slot::None => {}
                Slot::Node(child) => visit(*child),
                Slot::List(list) => self.items(*list).iter().for_each(|child| visit(*child)),
            }
        }
    }
}
