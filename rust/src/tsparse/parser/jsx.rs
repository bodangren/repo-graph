//! JSX elements, attributes, and children.

use super::*;

impl Parser<'_> {
    /// Parse an element, self-closing element, or fragment.
    ///
    /// `parent` is the opening element around a child. Adjacent elements in an expression are joined with a missing comma, unless the
    /// element is an operand (`operand`).
    pub(super) fn parse_jsx_element(&mut self, in_expression: bool, parent: Option<Id>, operand: bool) -> Id {
        self.parse_jsx_element_after(in_expression, parent, operand, None)
    }

    /// The same, with the position of the first of several adjacent elements, where all errors about them are.
    fn parse_jsx_element_after(&mut self, in_expression: bool, parent: Option<Id>, operand: bool, first: Option<usize>) -> Id {
        let pos = self.pos();
        let opening = self.parse_jsx_opening(in_expression);
        let element = match self.tree.kind(opening) {
            Kind::JsxOpeningElement => self.parse_jsx_children_and_closing(pos, opening, in_expression, parent),
            Kind::JsxOpeningFragment => {
                let children = self.parse_jsx_children(opening);
                let closing = self.parse_jsx_closing_fragment(in_expression);
                self.finish(Kind::JsxFragment, pos, &[opening.into(), children.into(), closing.into()])
            }
            _ => opening,
        };
        if operand || !in_expression || !self.at(Kind::LessThanToken) {
            return element;
        }
        // The speculative parse always gives a node.
        let first = first.unwrap_or(pos);
        let right = self.parse_jsx_element_after(true, None, false, Some(first));
        let node_pos = self.tree.node(right).pos;
        let comma = self.tree.add(Kind::CommaToken, node_pos, node_pos, &[]);
        self.scanner.error(skip_trivia(self.tree.source, first), "JSX expressions must have one parent element.");
        self.finish(Kind::BinaryExpression, pos, &[element.into(), comma.into(), right.into()])
    }

    fn tag_name(&self, element: Id) -> Id {
        self.tree.child(element, 0).unwrap_or(element)
    }

    /// True if an element is closed by a tag with another name.
    fn is_closed_by_other_tag(&self, element: Id) -> Option<Id> {
        let (opening, closing) = (self.tree.child(element, 0)?, self.tree.child(element, 2)?);
        let closing_name = self.tag_name(closing);
        (self.tree.kind(element) == Kind::JsxElement && !self.same_tag(self.tag_name(opening), closing_name)).then_some(closing_name)
    }

    fn parse_jsx_children_and_closing(&mut self, pos: usize, opening: Id, in_expression: bool, parent: Option<Id>) -> Id {
        let mut children = self.parse_jsx_children(opening);
        let name = self.tag_name(opening);
        let last = self.tree.items(children).last().copied();
        let stolen = last.filter(|last| self.is_closed_by_other_tag(*last).is_some_and(|closing| self.same_tag(name, closing)));
        let closing = if let (Some(last), Some(closing)) = (stolen, stolen.and_then(|last| self.tree.child(last, 2))) {
            // The closing tag of the last child belongs to this element. The child ends after its own children.
            let last_opening = self.tree.child(last, 0);
            let last_children = self.tree.list(last, 1);
            let end = last_children.map_or(pos, |list| self.tree.list_range(list).1);
            let missing_name = self.tree.add(Kind::Identifier, end, end, &[]);
            let missing_closing = self.tree.add(Kind::JsxClosingElement, end, end, &[missing_name.into()]);
            let last_pos = last_opening.map_or(pos, |id| self.tree.node(id).pos);
            let slots = [last_opening.into(), last_children.into(), missing_closing.into()];
            let last = self.tree.add(Kind::JsxElement, last_pos, end, &slots);
            let mut items = self.tree.items(children).to_vec();
            items.pop();
            items.push(last);
            children = self.tree.add_list(&items, self.tree.list_range(children).0, end, false);
            closing
        } else {
            let closing = self.parse_jsx_closing_element(opening, in_expression);
            let closing_name = self.tag_name(closing);
            if !self.same_tag(name, closing_name) {
                let is_parent = parent.is_some_and(|parent| {
                    self.tree.kind(parent) == Kind::JsxOpeningElement && self.same_tag(closing_name, self.tag_name(parent))
                });
                let (reported, text) = if is_parent {
                    (name, "JSX element '{0}' has no corresponding closing tag.")
                } else {
                    (closing_name, "Expected corresponding JSX closing tag for '{0}'.")
                };
                self.scanner.error_with(self.tree.node(reported).pos, text, self.source_text(name));
            }
            closing
        };
        self.finish(Kind::JsxElement, pos, &[opening.into(), children.into(), closing.into()])
    }

    /// `tagNamesAreEquivalent`.
    fn same_tag(&self, left: Id, right: Id) -> bool {
        if self.tree.kind(left) != self.tree.kind(right) {
            return false;
        }
        let both = |slot: usize| Some((self.tree.child(left, slot)?, self.tree.child(right, slot)?));
        let same_text = |slot: usize| both(slot).is_some_and(|(left, right)| self.tree.text(left) == self.tree.text(right));
        match self.tree.kind(left) {
            Kind::Identifier => self.tree.text(left) == self.tree.text(right),
            Kind::ThisKeyword => true,
            Kind::JsxNamespacedName => same_text(0) && same_text(1),
            _ => same_text(2) && both(0).is_some_and(|(left, right)| self.same_tag(left, right)),
        }
    }

    fn parse_jsx_child(&mut self, opening: Id) -> Option<Id> {
        match self.token {
            Kind::EndOfFileToken => {
                if self.tree.kind(opening) == Kind::JsxOpeningFragment {
                    self.scanner.error(self.tree.node(opening).pos, "JSX fragment has no corresponding closing tag.");
                } else {
                    let tag = self.tag_name(opening);
                    let node = self.tree.node(tag);
                    let start = skip_trivia(self.tree.source, node.pos).min(node.end);
                    self.scanner.error_with(start, "JSX element '{0}' has no corresponding closing tag.", self.source_text(tag));
                }
                None
            }
            Kind::JsxText | Kind::JsxTextAllWhiteSpaces => {
                let pos = self.pos();
                let text = self.scanner.value();
                self.token = self.scanner.scan_jsx_token();
                let id = self.finish(Kind::JsxText, pos, &[]);
                self.tree.set_text(id, text);
                Some(id)
            }
            Kind::OpenBraceToken => Some(self.parse_jsx_expression(false)),
            Kind::LessThanToken => Some(self.parse_jsx_element(false, Some(opening), false)),
            _ => None,
        }
    }

    fn parse_jsx_children(&mut self, opening: Id) -> List {
        let pos = self.pos();
        let saved = self.enter_list(Context::JsxChildren);
        let mut children = Vec::new();
        loop {
            self.token = self.scanner.rescan_jsx_token();
            let Some(child) = self.parse_jsx_child(opening) else { break };
            children.push(child);
            let is_element = self.tree.kind(opening) == Kind::JsxOpeningElement;
            if is_element && self.is_closed_by_other_tag(child).is_some_and(|closing| self.same_tag(self.tag_name(opening), closing)) {
                break;
            }
        }
        self.leave_list(saved);
        self.finish_list(&children, pos)
    }

    /// Move on after the last token of a tag. Text follows inside an element, and normal tokens follow in an expression.
    fn next_token_after_tag(&mut self, in_expression: bool) {
        if in_expression {
            self.next_token();
        } else {
            self.token = self.scanner.scan_jsx_token();
        }
    }

    fn parse_jsx_opening(&mut self, in_expression: bool) -> Id {
        let pos = self.pos();
        self.expect(Kind::LessThanToken);
        if self.at(Kind::GreaterThanToken) {
            self.next_token_after_tag(false);
            return self.finish(Kind::JsxOpeningFragment, pos, &[]);
        }
        let name = self.parse_jsx_element_name();
        let type_arguments = if self.script.javascript { None } else { self.try_parse_type_arguments() };
        let attributes_pos = self.pos();
        let attributes = self.parse_list(Context::JsxAttributes, Self::parse_jsx_attribute);
        let attributes = self.finish(Kind::JsxAttributes, attributes_pos, &[attributes.into()]);
        let kind = if self.at(Kind::GreaterThanToken) {
            self.next_token_after_tag(false);
            Kind::JsxOpeningElement
        } else {
            self.expect(Kind::SlashToken);
            if self.check(Kind::GreaterThanToken) {
                self.next_token_after_tag(in_expression);
            }
            Kind::JsxSelfClosingElement
        };
        self.finish(kind, pos, &[name.into(), type_arguments.into(), attributes.into()])
    }

    fn parse_jsx_element_name(&mut self) -> Id {
        let pos = self.pos();
        self.token = self.scanner.scan_jsx_identifier();
        let is_this = self.at(Kind::ThisKeyword);
        let mut name = self.parse_jsx_name(pos);
        if self.tree.kind(name) == Kind::JsxNamespacedName {
            return name;
        }
        if is_this {
            name = self.finish(Kind::ThisKeyword, pos, &[]);
        }
        while self.optional(Kind::DotToken) {
            let right = self.parse_right_side_of_dot(true, false, false);
            name = self.finish(Kind::PropertyAccessExpression, pos, &[name.into(), Slot::None, right.into()]);
        }
        name
    }

    /// Parse a name with an optional namespace. The first token is already scanned as a JSX identifier.
    fn parse_jsx_name(&mut self, pos: usize) -> Id {
        let name = self.parse_identifier_name_without_escapes();
        if !self.optional(Kind::ColonToken) {
            return name;
        }
        self.token = self.scanner.scan_jsx_identifier();
        let local = self.parse_identifier_name_without_escapes();
        self.finish(Kind::JsxNamespacedName, pos, &[name.into(), local.into()])
    }

    fn parse_jsx_expression(&mut self, in_expression: bool) -> Id {
        let pos = self.pos();
        self.next_token();
        let (mut rest, mut expression) = (None, None);
        if !self.at(Kind::CloseBraceToken) {
            if !in_expression {
                rest = self.optional_token(Kind::DotDotDotToken);
            }
            expression = Some(self.parse_expression());
        }
        if self.check(Kind::CloseBraceToken) {
            self.next_token_after_tag(in_expression);
        }
        self.finish(Kind::JsxExpression, pos, &[rest.into(), expression.into()])
    }

    fn parse_jsx_attribute(&mut self) -> Id {
        let pos = self.pos();
        if self.optional(Kind::OpenBraceToken) {
            self.expect(Kind::DotDotDotToken);
            let expression = self.parse_expression();
            self.expect(Kind::CloseBraceToken);
            return self.finish(Kind::JsxSpreadAttribute, pos, &[expression.into()]);
        }
        self.token = self.scanner.scan_jsx_identifier();
        let name = self.parse_jsx_name(pos);
        let mut value = None;
        if self.at(Kind::EqualsToken) {
            self.token = self.scanner.scan_jsx_attribute_value();
            match self.token {
                Kind::StringLiteral => value = Some(self.parse_literal_node()),
                Kind::OpenBraceToken => value = Some(self.parse_jsx_expression(true)),
                Kind::LessThanToken => value = Some(self.parse_jsx_element(true, None, false)),
                _ => self.error_at_token("'{' or JSX element expected."),
            }
        }
        self.finish(Kind::JsxAttribute, pos, &[name.into(), value.into()])
    }

    fn parse_jsx_closing_element(&mut self, opening: Id, in_expression: bool) -> Id {
        let pos = self.pos();
        self.expect(Kind::LessThanSlashToken);
        let name = self.parse_jsx_element_name();
        if self.check(Kind::GreaterThanToken) {
            let closes_other = !self.same_tag(self.tag_name(opening), name);
            self.next_token_after_tag(in_expression || closes_other);
        }
        self.finish(Kind::JsxClosingElement, pos, &[name.into()])
    }

    fn parse_jsx_closing_fragment(&mut self, in_expression: bool) -> Id {
        let pos = self.pos();
        self.expect(Kind::LessThanSlashToken);
        if self.at(Kind::GreaterThanToken) {
            self.next_token_after_tag(in_expression);
        } else {
            self.error_at_token("Expected corresponding closing tag for JSX fragment.");
        }
        self.finish(Kind::JsxClosingFragment, pos, &[])
    }
}
