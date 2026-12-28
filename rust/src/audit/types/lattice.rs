//! Types, reduced to the parts that can lead to `void`.

use super::NodeRef;

#[derive(Clone, PartialEq, Debug)]
pub enum Type {
    /// `any`, `unknown`, and everything that does not resolve.
    Any,
    /// The unresolved reference `Promise<void>`: it acts like `any` but keeps its text.
    PromiseVoid,
    Void,
    Undefined,
    Null,
    Never,
    /// A literal that is always falsy, such as `false` or `""`.
    Falsy,
    /// A primitive that can be falsy.
    Scalar,
    /// A value that is always truthy and has no members of interest.
    Solid,
    /// The value or structure that a node describes: function, class, object, interface, tuple, or namespace.
    Node(NodeRef),
    /// An instance of a class.
    Instance(NodeRef),
    Union(Vec<Type>),
    Intersection(Vec<Type>),
}

/// Build a union; subtype reduction also removes `undefined` next to `void`.
pub fn union(types: Vec<Type>, reduce: bool) -> Type {
    if let [single] = types.as_slice() {
        return single.clone();
    }
    let mut flat: Vec<Type> = Vec::new();
    for part in types.into_iter().flat_map(Type::into_parts) {
        match part {
            Type::Any | Type::PromiseVoid => return Type::Any,
            Type::Never => {}
            part if flat.contains(&part) => {}
            part => flat.push(part),
        }
    }
    if reduce && flat.contains(&Type::Void) {
        flat.retain(|part| *part != Type::Undefined);
    }
    match flat.len() {
        0 => Type::Never,
        1 => flat.remove(0),
        _ => Type::Union(flat),
    }
}

impl Type {
    fn into_parts(self) -> Vec<Type> {
        if let Type::Union(parts) = self { parts } else { vec![self] }
    }

    fn parts(&self) -> &[Type] {
        if let Type::Union(parts) = self { parts } else { std::slice::from_ref(self) }
    }

    /// Whether the type is or contains `part`.
    pub fn has(&self, part: &Type) -> bool {
        self.parts().contains(part)
    }

    /// The parts of the type that `keep` accepts.
    pub fn filter(self, keep: impl Fn(&Type) -> bool) -> Type {
        let mut kept = self.into_parts();
        kept.retain(keep);
        if kept.is_empty() { Type::Never } else { union(kept, false) }
    }

    /// The type without `null` and `undefined`.
    pub fn without_nullish(self) -> Type {
        self.filter(|part| !matches!(part, Type::Undefined | Type::Null))
    }

    /// The type with `undefined` when `is_optional` holds.
    pub fn or_undefined(self, is_optional: bool) -> Type {
        if is_optional { union(vec![self, Type::Undefined], false) } else { self }
    }

    /// Whether some value of the type is truthy.
    pub fn can_be_truthy(&self) -> bool {
        self.parts().iter().any(|part| !matches!(part, Type::Void | Type::Undefined | Type::Null | Type::Falsy | Type::Never))
    }

    /// The type that remains when the value is falsy.
    pub fn falsy_part(self) -> Type {
        let parts = self.into_parts().into_iter().map(|part| match part {
            Type::Scalar => Type::Falsy,
            Type::Solid | Type::Node(_) | Type::Instance(_) | Type::Intersection(_) => Type::Never,
            other => other,
        });
        union(parts.collect(), false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unions_follow_the_compiler() {
        assert_eq!(union(vec![Type::Void, Type::Undefined], true), Type::Void);
        assert_eq!(union(vec![Type::Void, Type::Undefined], false), Type::Union(vec![Type::Void, Type::Undefined]));
        assert_eq!(union(vec![Type::Never, Type::Void], false), Type::Void);
        assert_eq!(union(vec![Type::PromiseVoid], true), Type::PromiseVoid);
        assert_eq!(union(vec![Type::PromiseVoid, Type::Void], true), Type::Any);
        assert_eq!(union(Vec::new(), false), Type::Never);
    }

    #[test]
    fn falsy_parts_leave_out_objects() {
        assert_eq!(Type::Union(vec![Type::Solid, Type::Undefined]).falsy_part(), Type::Undefined);
        assert_eq!(Type::Scalar.falsy_part(), Type::Falsy);
        assert_eq!(Type::Solid.falsy_part(), Type::Never);
    }
}
