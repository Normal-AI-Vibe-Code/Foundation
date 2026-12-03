//! Content-free summaries of a Yjs document: root names, their kind and
//! counts, and the widest client id an update carries. Used by the headless
//! check and the webview interop check; never prints values.

use serde::Serialize;
use yrs::branch::{Branch, BranchPtr};
use yrs::updates::decoder::Decode;
use yrs::{Array, ArrayRef, Doc, Map, MapRef, Out, ReadTxn, Transact, Update};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RootSummary {
    pub name: String,
    /// How this replica knows the root: `undefined` until something reads it as a type.
    pub kind: &'static str,
    /// Live (not deleted) map entries.
    pub entries: u32,
    /// Sequence length (array items or text characters).
    pub length: u32,
}

/// Roots sorted by name.
pub fn roots(doc: &Doc) -> Vec<RootSummary> {
    let txn = doc.transact();
    let mut out: Vec<RootSummary> = txn
        .root_refs()
        .map(|(name, value)| {
            let (kind, branch): (&'static str, Option<BranchPtr>) = match &value {
                Out::YMap(v) => ("map", Some(branch(v))),
                Out::YArray(v) => ("array", Some(branch(v))),
                Out::YText(v) => ("text", Some(branch(v))),
                Out::YXmlFragment(v) => ("xml", Some(branch(v))),
                Out::UndefinedRef(b) => ("undefined", Some(*b)),
                _ => ("other", None),
            };
            let (entries, length) = branch
                .map(|b| (MapRef::from(b).len(&txn), ArrayRef::from(b).len(&txn)))
                .unwrap_or_default();
            RootSummary {
                name: name.to_owned(),
                kind,
                entries,
                length,
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn branch<T: AsRef<Branch>>(t: &T) -> BranchPtr {
    BranchPtr::from(<T as AsRef<Branch>>::as_ref(t))
}

/// The client ids an update (v2) carries, and the widest one.
pub fn client_ids_v2(update: &[u8]) -> Result<(usize, u64), String> {
    let update = Update::decode_v2(update).map_err(|e| e.to_string())?;
    let sv = update.state_vector();
    let ids: Vec<u64> = sv.iter().map(|(id, _)| id.get()).collect();
    Ok((ids.len(), ids.into_iter().max().unwrap_or(0)))
}

/// A one-line content-free summary.
pub fn describe(roots: &[RootSummary]) -> String {
    roots
        .iter()
        .map(|r| {
            format!(
                "{}({}: entries={} length={})",
                r.name, r.kind, r.entries, r.length
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Whether a root map holds `key` (for checks; reads presence, not the value).
pub fn root_map_has(doc: &Doc, root: &str, key: &str) -> bool {
    let txn = doc.transact();
    txn.get_map(root).is_some_and(|m| m.contains_key(&txn, key))
}

#[cfg(test)]
mod tests {
    use super::*;
    use yrs::{StateVector, Text, WriteTxn};

    #[test]
    fn summarises_remote_roots_without_reading_values() {
        let a = Doc::new();
        {
            let mut txn = a.transact_mut();
            let m = txn.get_or_insert_map("boards");
            m.insert(&mut txn, "a", 1);
            m.insert(&mut txn, "b", 2);
            m.remove(&mut txn, "b");
            txn.get_or_insert_array("order").push_back(&mut txn, 7);
            txn.get_or_insert_text("t").push(&mut txn, "hey");
        }
        let update = a
            .transact()
            .encode_state_as_update_v2(&StateVector::default());
        let b = Doc::new();
        crate::flowform::room::apply_v2(&b, &update).unwrap();
        let s = roots(&b);
        let names: Vec<_> = s
            .iter()
            .map(|r| (r.name.as_str(), r.entries, r.length))
            .collect();
        assert_eq!(names, [("boards", 1, 0), ("order", 0, 1), ("t", 0, 3)]);
        assert!(root_map_has(&b, "boards", "a"));
        assert!(!root_map_has(&b, "boards", "b"));
        let (n, max) = client_ids_v2(&update).unwrap();
        assert_eq!(n, 1);
        assert_eq!(max, a.client_id().get());
    }
}
