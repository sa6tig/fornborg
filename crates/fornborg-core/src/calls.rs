//! A stopgap copy of vardeFM's `parse_calls_payload` (`vardefm-link/src/wire.rs`) and the
//! `norm_call` it uses (`vardefm-link/src/lib.rs`).
//!
//! vardeFM keeps both `pub(crate)`, and a listener that joins no session has no other way to
//! the call signs of a connect burst. Drop the copy once vardeFM exposes them.
//!
//! The payload of a ConnectReq or ConnectAck, zero padded:
//! - direct: `"VFM1" | len | source | len | destination`
//! - through digipeaters: `"VFM2" | len | source | len | destination | count | (len | digi) × count`

use vardefm_modem::MAX_DIGIS;

fn norm_call(c: &str) -> String {
    c.trim().to_ascii_uppercase()
}

/// Source, destination and digipeaters of a ConnectReq/ConnectAck payload.
pub(crate) fn parse_calls_payload(p: &[u8]) -> Option<(String, String, Vec<String>)> {
    let routed = match p.get(..4)? {
        b"VFM1" => false,
        b"VFM2" => true,
        _ => return None,
    };
    let call = |i: &mut usize| -> Option<String> {
        let n = *p.get(*i)? as usize;
        let s = std::str::from_utf8(p.get(*i + 1..*i + 1 + n)?).ok()?;
        *i += 1 + n;
        Some(norm_call(s))
    };
    let mut i = 4;
    let src = call(&mut i)?;
    let dst = call(&mut i)?;
    let mut digis = Vec::new();
    if routed {
        let count = *p.get(i)? as usize;
        i += 1;
        if count == 0 || count > MAX_DIGIS {
            return None;
        }
        for _ in 0..count {
            digis.push(call(&mut i)?);
        }
    }
    Some((src, dst, digis))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A payload in the layout the module doc gives, padded as vardeFM pads it; `count`
    /// goes before the digipeaters, if given.
    fn payload(magic: &[u8], calls: &[&str], count: Option<u8>) -> Vec<u8> {
        let mut p = magic.to_vec();
        for (i, c) in calls.iter().enumerate() {
            p.push(c.len() as u8);
            p.extend_from_slice(c.as_bytes());
            if i == 1 {
                p.extend(count);
            }
        }
        p.resize(150, 0);
        p
    }

    #[test]
    fn a_routed_payload_gives_its_digipeaters_upper_cased() {
        let p = payload(b"VFM2", &["la1aaa", "LA2BBB", "LA3DDD", " la4eee "], Some(2));
        let want = ("LA1AAA".into(), "LA2BBB".into(), vec!["LA3DDD".into(), "LA4EEE".into()]);
        assert_eq!(parse_calls_payload(&p), Some(want));
    }

    #[test]
    fn a_direct_payload_gives_no_digipeaters() {
        let p = payload(b"VFM1", &["LA1AAA", "LA2BBB"], None);
        assert_eq!(parse_calls_payload(&p), Some(("LA1AAA".into(), "LA2BBB".into(), vec![])));
    }

    #[test]
    fn a_payload_with_another_magic_a_bad_digipeater_count_or_cut_short_gives_nothing() {
        assert_eq!(parse_calls_payload(&payload(b"VFM3", &["LA1AAA", "LA2BBB"], None)), None);
        assert_eq!(parse_calls_payload(&payload(b"VFM2", &["LA1AAA", "LA2BBB"], Some(0))), None);
        let three = payload(b"VFM2", &["LA1AAA", "LA2BBB", "LA3A", "LA3B", "LA3C"], Some(3));
        assert_eq!(parse_calls_payload(&three), None);
        assert_eq!(parse_calls_payload(&payload(b"VFM1", &["LA1AAA", "LA2BBB"], None)[..10]), None);
        assert_eq!(parse_calls_payload(&[]), None);
    }
}
