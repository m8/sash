//! May this path be deleted? The one check before every delete, on this computer and on a machine.
//!
//! Verus proves `may_delete` for every possible path: run `scripts/verus.sh` after a change here. The
//! `verus_keep_ghost` parts are the proof; a normal build does not see them.
//! Not proved: that the two paths are the real ones. The system resolves the links (see `rm_target`).

use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

#[cfg(verus_keep_ghost)]
use vstd::prelude::*;

#[cfg(verus_keep_ghost)]
verus! {

/// "/a/b" as "", "a", "b".
pub open spec fn parts(s: Seq<u8>) -> Seq<Seq<u8>>
    decreases s.len(),
{
    if s.len() == 0 {
        seq![seq![]]
    } else {
        let before = parts(s.drop_last());
        if s.last() == 47 {
            before.push(seq![])
        } else {
            before.drop_last().push(before.last().push(s.last()))
        }
    }
}

/// A full path with at least one name, and without "", "." and "..". So never "/".
pub open spec fn plain(p: Seq<Seq<u8>>) -> bool {
    &&& p.len() >= 2
    &&& p[0].len() == 0
    &&& forall|i: int| 1 <= i < p.len() ==> #[trigger] p[i].len() > 0 && p[i] != seq![46u8] && p[i] != seq![46u8, 46u8]
}

/// `path` is `dir` itself or something inside it.
pub open spec fn inside(path: Seq<Seq<u8>>, dir: Seq<Seq<u8>>) -> bool {
    dir.len() <= path.len() && forall|i: int| 0 <= i < dir.len() ==> path[i] == #[trigger] dir[i]
}

proof fn parts_not_empty(s: Seq<u8>)
    ensures parts(s).len() >= 1,
    decreases s.len(),
{
    if s.len() > 0 {
        parts_not_empty(s.drop_last());
    }
}

/// What the check is for: deleting an allowed item, with everything in it, never reaches the home
/// folder or a folder above it.
pub proof fn home_survives(item: Seq<u8>, home: Seq<u8>, lost: Seq<Seq<u8>>)
    requires
        plain(parts(item)),
        !inside(parts(home), parts(item)),
        inside(lost, parts(item)),
    ensures
        !inside(parts(home), lost),
{
    if inside(parts(home), lost) {
        assert forall|i: int| 0 <= i < parts(item).len() implies parts(home)[i] == #[trigger] parts(item)[i] by {
            assert(lost[i] == parts(item)[i]);
            assert(parts(home)[i] == lost[i]);
        }
    }
}

} // verus!

#[cfg_attr(verus_keep_ghost, verus_spec(out =>
    ensures
        out.len() == parts(s@).len(),
        forall|i: int| 0 <= i < out.len() ==> (#[trigger] out[i])@ == parts(s@)[i],
))]
fn split(s: &[u8]) -> Vec<Vec<u8>> {
    let mut out: Vec<Vec<u8>> = Vec::new();
    let mut name: Vec<u8> = Vec::new();
    let mut i = 0;
    #[cfg_attr(verus_keep_ghost, verus_spec(
        invariant
            i <= s.len(),
            parts(s@.take(i as int)).len() == out.len() + 1,
            forall|k: int| 0 <= k < out.len() ==> (#[trigger] out[k])@ == parts(s@.take(i as int))[k],
            name@ == parts(s@.take(i as int)).last(),
        decreases s.len() - i,
    ))]
    while i < s.len() {
        #[cfg(verus_keep_ghost)]
        proof! {
            assert(s@.take(i + 1).drop_last() =~= s@.take(i as int));
            assert(s@.take(i + 1).last() == s@[i as int]);
        }
        if s[i] == b'/' {
            out.push(name);
            name = Vec::new();
        } else {
            name.push(s[i]);
        }
        i += 1;
    }
    #[cfg(verus_keep_ghost)]
    proof! { assert(s@.take(s.len() as int) =~= s@); }
    out.push(name);
    out
}

#[cfg_attr(verus_keep_ghost, verus_spec(ok => ensures ok == (a@ == b@)))]
fn same(a: &Vec<u8>, b: &Vec<u8>) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    #[cfg_attr(verus_keep_ghost, verus_spec(
        invariant i <= a.len(), a.len() == b.len(), forall|k: int| 0 <= k < i ==> a[k] == b[k],
        decreases a.len() - i,
    ))]
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    #[cfg(verus_keep_ghost)]
    proof! { assert(a@ =~= b@); }
    true
}

#[cfg_attr(verus_keep_ghost, verus_spec(ok => ensures ok == plain(p@.map_values(|v: Vec<u8>| v@))))]
fn is_plain(p: &Vec<Vec<u8>>) -> bool {
    if p.len() < 2 || p[0].len() != 0 {
        return false;
    }
    let mut i = 1;
    #[cfg_attr(verus_keep_ghost, verus_spec(
        invariant
            1 <= i <= p.len(), p.len() >= 2, p[0].len() == 0,
            forall|k: int| 1 <= k < i ==> (#[trigger] p[k])@.len() > 0 && p[k]@ != seq![46u8] && p[k]@ != seq![46u8, 46u8],
        decreases p.len() - i,
    ))]
    while i < p.len() {
        let n = &p[i];
        let dots = n.len() == 0 || (n.len() == 1 && n[0] == b'.') || (n.len() == 2 && n[0] == b'.' && n[1] == b'.');
        #[cfg(verus_keep_ghost)]
        proof! {
            assert(n.len() == 1 && n[0] == 46 ==> n@ =~= seq![46u8]);
            assert(n.len() == 2 && n[0] == 46 && n[1] == 46 ==> n@ =~= seq![46u8, 46u8]);
            assert(dots == (n@.len() == 0 || n@ == seq![46u8] || n@ == seq![46u8, 46u8]));
            assert(p@.map_values(|v: Vec<u8>| v@)[i as int] == n@);
        }
        if dots {
            return false;
        }
        i += 1;
    }
    true
}

/// Both without links. True only for a full path that is not the home folder and not above it.
#[cfg_attr(verus_keep_ghost, verus_spec(ok =>
    ensures ok == (plain(parts(item@)) && plain(parts(home@)) && !inside(parts(home@), parts(item@))),
))]
pub fn may_delete(item: &[u8], home: &[u8]) -> bool {
    let (a, b) = (split(item), split(home));
    #[cfg(verus_keep_ghost)]
    proof! {
        assert(a@.map_values(|v: Vec<u8>| v@) =~= parts(item@));
        assert(b@.map_values(|v: Vec<u8>| v@) =~= parts(home@));
    }
    if !is_plain(&a) || !is_plain(&b) {
        return false;
    }
    if a.len() > b.len() {
        return true;
    }
    let mut i = 0;
    #[cfg_attr(verus_keep_ghost, verus_spec(
        invariant
            i <= a.len() <= b.len(),
            a.len() == parts(item@).len(), b.len() == parts(home@).len(),
            forall|k: int| 0 <= k < a.len() ==> (#[trigger] a[k])@ == parts(item@)[k],
            forall|k: int| 0 <= k < b.len() ==> (#[trigger] b[k])@ == parts(home@)[k],
            forall|k: int| 0 <= k < i ==> parts(home@)[k] == #[trigger] parts(item@)[k],
            plain(parts(item@)), plain(parts(home@)),
        decreases a.len() - i,
    ))]
    while i < a.len() {
        if !same(&a[i], &b[i]) {
            return true;
        }
        i += 1;
    }
    false
}

/// A path that passed `may_delete`. Only this file can make one, and every delete needs one.
pub(crate) struct Checked(PathBuf);

impl Checked {
    /// `dir` and `home` without links. The item itself may be a link; then only the link goes.
    pub(crate) fn new(dir: &Path, name: &OsStr, home: &Path) -> Result<Self, String> {
        let item = dir.join(name);
        if !may_delete(item.as_os_str().as_bytes(), home.as_os_str().as_bytes()) {
            return Err(format!("refusing to delete {}: it is or holds the home folder", item.display()));
        }
        Ok(Self(item))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}
