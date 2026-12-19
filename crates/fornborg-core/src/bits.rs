//! A burst's bits as vardeFM sends them: scrambled, LDPC coded, interleaved, and placed
//! on the cells of the burst's header and payload symbols.
//!
//! This is a stopgap copy of private vardeFM code: the six seeds and the logic of
//! `Modem::header_bits_of` and `Modem::payload_bits` in `vardefm-modem`, built on the
//! public primitives of `vardefm-fec`. Unlike vardeFM it keeps the bits before
//! scrambling and the scramble bits, and where each coded bit lands. It goes once
//! vardeFM exposes a burst's carrier values and its slot map. The test
//! `the_copy_s_carrier_values_modulate_to_the_modem_s_audio_sample_for_sample` in
//! `anatomy.rs` fails as soon as the copy drifts from vardeFM.

use std::sync::OnceLock;

use vardefm_fec::{bytes_to_bits, crc, permutation, scramble_bits, Ldpc};
use vardefm_modem::{CW_BITS, HDR_CODE_BITS, HDR_INFO_BITS, LEVELS};

/// The CRC-32 after each payload codeword's data.
const CRC_BYTES: usize = 4;

const SEED_CODE: u32 = 0x1d9c_0000;
const SEED_HDR_CODE: u32 = 0x1d9c_1000;
const SEED_SCRAMBLE: u32 = 0x5c4a_0000;
const SEED_HDR_SCRAMBLE: u32 = 0x5c4a_ffff;
const SEED_INTERLEAVE: u32 = 0x17e4_0001;
const SEED_HDR_INTERLEAVE: u32 = 0x17e4_0002;

/// The LDPC codes of the header and of every level. They depend on no mode.
struct Codes {
    header: Ldpc,
    /// By level; levels of the same `k` share one code.
    levels: Vec<Ldpc>,
}

/// Builds the codes unless they are built already, which takes about as long as
/// building a `Modem`. They are built once and kept for the life of the program.
pub fn prepare() {
    built();
}

fn built() -> &'static Codes {
    static CODES: OnceLock<Codes> = OnceLock::new();
    CODES.get_or_init(Codes::new)
}

impl Codes {
    fn new() -> Self {
        let mut levels: Vec<Ldpc> = Vec::with_capacity(LEVELS.len());
        for l in &LEVELS {
            let code = match levels.iter().find(|c| c.k == l.k) {
                Some(c) => c.clone(),
                None => Ldpc::new(CW_BITS, l.k, SEED_CODE + l.k as u32),
            };
            levels.push(code);
        }
        Self { header: Ldpc::new(HDR_CODE_BITS, HDR_INFO_BITS, SEED_HDR_CODE), levels }
    }
}

/// Where a slot sits: the burst's symbol, the carrier (an index into all carriers, not
/// into the data carriers), and which bit of the point it is, from the first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Place {
    pub symbol: usize,
    pub carrier: usize,
    pub bit: usize,
}

/// Where slot `s` of a part sits. The part starts at burst symbol `first_symbol`, its
/// points carry `bps` bits each, and `data_idx` lists the data carriers. Slots fill a
/// point's bits, then the data carriers in order, then the next symbol.
pub fn place(first_symbol: usize, data_idx: &[usize], bps: usize, s: usize) -> Place {
    let nd = data_idx.len();
    Place { symbol: first_symbol + s / (nd * bps), carrier: data_idx[(s / bps) % nd], bit: s % bps }
}

/// The coded bits of one part of a burst (the header, or the whole payload), codeword
/// by codeword. Each codeword is systematic: its `k` scrambled information bits come
/// first, then `n - k` parity bits.
#[derive(Clone, Debug)]
pub struct Coded {
    /// Bits per codeword.
    pub n: usize,
    /// Information bits per codeword.
    pub k: usize,
    /// Bytes per codeword the caller gave, before any CRC this copy appends: the
    /// payload's data bytes, or the header's 12 packed bytes, its own CRC-16 included.
    pub data_bytes: usize,
    /// Information bits before scrambling, `k` per codeword, MSB of each byte first.
    pub data: Vec<u8>,
    /// What scrambling XORs onto `data`, `k` per codeword.
    pub scramble: Vec<u8>,
    /// Coded bits as sent, `n` per codeword.
    pub coded: Vec<u8>,
    /// The slot each coded bit is sent in, in the order of `coded`.
    pub slot: Vec<usize>,
}

/// The header's coded bits, from its 12 packed bytes.
pub fn header(packed: &[u8; 12]) -> Coded {
    let codes = built();
    let data = bytes_to_bits(packed);
    let scramble = scramble_bits(SEED_HDR_SCRAMBLE, HDR_INFO_BITS);
    let info: Vec<u8> = data.iter().zip(&scramble).map(|(d, s)| d ^ s).collect();
    Coded {
        n: HDR_CODE_BITS,
        k: HDR_INFO_BITS,
        data_bytes: packed.len(),
        coded: codes.header.encode(&info),
        slot: permutation(SEED_HDR_INTERLEAVE, HDR_CODE_BITS),
        data,
        scramble,
    }
}

/// The payload's coded bits at `level` (below `LEVELS.len()`), from its codewords' data
/// bytes, `Modem::payload_bytes(level)` each. Each codeword's CRC-32 follows its data.
/// The interleaver spans every codeword of the burst.
pub fn payload(level: u8, payload: &[Vec<u8>]) -> Coded {
    let code = &built().levels[usize::from(level)];
    let mut out = Coded {
        n: CW_BITS,
        k: code.k,
        data_bytes: code.k / 8 - CRC_BYTES,
        data: Vec::with_capacity(payload.len() * code.k),
        scramble: Vec::with_capacity(payload.len() * code.k),
        coded: Vec::with_capacity(payload.len() * CW_BITS),
        slot: permutation(SEED_INTERLEAVE, payload.len() * CW_BITS),
    };
    for (j, bytes) in payload.iter().enumerate() {
        // invariant: the caller cuts every codeword to `Modem::payload_bytes(level)`;
        // any other length would leave `data` and `scramble` misaligned.
        assert_eq!(bytes.len(), out.data_bytes, "codeword {j} has the wrong length");
        let mut bytes = bytes.clone();
        bytes.extend_from_slice(&crc::crc32(&bytes).to_be_bytes());
        let data = bytes_to_bits(&bytes);
        let scramble = scramble_bits(SEED_SCRAMBLE + j as u32, code.k);
        let info: Vec<u8> = data.iter().zip(&scramble).map(|(d, s)| d ^ s).collect();
        out.coded.extend(code.encode(&info));
        out.data.extend(data);
        out.scramble.extend(scramble);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_fill_a_point_then_the_data_carriers_then_the_next_symbol() {
        let data_idx = [1, 2, 4, 5];
        let at = |s| place(10, &data_idx, 3, s);
        assert_eq!(at(0), Place { symbol: 10, carrier: 1, bit: 0 });
        assert_eq!(at(2), Place { symbol: 10, carrier: 1, bit: 2 });
        assert_eq!(at(3), Place { symbol: 10, carrier: 2, bit: 0 });
        assert_eq!(at(7), Place { symbol: 10, carrier: 4, bit: 1 });
        assert_eq!(at(11), Place { symbol: 10, carrier: 5, bit: 2 });
        assert_eq!(at(12), Place { symbol: 11, carrier: 1, bit: 0 });
        // The carrier is the data carrier's own index, never its position among the data carriers.
        assert_eq!(place(0, &data_idx, 1, 2).carrier, 4);
    }

    #[test]
    fn every_codeword_is_its_scrambled_data_then_parity_and_lands_on_its_own_slots() {
        for level in 0..LEVELS.len() as u8 {
            let size = LEVELS[usize::from(level)].k / 8 - 4;
            let cws: Vec<Vec<u8>> =
                (0..3u8).map(|j| (0..size).map(|i| (i as u8).wrapping_mul(7) ^ j).collect()).collect();
            let c = payload(level, &cws);
            assert_eq!((c.n, c.k), (CW_BITS, LEVELS[usize::from(level)].k));
            assert_eq!((c.data.len(), c.scramble.len(), c.coded.len()), (3 * c.k, 3 * c.k, 3 * c.n));
            for (j, cw) in cws.iter().enumerate() {
                let data = &c.data[j * c.k..(j + 1) * c.k];
                let scramble = &c.scramble[j * c.k..(j + 1) * c.k];
                assert_eq!(&data[..8 * size], bytes_to_bits(cw).as_slice(), "level {level} codeword {j}");
                assert_eq!(&data[8 * size..], bytes_to_bits(&crc::crc32(cw).to_be_bytes()).as_slice());
                let sent: Vec<u8> = data.iter().zip(scramble).map(|(d, s)| d ^ s).collect();
                assert_eq!(&c.coded[j * c.n..j * c.n + c.k], sent.as_slice(), "level {level} codeword {j}");
            }
            let mut seen = vec![false; c.slot.len()];
            c.slot.iter().for_each(|&s| seen[s] = true);
            assert!(seen.iter().all(|&x| x), "level {level}: slots are a permutation");
        }
    }

    #[test]
    fn the_header_is_96_information_bits_coded_to_400() {
        let packed: [u8; 12] = std::array::from_fn(|i| i as u8 * 17);
        let c = header(&packed);
        assert_eq!((c.n, c.k, c.coded.len(), c.slot.len()), (400, 96, 400, 400));
        assert_eq!(c.data, bytes_to_bits(&packed));
        assert!((0..96).all(|i| c.coded[i] == c.data[i] ^ c.scramble[i]));
    }
}
